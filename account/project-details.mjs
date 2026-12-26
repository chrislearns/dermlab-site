export const audiences = { private: 'Private', public: 'Signed-in users', anyone: 'Anyone' };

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
  let session;

  function close() {
    session = null;
    dialog.close();
    form.reset();
    error.textContent = '';
  }

  function open(project, onSaved) {
    session = { project, onSaved, id: project?.id ?? crypto.randomUUID() };
    get('action').textContent = project ? 'Edit' : 'New';
    save.textContent = project ? 'Save changes' : 'Create draft';
    get('name').value = project?.name ?? '';
    get('description').value = project?.description ?? '';
    get('access').hidden = !project;
    if (project) {
      for (const key of ['privacy', 'status', 'applicationMethod']) setting(key).value = project[key];
    }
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
