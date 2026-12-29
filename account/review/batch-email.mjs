const get = (id) => document.getElementById('batchMail' + id);
const number = (n) => n.toLocaleString('en-US');
const people = (n) => number(n) + (n === 1 ? ' person' : ' people');

export function batchEmail(call) {
  const dialog = get('');
  const open = get('Open');
  const select = get('Select');
  const status = get('Status');
  const card = get('Content');
  const capacity = get('Capacity');
  const send = get('Send');
  const cancel = get('Cancel');
  const retry = get('Retry');
  const close = get('Close');
  let choices = [],
    defaultBatch,
    controller,
    preview,
    sending = false;

  function label() {
    const sent = choices.find((b) => b.id === defaultBatch)?.announcementQueued;
    open.querySelector('span').textContent = sent ? 'Batch email status' : 'Preview batch email';
  }
  function configure(snapshot, selected) {
    if (dialog.open) return;
    choices = snapshot.batches.filter((b) => b.status === 'open' || b.announcementQueued).reverse();
    const ids = choices.map((b) => b.id);
    defaultBatch = [selected, snapshot.current, choices[0]?.id].find((id) => ids.includes(id));
    open.hidden = !snapshot.batchEmail || !defaultBatch;
    label();
  }
  function reset() {
    controller?.abort();
    preview = undefined;
    card.hidden = capacity.hidden = retry.hidden = send.hidden = send.disabled = true;
    cancel.textContent = 'Cancel';
    status.textContent = '';
    get('Title').textContent = 'Email preview';
  }
  function dismiss() {
    if (sending) return;
    reset();
    dialog.close();
  }
  function render(data) {
    const { model, total, available, queued } = data;
    const link = new URL(model.url);
    if (link.origin !== 'https://dermlab.ai' || !link.pathname.startsWith('/projects/'))
      throw Error('Invalid project link');
    for (const [field, text] of Object.entries({
      From: model.from,
      Subject: model.subject,
      Heading: model.title,
      Intro: model.intro,
      Instructions: model.instructions,
      Link: model.action + '  →',
      Footer: model.footer,
    }))
      get(field).textContent = text;
    get('Link').href = link.href;
    card.hidden = false;
    if (queued) {
      const current = choices.find((b) => b.id === select.value);
      if (current) current.announcementQueued = true;
      const waiting = total - data.submitted - data.suppressed - data.failed - data.uncertain;
      get('Title').textContent = waiting ? 'Announcement queued' : 'Email status';
      status.textContent = [
        people(total),
        number(data.submitted) + ' submitted to the email provider',
        waiting && number(waiting) + ' waiting',
        data.suppressed && number(data.suppressed) + ' skipped',
        data.failed && number(data.failed) + ' failed',
        data.uncertain && number(data.uncertain) + ' need verification',
      ]
        .filter(Boolean)
        .join(' · ');
      label();
      retry.hidden = !waiting;
      cancel.textContent = 'Done';
      send.hidden = send.disabled = capacity.hidden = true;
      preview = undefined;
      return;
    }
    status.textContent =
      people(total) +
      ' · Approved members, project admins and application reviewers. One email per verified address.';
    capacity.hidden = total <= available;
    if (!capacity.hidden)
      capacity.textContent = available
        ? 'Up to ' + number(available) + ' can go out now. The rest will queue until more email slots open.'
        : 'The sending limit has been reached. Emails will queue until capacity returns.';
    if (!data.preview || !total) return;
    preview = { batch: select.value, confirm: data.preview };
    send.textContent = 'Send to ' + people(total);
    send.hidden = send.disabled = false;
  }
  function failed(error) {
    preview = undefined;
    send.hidden = send.disabled = card.hidden = true;
    status.textContent =
      error.status === 409
        ? error.message
        : 'We couldn’t confirm the latest status. Check again before sending.';
    retry.hidden = false;
  }
  async function refresh() {
    if (sending || !dialog.open) return;
    reset();
    const { signal } = (controller = new AbortController());
    status.textContent = 'Checking recipients and email status…';
    try {
      const data = await call('previewBatchEmail', { batch: select.value }, signal);
      if (!signal.aborted && dialog.open) render(data);
    } catch (error) {
      if (!signal.aborted && dialog.open) failed(error);
    }
  }
  open.onclick = () => {
    if (open.hidden || dialog.open) return;
    select.replaceChildren(
      ...choices.map(
        (b) => new Option('Batch ' + b.id.toUpperCase() + ' · ' + number(b.size) + ' photos', b.id),
      ),
    );
    select.value = defaultBatch;
    dialog.showModal();
    dialog.scrollTop = 0;
    refresh();
  };
  send.onclick = async () => {
    if (sending || !dialog.open || send.disabled || preview?.batch !== select.value) return;
    const intent = preview;
    const { signal } = controller;
    preview = undefined;
    sending = close.disabled = send.disabled = select.disabled = cancel.disabled = true;
    status.textContent = 'Queueing your announcement…';
    try {
      const data = await call('sendBatchEmail', intent, signal);
      if (signal.aborted || !dialog.open) return;
      if (!data.queued) throw Error();
      render(data);
    } catch (error) {
      if (!signal.aborted && dialog.open) failed(error);
    } finally {
      sending = close.disabled = select.disabled = cancel.disabled = false;
      if (dialog.open) {
        dialog.scrollTop = 0;
        close.focus({ preventScroll: true });
      }
    }
  };
  select.onchange = retry.onclick = refresh;
  close.onclick = cancel.onclick = dismiss;
  dialog.oncancel = (event) => {
    event.preventDefault();
    dismiss();
  };
  return {
    configure,
    get open() {
      return dialog.open;
    },
    dispose() {
      reset();
      dialog.close();
      card.replaceChildren();
      select.replaceChildren();
    },
  };
}
