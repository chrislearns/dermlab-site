// One buffer per signed-in review page. No storage, persistent URLs, or
// speculative navigation. Only the server can unlock an upcoming preview.
const size = 5;
const receiptLength = 36;
const ivLength = 12;
const tagLength = 16;

export function previewBuffer(request) {
  const past = new Map();
  let ahead = new Map();
  let held, refresh, cleanup, plan;
  let downloading = 0;

  function prune() {
    clearTimeout(cleanup);
    const now = Date.now();
    if (held?.until <= now) held = null;
    for (const [id, photo] of past) if (photo.until <= now) past.delete(id);
    const until = Math.min(held?.until ?? Infinity, ...Array.from(past.values(), (p) => p.until));
    if (Number.isFinite(until)) cleanup = setTimeout(prune, until - now);
  }

  function remember(vote, photo) {
    if (!vote || !photo) return;
    past.set(vote, photo);
    if (past.size > size) past.delete(past.keys().next().value);
    prune();
  }

  function stop(keepHistory = false) {
    clearTimeout(refresh);
    plan?.abort();
    for (const entry of ahead.values()) entry.controller.abort();
    ahead.clear();
    held = null;
    if (!keepHistory) past.clear();
    prune();
  }

  function fill() {
    for (const entry of ahead.values()) {
      if (downloading >= 2) break;
      if (entry.started || entry.until <= Date.now()) continue;
      entry.started = true;
      downloading++;
      const { id, controller } = entry;
      request('preview', { id }, controller.signal)
        .then((body) => {
          if (controller.signal.aborted || body.byteLength <= ivLength + tagLength + receiptLength) return;
          const end = body.byteLength - receiptLength;
          entry.receipt = new TextDecoder().decode(new Uint8Array(body, end));
          entry.bytes = new Uint8Array(body, 0, end);
        })
        .catch(() => {}) // A miss falls back to the normal authenticated image request.
        .finally(() => {
          entry.finished = true;
          downloading--;
          fill();
        });
    }
  }

  async function start(lease) {
    clearTimeout(refresh);
    plan?.abort();
    plan = new AbortController();
    const { signal } = plan;
    let delay = 15000;
    try {
      const result = await request('prefetch', { token: lease.token }, signal);
      if (signal.aborted) return;
      const next = new Map();
      for (const { id, until } of result.previews.slice(0, size - Number(!!held))) {
        if (until <= Date.now()) continue;
        const existing = ahead.get(id);
        const retry = existing?.started && !existing.bytes && existing.finished;
        next.set(id, existing && !retry ? existing : { id, until, controller: new AbortController() });
      }
      for (const [id, entry] of ahead) if (!next.has(id)) entry.controller.abort();
      ahead = next;
      fill();
      delay = Math.min(60000, ...Array.from(ahead.values(), (p) => p.until - Date.now()));
    } catch {
      // Background work never blocks a vote. Access failures lock the page in main.mjs.
    }
    if (!signal.aborted && lease.until > Date.now())
      refresh = setTimeout(() => start(lease), Math.max(1000, delay));
  }

  function ready() {
    return Array.from(ahead.values())
      .filter((p) => p.receipt && p.until > Date.now())
      .map((p) => p.receipt);
  }

  async function take(lease, undoVote, current) {
    clearTimeout(refresh);
    plan?.abort();
    prune();
    if (undoVote) {
      const prior = past.get(undoVote);
      past.delete(undoVote);
      held = current;
      if (held && ahead.size === size) {
        const last = Array.from(ahead.keys()).at(-1);
        ahead.get(last).controller.abort();
        ahead.delete(last);
      }
      prune();
      return lease.reuse && prior?.blob;
    }
    if (held) {
      const parked = held;
      held = null;
      if (parked.token === lease.token) return parked.blob;
    }
    if (!lease.preview) return;
    const { id, key } = lease.preview;
    const entry = ahead.get(id);
    ahead.delete(id);
    if (!entry?.bytes || entry.until <= Date.now()) return;
    try {
      const raw = Uint8Array.from(atob(key), (c) => c.charCodeAt(0));
      const secret = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
      const plain = await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: entry.bytes.subarray(0, ivLength),
          additionalData: new TextEncoder().encode(id),
        },
        secret,
        entry.bytes.subarray(ivLength),
      );
      return new Blob([plain], { type: 'image/webp' });
    } catch {
      // Discard incomplete or mismatched previews. Never display unverified bytes.
    }
  }

  return {
    start,
    ready,
    remember,
    take,
    stop,
    token: (vote) => {
      prune();
      return past.get(vote)?.token;
    },
  };
}
