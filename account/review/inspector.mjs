const get = (id) => document.getElementById(id);
const stages = ['Resolved', 'Tier 1', 'Tier 2', 'Tier 3', 'Admin'];
const outcomes = { yes: 'Resolved · Yes', no: 'Resolved · No', exclude: 'Unreviewable' };
export function inspector(call) {
  const panel = get('photoBrowser'),
    view = get('inspection'),
    image = get('inspected');
  const batch = get('photoBatch'),
    filter = get('photoFilter'),
    message = get('browseMessage');
  const prev = get('priorPhoto'),
    next = get('nextPhoto'),
    notes = get('photoComments');
  const more = get('olderNotes'),
    form = get('addAdminComment'),
    draft = get('adminComment');
  let controller,
    url,
    expiry,
    photos = [],
    index = 0,
    hasMore = false,
    selected,
    after,
    active;
  let linked = location.hash === '#photos';
  function clear() {
    controller?.abort();
    clearTimeout(expiry);
    image.removeAttribute('src');
    image.hidden = true;
    if (url) URL.revokeObjectURL(url);
    url = null;
    view.hidden = true;
    message.textContent = '';
    selected = null;
    after = null;
    more.hidden = true;
    notes.replaceChildren();
    form.reset();
    delete draft.dataset.request;
    form.inert = false;
    batch.disabled = filter.disabled = false;
    prev.disabled = next.disabled = true;
  }
  function close() {
    clear();
    panel.hidden = true;
    photos = [];
    if (location.hash === '#photos') history.replaceState(null, '', location.pathname + location.search);
  }
  function visibility() {
    if (document.hidden && !panel.hidden) close();
  }
  document.addEventListener('visibilitychange', visibility);
  function renderNote(entry) {
    const line = document.createElement('article');
    const subtitle = document.createElement('small');
    const body = document.createElement('p');
    const label = entry.kind === 'admin' ? 'Admin note' : stages[entry.tier];
    subtitle.textContent = [
      label,
      entry.withdrawn ? 'Undone' : entry.kind === 'late' ? 'Late vote' : '',
      new Date(entry.at).toLocaleString(),
    ]
      .filter(Boolean)
      .join(' · ');
    body.textContent = entry.text;
    line.append(subtitle, body);
    notes.append(line);
  }
  async function loadNotes(signal, append = false) {
    const result = await call('comments', { ...selected, after: append ? after : null }, signal);
    if (signal.aborted) return;
    if (!append) notes.replaceChildren();
    for (const row of result.rows) renderNote(row);
    after = result.after;
    more.hidden = !after;
    if (!notes.childElementCount) notes.textContent = 'No comments yet.';
  }
  function fail(error, signal) {
    if (signal.aborted) return;
    clear();
    message.textContent =
      error.status === 409 ? 'The photo changed. Refresh the selection.' : 'Photos unavailable.';
    const retry = document.createElement('button');
    retry.className = 'pill';
    retry.textContent = 'Reload photos';
    retry.onclick = reset;
    message.append(' ', retry);
  }
  async function show(position) {
    clear();
    if (document.hidden) return close();
    controller = new AbortController();
    const { signal } = controller;
    const query = batch.value
      ? { batch: batch.value, filter: filter.value }
      : { allReleased: true, filter: filter.value };
    message.textContent = 'Loading photo…';
    try {
      if (position >= photos.length) {
        const last = photos.at(-1);
        const after = query.allReleased && last ? { batch: last.batch, slot: last.slot } : last?.slot;
        const page = await call('browse', { ...query, after }, signal);
        if (signal.aborted) return;
        photos.push(...page.photos);
        hasMore = page.more;
      }
      if (!photos.length) {
        message.textContent = 'No photos match this status.';
        return;
      }
      index = Math.min(position, photos.length - 1);
      const entry = photos[index];
      selected = { batch: entry.batch ?? query.batch, filter: query.filter, slot: entry.slot, sequence: entry.sequence };
      const [blob] = await Promise.all([call('browseImage', selected, signal), loadNotes(signal)]);
      if (signal.aborted) return;
      url = URL.createObjectURL(blob);
      image.src = url;
      await image.decode();
      if (signal.aborted) return;
      get('photoState').textContent =
        outcomes[entry.final] || (entry.untouched ? 'Tier 1 · Not reviewed' : stages[entry.tier]);
      get('photoNumber').textContent =
        (query.allReleased ? 'Batch ' + entry.batch.toUpperCase() + ' · ' : '') +
        'Photo ' + (entry.slot + 1).toLocaleString();
      prev.disabled = index === 0;
      next.disabled = !hasMore && index + 1 === photos.length;
      message.textContent = '';
      view.hidden = false;
      image.hidden = false;
      expiry = setTimeout(close, 15 * 60 * 1000);
    } catch (error) {
      fail(error, signal);
    }
  }
  function reset() {
    photos = [];
    hasMore = false;
    return show(0);
  }
  function open(status = 'all') {
    if (!batch.options.length) return;
    panel.hidden = false;
    batch.value = active;
    filter.value = status;
    reset();
    filter.focus({ preventScroll: true });
    panel.scrollIntoView({ block: 'start' });
  }
  function configure(data) {
    if (!panel.hidden) close();
    const released = data.batches.filter((b) => ['open', 'paused', 'complete'].includes(b.status));
    batch.replaceChildren(...released.map((b) => new Option(b.id.toUpperCase() + ' · ' + b.status, b.id)));
    active = data.current || released.at(-1)?.id;
    if (released.length > 1 && data.openAdmin !== undefined) {
      batch.prepend(new Option('All released batches', ''));
      active = '';
    }
    if (linked && data.browseEnabled && released.length) {
      linked = false;
      open();
    }
  }
  prev.onclick = () => show(index - 1);
  next.onclick = () => show(index + 1);
  batch.onchange = filter.onchange = reset;
  get('closeBrowser').onclick = close;
  more.onclick = async () => {
    const { signal } = controller;
    more.disabled = true;
    try {
      await loadNotes(signal, true);
    } catch (error) {
      fail(error, signal);
    } finally {
      more.disabled = false;
    }
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    const comment = draft.value.trim();
    if (!selected || !comment || form.inert) return;
    const { signal } = controller;
    const requestId = draft.dataset.request || crypto.randomUUID();
    draft.dataset.request = requestId;
    form.inert = true;
    batch.disabled = filter.disabled = true;
    prev.disabled = next.disabled = true;
    message.textContent = 'Saving comment…';
    try {
      await call('adminComment', { ...selected, comment, requestId }, signal);
      if (signal.aborted) return;
      draft.value = '';
      delete draft.dataset.request;
      message.textContent = 'Comment saved.';
      await loadNotes(signal);
    } catch (error) {
      if (!signal.aborted)
        message.textContent =
          error.status === 409
            ? 'Photo updated. Reopen it before adding a comment.'
            : 'Could not confirm the save. Retry.';
    } finally {
      if (!signal.aborted) {
        form.inert = false;
        batch.disabled = filter.disabled = false;
        prev.disabled = index === 0;
        next.disabled = !hasMore && index + 1 === photos.length;
      }
    }
  };
  draft.oninput = () => {
    delete draft.dataset.request;
  };
  return {
    open,
    configure,
    dispose() {
      document.removeEventListener('visibilitychange', visibility);
      close();
    },
  };
}
