// Only extend continuous played time, never the playhead's destination.
// A checkpoint can be replayed after a network interruption. The server
// owns the receipt and independently limits how fast a session can advance.
export function trackTutorial(video, grant, { save, paint, complete, fail, signal }) {
  const { durationMs, watchedMs, maxRate, intervalMs, token } = grant;
  if (
    !token ||
    !(maxRate > 0) ||
    !(intervalMs > 0) ||
    !Number.isSafeInteger(watchedMs) ||
    watchedMs < 0 ||
    watchedMs >= durationMs
  )
    throw Error();
  let frontier = watchedMs;
  let saved = watchedMs;
  let target = saved;
  let sending = false;
  let finished = false;
  let stopped = false;
  const on = (name, fn) => video.addEventListener(name, fn, { signal });
  const active = () => !signal.aborted && !stopped;
  async function flush() {
    if (sending || !active()) return;
    sending = true;
    try {
      while (active() && target > saved) {
        const point = target;
        const result = await save({ token, watchedMs: point, ended: point === durationMs });
        if (!active()) return;
        if (result.complete) {
          if (result.watchedMs !== durationMs) throw Error();
          await complete();
          stopped = true;
          return;
        }
        if (result.watchedMs !== point || point === durationMs) throw Error();
        saved = point;
      }
    } catch {
      if (active()) fail();
    } finally {
      sending = false;
    }
  }
  function sample(force = false) {
    if (!active() || finished || !Number.isFinite(video.duration)) return;
    const ranges = video.played;
    for (let i = 0; i < ranges.length; i++) {
      // Allow for media timestamp rounding at a resumed frame.
      if (ranges.start(i) * 1000 > frontier + 40) break;
      frontier = Math.max(frontier, Math.min(durationMs, Math.floor(ranges.end(i) * 1000)));
    }
    finished = video.ended && frontier >= durationMs - 40;
    const point = finished ? durationMs : Math.min(frontier, durationMs - 1);
    paint(point, durationMs, finished);
    if (finished || force || point - target >= intervalMs) {
      target = point;
      void flush();
    }
  }
  function seek() {
    if (!active() || finished) return;
    sample();
    if (video.currentTime * 1000 > frontier + 40) video.currentTime = frontier / 1000;
  }
  on('loadedmetadata', () => {
    if (!active()) return;
    if (!Number.isFinite(video.duration) || Math.abs(video.duration * 1000 - durationMs) > 250) return fail();
    if (watchedMs) video.currentTime = Math.max(0, watchedMs / 1000 - 0.15);
  });
  on('ratechange', () => {
    if (active() && video.playbackRate > maxRate) video.playbackRate = maxRate;
  });
  on('play', () => {
    if (document.hidden) video.pause();
  });
  on('seeking', seek);
  on('seeked', seek);
  on('timeupdate', () => sample());
  on('pause', () => sample(true));
  on('ended', () => {
    sample(true);
    if (active() && !finished && video.ended) video.currentTime = frontier / 1000;
  });
  paint(saved, durationMs, false);
}
