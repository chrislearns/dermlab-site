// Drop results from an earlier screen or session, even if a read finishes after sign-out.
export function overview(projects) {
  const panel = document.getElementById('project-panel');
  const list = document.getElementById('project-list');
  const status = document.getElementById('project-status');
  const more = document.getElementById('project-more');
  let generation = 0;
  let cursor;

  function row(project) {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    const stage = document.createElement('small');
    const intake = document.createElement('p');
    const description = document.createElement('p');
    const methods = { apply: 'Applications open', closed: 'Applications closed', invite_only: 'Invitation only' };
    summary.textContent = project.name;
    stage.textContent = project.status;
    summary.append(stage);
    const privacy = project.privacy === 'public' ? 'Public' : 'Private';
    const method = project.status === 'active' ? project.applicationMethod : 'closed';
    intake.textContent = privacy + ' · ' + methods[method];
    description.textContent = project.description;
    details.append(summary, intake);
    if (project.description) details.append(description);
    return details;
  }

  async function load() {
    const active = generation;
    more.hidden = true;
    status.textContent = 'Loading projects…';
    try {
      const { docs } = await projects.list(cursor);
      if (active !== generation) return;
      list.append(...docs.map(item => row(item.data())));
      cursor = docs.at(-1);
      status.textContent = list.childElementCount ? '' : 'No projects yet.';
      more.textContent = 'Load more projects';
      more.hidden = docs.length < 50;
    } catch {
      if (active !== generation) return;
      status.textContent = 'Could not load projects.';
      more.textContent = 'Try again';
      more.hidden = false;
    }
  }

  more.onclick = load;
  return function show(visible) {
    if (visible === !panel.hidden) return;
    generation++;
    panel.hidden = !visible;
    cursor = undefined;
    list.replaceChildren();
    status.textContent = '';
    more.hidden = true;
    if (visible) load();
  };
}
