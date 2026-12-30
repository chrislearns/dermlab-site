// One buffer per signed-in review page. No storage, persistent URLs, or
// speculative navigation. Only the server can unlock an upcoming preview.
const historySize = 5;
const receiptLength = 36;
const ivLength = 12;
const tagLength = 16;

export function previewBuffer(request) {
  let lookahead = 2;
  const past = new Map();
  let ahead = new Map();
  let held, refresh, cleanup, plan;
  let downloading = 0;
  let activeLease;
  let retryDelay = 1000;

  function schedule(lease, delay) {
    clearTimeout(refresh);
    if (activeLease === lease && lease.until > Date.now())
      refresh = setTimeout(() => start(lease), Math.max(1000, delay));
  }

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
    if (past.size > historySize) past.delete(past.keys().next().value);
    prune();
  }

  function stop(keepHistory = false) {
    clearTimeout(refresh);
    activeLease = null;
    plan?.abort();
    for (const entry of ahead.values()) entry.controller.abort();
    ahead.clear();
    held = null;
    if (!keepHistory) past.clear();
    prune();
  }

  function fill() {
    for (const entry of ahead.values()) {
      if (downloading >= lookahead) break;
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
          if (activeLease && !controller.signal.aborted && ahead.get(id) === entry) {
            if (!entry.bytes) {
              schedule(activeLease, retryDelay);
              retryDelay = Math.min(15000, retryDelay * 2);
            } else if (ready().length === lookahead) retryDelay = 1000;
          }
          fill();
        });
    }
  }

  async function start(lease) {
    lookahead = lease.three ? 3 : 2;
    clearTimeout(refresh);
    activeLease = null;
    plan?.abort();
    activeLease = lease;
    plan = new AbortController();
    const { signal } = plan;
    let delay = 15000;
    try {
      const result = await request('prefetch', { token: lease.token, limit: lookahead }, signal);
      if (signal.aborted) return;
      const next = new Map();
      for (const { id, until } of result.previews.slice(0, lookahead)) {
        if (until <= Date.now()) continue;
        const existing = ahead.get(id);
        const retry = existing?.started && !existing.bytes && existing.finished;
        next.set(id, existing && !retry ? existing : { id, until, controller: new AbortController() });
      }
      for (const [id, entry] of ahead) if (!next.has(id)) entry.controller.abort();
      ahead = next;
      fill();
      delay = Math.min(ahead.size < lookahead ? 15000 : 60000, ...Array.from(ahead.values(), (p) => p.until - Date.now()));
    } catch {
      // Background work never blocks a vote. Access failures lock the page in main.mjs.
    }
    if (!signal.aborted) schedule(lease, delay);
  }

  function ready() {
    return Array.from(ahead.values())
      .filter((p) => p.receipt && p.until > Date.now())
      .map((p) => p.receipt);
  }

  async function take(lease, undoVote, current) {
    clearTimeout(refresh);
    activeLease = null;
    plan?.abort();
    prune();
    if (undoVote) {
      const prior = past.get(undoVote);
      past.delete(undoVote);
      held = current;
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
