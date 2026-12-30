// The directory supplies a snapshot of visible rows, never email addresses.
// One draft ID survives edits and retries. Only the confirmation queues mail.
export function composeMemberEmail({editor, dialog, el, button, people, label, group, call, current, close, done}) {
  const audience = {accounts:people.map(person => person.id), group, draft:crypto.randomUUID()};
  const count = people.length.toLocaleString() + (people.length === 1 ? ' member' : ' members');
  const heading = el('h2', 'Email members');
  heading.tabIndex = -1;
  const recipients = el('details');
  const names = el('ul');
  for (const person of people) names.append(el('li', person.name));
  recipients.append(el('summary', count + ' · ' + label), names);

  const fields = el('div', '', 'member-email-fields');
  const subject = el('input');
  subject.placeholder = 'Subject line';
  subject.maxLength = 120;
  subject.autocomplete = 'off';
  const body = el('textarea');
  body.rows = 7;
  body.maxLength = 3000;
  body.placeholder = 'Write your message…';
  for (const [name, control] of [['Subject', subject], ['Message', body]]) {
    const field = el('label', name);
    control.required = true;
    field.append(control);
    fields.append(field);
  }
  fields.append(el('small', 'Leave out links and email addresses. DermLab adds a “Go to project” button.'));
  const proof = el('div', '', 'member-email-proof');
  const status = el('p', '', 'member-email-status');
  status.setAttribute('role', 'status');
  fields.oninput = () => { status.textContent = ''; };
  const footer = el('div', '', 'member-email-actions');
  const cancel = button('Cancel', done);
  const preview = button('Preview email', () => request(false), 'primary');
  const edit = button('Edit message', () => {
    confirmation = null;
    write();
    body.focus({preventScroll:true});
  });
  const send = button('Send to ' + count, () => request(true), 'primary');
  footer.append(cancel, edit, preview, send);
  editor.append(heading, recipients, fields, proof, status, footer);
  let confirmation, busy = false;

  function write() {
    heading.textContent = 'Email members';
    status.textContent = '';
    proof.hidden = edit.hidden = send.hidden = true;
    fields.hidden = cancel.hidden = preview.hidden = false;
    dialog.scrollTop = 0;
  }
  function showPreview(plan) {
    const {model, total, available} = plan;
    heading.textContent = 'Email preview';
    const brand = el('strong', 'DermLab');
    brand.append(el('span', '.'));
    proof.replaceChildren(
      brand, el('h3', model.title), el('p', model.intro, 'member-email-body'), el('p', model.instructions),
      el('span', model.action + '  →'), el('p', 'The DermLab team'), el('small', model.footer),
    );
    status.textContent = 'DermLab will send a separate email to each verified address.' +
      (available < total ? ' ' + (total - available).toLocaleString() + ' may wait for sending capacity.' : '');
    fields.hidden = cancel.hidden = preview.hidden = true;
    proof.hidden = edit.hidden = send.hidden = false;
    recipients.open = false;
    dialog.scrollTop = 0;
    heading.focus({preventScroll:true});
  }
  function success() {
    heading.textContent = 'Email queued';
    proof.hidden = edit.hidden = send.hidden = true;
    status.textContent = 'Queued for ' + count + '. DermLab rechecks each person before sending.';
    const back = button('Back to members', done, 'primary');
    footer.replaceChildren(back);
    dialog.scrollTop = 0;
    heading.focus({preventScroll:true});
  }
  async function request(sending) {
    if (busy || !current() || sending !== !!confirmation) return;
    if (!sending) {
      for (const field of [subject, body]) {
        if (!field.value.trim()) {
          status.textContent = field === subject ? 'Enter a subject.' : 'Enter a message.';
          field.focus();
          return;
        }
      }
    }
    busy = true;
    const controls = [cancel, preview, send, edit, subject, body];
    for (const node of controls) node.disabled = true;
    status.textContent = sending ? 'Queuing email…' : 'Checking recipients…';
    try {
      const result = await call(sending ? {action:'sendMemberEmail', ...confirmation} :
        {action:'previewMemberEmail', ...audience, subject:subject.value.trim(), body:body.value.trim()});
      if (!current()) return;
      if (result.total !== people.length || result.queued !== sending) throw Error();
      if (sending) return success();
      if (!result.preview || !result.model) throw Error();
      showPreview(result);
      confirmation = {...audience, subject:result.model.subject, body:result.model.intro, confirm:result.preview};
    } catch (error) {
      if (!current()) return;
      if ([401,403].includes(error.status)) return close();
      if (error.feedback) {
        confirmation = null;
        write();
        send.textContent = 'Send to ' + count;
        status.textContent = error.feedback;
      } else if (sending) {
        // If a response was lost, retry with the identical confirmation.
        edit.hidden = true;
        send.textContent = 'Retry confirmation';
        status.textContent = 'Couldn’t confirm the send. Retry here to avoid a duplicate.';
      } else {
        status.textContent = 'Couldn’t load the preview. Please try again.';
      }
    } finally {
      busy = false;
      for (const node of controls) node.disabled = false;
    }
  }
  write();
  subject.focus({preventScroll:true});
}
