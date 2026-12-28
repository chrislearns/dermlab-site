import { types } from './qualification.mjs?v=16';
import { markdown } from './markdown.mjs?v=12';

export const audiences = { private: 'Private', public: 'Signed-in users', unlisted: 'Unlisted', anyone: 'Anyone' };

// One date convention for Firestore timestamps, freshly saved Dates and HTML date inputs.
function calendarDay(value) {
  if (!value) return '';
  const date = value.toDate ? value.toDate() : new Date(value);
  return date.toISOString().slice(0, 10);
}

const dateLabel = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
});

export function scheduleLabel(project) {
  const start = calendarDay(project.startDate);
  const end = calendarDay(project.endDate);
  if (!start) return 'Unscheduled';
  const first = dateLabel.format(new Date(start));
  if (end === start) return first;
  return end ? first + ' – ' + dateLabel.format(new Date(end)) : first + ' · No end date';
}

export function projectCopy(description, style = '') {
  const copy = markdown(description);
  if (style) copy.classList.add(style);
  return copy;
}

export function synopsisCopy(text, card = false) {
  const copy = markdown(text, { inline: true, card });
  copy.classList.add('project-synopsis');
  return copy;
}

export function projectEditor(projects) {
  const get = id => document.getElementById('project-' + id);
  const setting = key => get(key === 'status' ? 'status-select' : key);
  const dialog = get('dialog');
  const form = get('form');
  const error = get('error');
  const save = get('save');
  const cancel = get('cancel');
  const start = get('start');
  const end = get('end');
  const options = Object.entries(types).map(([key, title]) => {
    const label = document.createElement('label');
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.value = key;
    label.append(check, title);
    get('types').append(label);
    return check;
  });
  function toggleTypes() { get('types').hidden = setting('applicationMethod').value === 'closed'; }
  setting('applicationMethod').onchange = toggleTypes;
  let session;
  const preview = get('preview');
  const rendered = get('render');
  function refreshPreview() {
    if (!session || !preview.open) return;
    rendered.replaceChildren(synopsisCopy(get('synopsis').value), projectCopy(get('description').value));
  }
  preview.ontoggle = refreshPreview;
  get('synopsis').oninput = get('description').oninput = refreshPreview;

  function close() {
    session = null;
    preview.open = false;
    get('approval').open = false;
    rendered.replaceChildren();
    dialog.close();
    form.reset();
    error.textContent = '';
  }

  function open(project, onSaved) {
    session = { project, onSaved, id: project?.id ?? crypto.randomUUID() };
    get('action').textContent = project ? 'Edit' : 'New';
    save.textContent = project ? 'Save changes' : 'Create draft';
    get('name').value = project?.name ?? '';
    get('name').oninput = () => { get('email-title').textContent = get('name').value.trim() || 'your project'; };
    get('name').oninput();
    get('welcome').value = project?.approvalEmail?.welcome ?? '';
    get('instructions').value = project?.approvalEmail?.instructions ?? '';
    get('synopsis').value = project?.synopsis ?? '';
    get('description').value = project?.description ?? '';
    get('access').hidden = !project;
    if (project) {
      for (const key of ['privacy', 'status', 'applicationMethod']) setting(key).value = project[key];
    }
    for (const check of options) {
      check.disabled = project?.id === 'derm1m-review' && !['medical', 'resident', 'attending'].includes(check.value);
      check.checked = !check.disabled && !!project?.eligibleUserTypes?.includes(check.value);
    }
    toggleTypes();
    start.value = calendarDay(project?.startDate);
    end.value = calendarDay(project?.endDate);
    error.textContent = '';
    save.disabled = cancel.disabled = false;
    dialog.showModal();
  }

  cancel.onclick = close;
  dialog.oncancel = event => {
    event.preventDefault();
    if (!save.disabled) close();
  };
  form.onsubmit = async event => {
    event.preventDefault();
    const active = session;
    if (!active || save.disabled) return;
    const name = get('name').value.trim();
    const description = get('description').value.trim();
    if (!name || !description) {
      error.textContent = 'Enter a name and description.';
      return;
    }
    if (end.value && (!start.value || end.value < start.value)) {
      error.textContent = 'Choose a start date on or before the end date.';
      return;
    }
    const details = { name, description, startDate: start.valueAsDate, endDate: end.valueAsDate };
    if (active.project && !get('types').hidden) {
      const selected = options.filter(input => input.checked).map(input => input.value);
      if (!selected.length) { error.textContent = 'Choose at least one eligible user type.'; return; }
      details.eligibleUserTypes = selected;
    }
    const welcome = get('welcome').value.trim();
    const instructions = get('instructions').value.trim();
    if ([welcome,instructions].some(text => /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]|https?:|www\.|\b[\w-]+\.[a-z]{2,}\b|@/i.test(text))) {
      get('approval').open = true;
      error.textContent = 'Use plain text without links or email addresses in the approval email.';
      return;
    }
    const previous = active.project?.approvalEmail;
    if (welcome !== (previous?.welcome ?? '') || instructions !== (previous?.instructions ?? ''))
      details.approvalEmail = {templateId: 1, welcome, instructions};
    const synopsis = get('synopsis').value.trim();
    if (synopsis !== (active.project?.synopsis ?? '')) details.synopsis = synopsis;
    save.disabled = cancel.disabled = true;
    error.textContent = '';
    const { project, id, onSaved } = active;
    try {
      if (project) {
        for (const key of ['privacy', 'status', 'applicationMethod']) {
          if (setting(key).value !== project[key]) details[key] = setting(key).value;
        }
        await projects.update(id, details);
      } else {
        await projects.create({ id, ...details });
      }
    } catch {
      if (active !== session) return;
      error.textContent = 'Could not save the project. Check your connection and try again.';
      save.disabled = cancel.disabled = false;
      return;
    }
    if (active !== session) return;
    close();
    const base = project ?? { id, type: 'general', status: 'draft', privacy: 'private', applicationMethod: 'closed' };
    onSaved({ ...base, ...details });
  };
  return { open, close };
}
