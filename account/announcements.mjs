const audiences = {
  project: 'Entire project',
  members: 'All approved members',
  staff: 'Admins and application reviewers',
  medical: 'Medical students',
  resident: 'Residents',
  attending: 'Attendings',
  undergraduate: 'Undergraduate students',
  ai_researcher: 'AI researchers',
  ai_engineer: 'AI engineers',
  researcher: 'Researchers',
  data_scientist: 'Data scientists',
  software_engineer: 'Software engineers',
  other: 'Other contributors',
};

// A detached editor cannot send or replace a newer session's contents.
export async function composeAnnouncement(host, api, project, close, refresh) {
  host.innerHTML = `
    <div class="dm-line"><strong>New announcement</strong><button class="dm-action" type="button">Cancel</button></div>
    <div class="notice-edit">
      <label>Project<select name="project"></select></label>
      <label>Audience<select name="group"></select></label>
      <small class="notice-reach"></small>
      <label>Message<textarea rows="6" maxlength="1600" autocomplete="off" placeholder="Share a project update…"></textarea></label>
      <small>In-app only. Recipients can’t reply. Leave out patient information.</small>
    </div>
    <div class="notice-preview" hidden>
      <small></small>
      <strong></strong>
      <div dir="auto"></div>
    </div>
    <div role="status"></div>
    <div class="notice-actions">
      <button class="dm-action" type="button" hidden>Edit</button>
      <button type="button" disabled>Preview announcement</button>
    </div>`;
  const get = q => host.querySelector(q);
  const study = get('[name=project]'), group = get('[name=group]'), text = get('textarea');
  const form = get('.notice-edit'), preview = get('.notice-preview'), status = get('[role=status]');
  const [cancel, edit, submit] = host.querySelectorAll('button');
  const valid = () => study.isConnected;
  const busy = value => {
    for (const control of [study, group, text, edit, submit]) control.disabled = value;
    if (!value) submit.disabled = !text.value.trim() || !study.value;
  };
  for (const [key, name] of Object.entries(audiences)) group.add(new Option(name, key));
  group.onchange = () => {
    get('.notice-reach').textContent = group.value === 'project'
      ? 'Approved members, admins and application reviewers.'
      : group.value === 'staff' ? 'Project staff only.' : 'Based on approved project membership.';
  };
  group.onchange();
  cancel.onclick = close;
  busy(true);
  try {
    let after;
    do {
      const result = await api('projects', { after });
      if (!valid()) return;
      for (const p of result.projects) study.add(new Option(p.name, p.id, false, p.id === project));
      after = result.next;
    } while (after);
    if (!study.length) {
      status.textContent = 'There are no active projects.';
      return;
    }
  } catch {
    status.textContent = 'Couldn’t load projects. Please reopen the editor.';
    return;
  }
  busy(false);
  text.oninput = study.onchange = () => busy(false);
  let draft;
  function reset() {
    draft = undefined;
    status.textContent = '';
    form.hidden = false;
    preview.hidden = edit.hidden = true;
    submit.textContent = 'Preview announcement';
    busy(false);
    text.focus();
  }
  edit.onclick = reset;
  submit.onclick = async () => {
    if (!valid() || submit.disabled) return;
    const sending = !!draft;
    const input = draft || {
      project: study.value, group: group.value, text: text.value.trim(), requestId: crypto.randomUUID(),
    };
    busy(true);
    status.textContent = sending ? 'Sending…' : 'Checking the audience…';
    try {
      const result = await api(sending ? 'sendAnnouncement' : 'previewAnnouncement', input);
      if (!valid()) return;
      const count = result.total.toLocaleString() + (result.total === 1 ? ' person' : ' people');
      if (sending) {
        status.textContent = 'Sent to ' + count + '.';
        cancel.textContent = 'Done';
        edit.hidden = submit.hidden = true;
        cancel.focus();
        refresh();
        return;
      }
      if (!result.total) {
        status.textContent = 'No other people in this group. Choose a different audience.';
        busy(false);
        return;
      }
      draft = { ...input, confirm: result.confirm };
      form.hidden = true;
      preview.hidden = edit.hidden = false;
      get('.notice-preview small').textContent = study.selectedOptions[0].textContent + ' · ' + audiences[input.group];
      get('.notice-preview strong').textContent = 'Preview for ' + count;
      get('.notice-preview div').textContent = input.text;
      status.textContent = 'One-way message in DermLab. No email will be sent.';
      submit.textContent = 'Send to ' + count;
      busy(false);
      edit.focus();
    } catch (error) {
      if (!valid()) return;
      if (error.status === 409) reset();
      busy(false);
      status.textContent = error.status === 409 ? 'The audience changed. Preview your message again.'
        : error.status === 403 ? 'Announcement access is unavailable.'
        : error.status === 429 ? 'Please wait a moment and try again.'
        : error.status === 400 ? 'Check the message and try again.'
        : sending ? 'Delivery unconfirmed. Retry this send to avoid duplicates.' : 'Preview unavailable. Try again.';
    }
  };
}
