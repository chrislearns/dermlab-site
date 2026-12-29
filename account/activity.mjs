const endpoint = 'https://dermlab-review-11533392174.us-central1.run.app/activity';

// No raw URL, form contents, identity fields or client timestamps.
export async function track(user, action, project) {
  if (!user?.emailVerified) return;
  try {
    const token = await user.getIdToken();
    await fetch(endpoint, {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      keepalive: true,
      priority: 'low',
      signal: AbortSignal.timeout(8000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...(project ? { project } : {}) }),
    });
  } catch {
    /* A missing navigation event must not block sign-in or sign-out. */
  }
}

// Coalesce foreground use into one timestamp. No keystrokes, coordinates,
// URLs or video position leave the page. Idle tabs have nothing to renew.
let stop;
export function observePresence(user, initial = false) {
  stop?.();
  if (!user?.emailVerified) return;
  const controller = new AbortController();
  stop = () => controller.abort();
  const options = {signal:controller.signal, passive:true, capture:true};
  let previous = initial ? -Infinity : performance.now();
  function active(event) {
    if (document.hidden || (event && !event.isTrusted) || performance.now()-previous < 60000) return;
    if (event?.type === 'timeupdate' && (event.target.tagName !== 'VIDEO' || event.target.paused)) return;
    previous = performance.now();
    void track(user, 'presence');
  }
  for (const name of ['pointerdown','keydown','wheel','touchstart','visibilitychange','timeupdate'])
    document.addEventListener(name, active, options);
  if (initial) active();
}
