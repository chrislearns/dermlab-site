// The picker gets names and project roles only after an admin check. Bulk
// selection fills the same set as manual selection. The roster is fixed at Send.
const roles = {
  project: 'Everyone in this project', admin: 'Project admins',
  medical: 'Medical students', resident: 'Residents', attending: 'Attendings',
  undergraduate: 'Undergraduate students', ai_researcher: 'AI researchers',
  ai_engineer: 'AI engineers', researcher: 'Researchers', data_scientist: 'Data scientists',
  software_engineer: 'Software engineers', other: 'Other contributors',
};
const name = person => [person.firstName, person.lastName].filter(Boolean).join(' ');
const normalize = text => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().trim().replace(/\s+/g, ' ');

export async function composeGroup(host, api, project, close, open) {
  host.innerHTML = `
    <div class="dm-line"><strong>New group chat</strong><button class="dm-action" id="dm-group-cancel">Cancel</button></div>
    <div id="dm-choose-people">
      <label>Project<select id="dm-group-project"></select></label>
      <label>Add a group<select id="dm-group-role"></select></label>
      <label>Pick people<input type="search" id="dm-group-search" placeholder="Search by name" autocomplete="off"></label>
      <div class="dm-line"><small id="dm-group-count" aria-live="polite"></small><button class="dm-action" id="dm-clear-people">Clear all</button></div>
      <div id="dm-group-list" role="group" aria-label="Choose group members"></div>
      <div class="notice-actions"><button id="dm-group-next" disabled>Next</button></div>
    </div>
    <div id="dm-group-draft" hidden>
      <div class="dm-line"><small id="dm-group-summary"></small><button class="dm-action" id="dm-edit-people">Edit people</button></div>
      <div id="dm-group-names"></div>
      <label>Group name<input id="dm-group-name" maxlength="80" placeholder="Name the conversation" autocomplete="off"></label>
      <label>First message<textarea rows="4" maxlength="1600" placeholder="Write a message…" autocomplete="off"></textarea></label>
      <small>Everyone listed can see who’s in the chat and reply. Leave out patient information.</small>
      <div class="notice-actions"><button id="dm-group-send" disabled>Create group and send</button></div>
    </div>
    <div role="status"></div>`;
  const get = id => host.querySelector('#dm-' + id);
  const study = get('group-project'), role = get('group-role'), search = get('group-search');
  const next = get('group-next'), clear = get('clear-people'), list = get('group-list');
  const picker = get('choose-people'), draft = get('group-draft'), edit = get('edit-people');
  const title = get('group-name'), text = host.querySelector('textarea'), submit = get('group-send');
  const status = host.querySelector('[role=status]');
  const valid = () => study.isConnected;
  const selected = new Set();
  let people = [], limit, version = 0, pending;
  const chosen = () => people.filter(p => selected.has(p.id));
  const matches = (p, key) => key === 'project' || (key === 'admin' ? p.admin : p.role === key);
  const count = () => {
    get('group-count').textContent = selected.size + ' selected · ' + (selected.size < 2 ? 'Pick at least 2' : 'Plus you');
    clear.disabled = !selected.size;
    next.disabled = selected.size < 2 || selected.size >= limit;
    status.textContent = selected.size >= limit ? 'Choose up to ' + (limit - 1) + ' people plus yourself.' : '';
  };
  function render() {
    list.replaceChildren();
    const needle = normalize(search.value);
    for (const person of people) {
      if (needle && !normalize(name(person)).includes(needle)) continue;
      const item = document.createElement('label');
      const toggle = document.createElement('input');
      toggle.type = 'checkbox';
      toggle.checked = selected.has(person.id);
      toggle.onchange = () => {
        if (toggle.checked) selected.add(person.id);
        else selected.delete(person.id);
        count();
      };
      item.append(toggle, document.createTextNode(name(person)));
      list.append(item);
    }
    if (!list.childElementCount) list.textContent = needle ? 'No matching members.' : 'No other members yet.';
    list.scrollTop = 0;
    count();
  }
  async function loadPeople() {
    const run = ++version;
    selected.clear();
    people = [];
    count();
    list.textContent = 'Loading people…';
    role.replaceChildren(new Option('Choose a group to add', ''));
    search.value = '';
    role.disabled = search.disabled = true;
    try {
      const result = await api('groupContacts', { project: study.value });
      if (!valid() || run !== version) return;
      ({ people, limit } = result);
      for (const [key, value] of Object.entries(roles)) {
        const total = people.filter(p => matches(p, key)).length;
        if (total) role.add(new Option(value + ' (' + total + ')', key));
      }
      role.disabled = search.disabled = false;
      render();
    } catch {
      if (valid() && run === version) list.textContent = 'Couldn’t load members. Reopen the group editor to try again.';
    }
  }
  get('group-cancel').onclick = close;
  study.onchange = loadPeople;
  role.onchange = () => {
    if (!role.value) return;
    for (const p of people) if (matches(p, role.value)) selected.add(p.id);
    role.value = search.value = '';
    render();
  };
  search.oninput = render;
  clear.onclick = () => { selected.clear(); render(); };
  const update = () => { submit.disabled = !title.value.trim() || !text.value.trim(); };
  title.oninput = text.oninput = update;
  next.onclick = () => {
    get('group-summary').textContent = study.selectedOptions[0].text + ' · ' + (selected.size + 1) + ' people';
    get('group-names').textContent = ['You', ...chosen().map(name)].join(', ');
    picker.hidden = true;
    draft.hidden = false;
    update();
    host.scrollTop = 0;
    title.focus();
  };
  edit.onclick = () => {
    status.textContent = '';
    draft.hidden = true;
    picker.hidden = false;
    host.scrollTop = 0;
    search.focus();
  };
  submit.onclick = async () => {
    if (!valid() || submit.disabled) return;
    pending ||= {
      project: study.value, members: chosen().map(p => p.id), title: title.value.trim(),
      text: text.value.trim(), requestId: crypto.randomUUID(),
    };
    title.disabled = text.disabled = edit.disabled = submit.disabled = true;
    status.textContent = 'Creating group…';
    try {
      const { id } = await api('createGroup', pending);
      if (valid()) open({ group: true, id, project: pending.project, projectName: study.selectedOptions[0].text,
        firstName: pending.title, lastName: '' });
    } catch (error) {
      if (!valid()) return;
      if ([400, 401, 403, 409, 413, 429].includes(error.status)) {
        pending = undefined;
        title.disabled = text.disabled = edit.disabled = false;
        submit.textContent = 'Create group and send';
        status.textContent = error.status === 429 ? 'Wait a minute and try again.'
          : [400, 413].includes(error.status) ? 'Check the group name, message and selection.'
          : 'Couldn’t start this chat. Check that the selected people can message each other.';
      } else {
        submit.textContent = 'Retry';
        status.textContent = 'Couldn’t confirm sending. Retry to check the same message.';
      }
      submit.disabled = false;
    }
  };
  study.disabled = role.disabled = search.disabled = clear.disabled = true;
  try {
    let after;
    do {
      const response = await api('projects', { after });
      if (!valid()) return;
      for (const p of response.projects) study.add(new Option(p.name, p.id, false, p.id === project));
      after = response.next;
    } while (after);
    if (!study.length) {
      status.textContent = 'There are no active projects.';
      return;
    }
    study.disabled = false;
    await loadPeople();
  } catch {
    if (valid()) status.textContent = 'Couldn’t load projects. Reopen the group editor to try again.';
  }
}
