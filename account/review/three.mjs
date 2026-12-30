const get = id => document.getElementById(id);
const labels = { yes: 'Yes', no: 'No', unsure: 'Unsure' };
const answers = Object.keys(labels);

export function accuracyDialog(call) {
  const scores = get('viewScores');
  const list = get('scoreList');
  get('closeScores').onclick = () => scores.close();
  get('compareViews').onclick = async () => {
    scores.showModal();
    list.textContent = 'Loading…';
    try {
      const { accuracy } = await call('info');
      if (!scores.open || !scores.isConnected) return;
      if (!accuracy) return scores.close();
      list.replaceChildren();
      for (const [key, title] of [['single','Single photo'],['three','Three photos']]) {
        const count = accuracy[key + 'Judged'] || 0;
        const matches = accuracy[key + 'Matches'] || 0;
        const line = document.createElement('div');
        line.className = 'row';
        const name = document.createElement('span');
        name.textContent = title;
        const note = document.createElement('small');
        note.textContent = count ? matches.toLocaleString() + ' of ' + count.toLocaleString() + ' matched'
          : 'No finalized decisions yet';
        const rate = document.createElement('strong');
        rate.textContent = count ? (100 * matches / count).toFixed(1) + '%' : '—';
        name.append(note);
        line.append(name, rate);
        list.append(line);
      }
    } catch {
      list.textContent = 'Unable to load your scores. Close and try again.';
    }
  };
}

// A card never owns a vote. Only the row submit handler can send answers.
export function rowCards() {
  const host = get('rowCards');
  const urls = new Set();
  let entries = [];
  function clear() {
    for (const url of urls) URL.revokeObjectURL(url);
    urls.clear();
    entries = [];
    host.replaceChildren();
    get('rowCancel').hidden = true;
    get('rowHint').textContent = '';
  }
  async function prepare(source, index, blob, comments, draft) {
    const card = document.importNode(get('rowCard').content.firstElementChild, true);
    const column = index + 1;
    const button = card.querySelector('.cycle');
    const input = card.querySelector('textarea');
    const img = card.querySelector('img');
    const locked = !!source.locked;
    card.toggleAttribute('data-locked', locked);
    card.querySelector('.watermark').hidden = !locked;
    img.alt = 'Review photo ' + column;
    if (blob) {
      const url = URL.createObjectURL(blob);
      urls.add(url);
      img.src = url;
      await img.decode();
    } else img.hidden = true;
    button.querySelector('kbd').textContent = column;
    button.setAttribute('aria-keyshortcuts', String(column));
    button.querySelector('span').textContent = !locked ? 'Cycle' : blob ? 'Locked' : 'Unavailable';
    input.setAttribute('aria-label', 'Comment on photo ' + column);
    input.value = draft?.comment ?? source.comment ?? '';
    input.hidden = !comments || (locked && !input.value);
    input.autocomplete = 'off';
    const caption = card.querySelector('.row-caption');
    if (Object.hasOwn(source,'caption')) {
      caption.textContent = source.caption === null ? 'Caption temporarily unavailable.' : source.caption || 'No caption available.';
      caption.hidden = false;
    }
    if (source.comments?.length) {
      const notes = card.querySelector('details');
      for (const { text } of source.comments) {
        const line = document.createElement('p');
        line.textContent = text;
        notes.append(line);
      }
      notes.hidden = false;
    }
    function pick(answer) {
      card.dataset.pick = answer;
      button.querySelector('strong').textContent = labels[answer];
      button.setAttribute('aria-label', 'Photo ' + column + ', ' + labels[answer] + (locked ? ', locked' : ', cycle answer'));
    }
    pick(draft?.answer || source.answer || 'yes');
    button.onclick = () => {
      if (!button.disabled && !locked) pick(answers[(answers.indexOf(card.dataset.pick) + 1) % 3]);
    };
    const value = () => ({ answer: card.dataset.pick, comment: input.value.trim() });
    const changed = () => !locked && (value().answer !== (source.answer || 'yes') ||
      value().comment !== (source.comment || ''));
    return { card, button, input, value, changed, locked, column, source };
  }
  function mount(cards, editing, rechecked) {
    entries = cards;
    host.replaceChildren(...cards.map(c => c.card));
    const count = cards.filter(c => !c.locked).length;
    get('rowCancel').hidden = !editing || !count;
    get('rowSubmit').querySelector('span').textContent = editing
      ? count ? 'Save changes' : 'Back to review'
      : 'Submit ' + count + (count === 1 ? ' photo' : ' photos');
    get('rowHint').textContent = rechecked ? 'Locks changed. Check the row before saving again.'
      : editing ? count ? 'Edit unlocked answers. Locked votes stay unchanged.' : 'All answers in this row are locked.'
      : 'Press ' + ['1', '1 or 2', '1, 2 or 3'][count-1] + ' to cycle Yes → No → Unsure';
  }
  return {
    clear, prepare, mount,
    dirty: () => entries.some(e => e.changed()),
    values: editing => entries.flatMap(e => {
      if (e.locked || (editing && !e.changed())) return [];
      return [{ ...(editing ? { column:e.column } : { token:e.source.token }), ...e.value() }];
    }),
    cycle: index => entries[index]?.button.click(),
    refresh(disabled) {
      for (const e of entries) e.button.disabled = e.input.disabled = disabled || e.locked;
      get('rowSubmit').disabled = disabled || !entries.length;
      get('rowCancel').disabled = disabled;
    },
  };
}
