import { projectPath } from './project-routes.mjs?v=1';
import { reviewPath, screening } from './review-link.mjs?v=3';
import { audience } from './qualification.mjs?v=16';
import { projectEditor, scheduleLabel, audiences, projectCopy, synopsisCopy } from './project-details.mjs?v=17';

// Drop results from an earlier screen or session, even if a read finishes after sign-out.
export function overview(projects, review, members, badges) {
  const panel = document.getElementById('project-panel');
  const list = document.getElementById('project-list');
  const status = document.getElementById('project-status');
  const more = document.getElementById('project-more');
  const add = document.getElementById('project-new');
  const editor = projectEditor(projects);
  const created = new Set();
  let generation = 0;
  let cursor;

  function row(project) {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    const stage = document.createElement('small');
    const intake = document.createElement('p');
    const methods = { apply: 'Applications open', closed: 'Applications closed', invite_only: 'Invitation only' };
    summary.textContent = project.name;
    stage.textContent = project.status;
    stage.className = 'chip ' + (project.status === 'active' ? 'positive' : 'neutral');
    summary.append(stage);
    const privacy = audiences[project.privacy];
    const method = project.status === 'active' ? project.applicationMethod : 'closed';
    intake.textContent = privacy + ' · ' + methods[method];
    if (method !== 'closed') intake.textContent += ' · ' + audience(project);
    const schedule = document.createElement('p');
    schedule.className = 'schedule';
    schedule.textContent = scheduleLabel(project);
    details.append(summary, intake, schedule);
    if (project.synopsis) details.append(synopsisCopy(project.synopsis));
    const screeningProject = project.id === screening.project && project.status === 'active';
    if (project.description && !screeningProject) details.append(projectCopy(project.description));
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'text';
    edit.textContent = 'Edit project';
    edit.onclick = () => editor.open(project, updated => {
      const next = row(updated);
      next.open = true;
      details.replaceWith(next);
      next.querySelector('summary').focus();
      status.textContent = 'Project saved.';
    });
    const actions = document.createElement('div');
    actions.className = 'card-actions';
    const reviewButton = document.createElement('button');
    reviewButton.type = 'button';
    reviewButton.className = 'text';
    reviewButton.textContent = 'Review applications';
    reviewButton.onclick = () => review(project);
    const roster = document.createElement('button');
    roster.type = 'button';
    roster.className = 'text';
    roster.textContent = 'View members';
    roster.setAttribute('aria-haspopup','dialog');
    roster.onclick = () => members(project);
    if (project.status === 'active') badges.mark(project.id, summary, reviewButton);
    actions.append(roster, reviewButton, edit);
    if (screeningProject) {
      const manage = document.createElement('a');
      manage.href = reviewPath({ ...screening, mode: 'admin' });
      manage.className = 'text manage-review';
      manage.textContent = 'Manage photo reviews';
      actions.prepend(manage);
    }
    summary.after(actions);
    if (project.status === 'active') {
      const page = document.createElement('a');
      page.href = projectPath(project.id, { admin: true });
      page.textContent = 'View project';
      page.className = 'text view-page';
      actions.append(page);
    }
    return details;
  }

  async function load() {
    const active = generation;
    more.hidden = true;
    status.textContent = 'Loading projects…';
    try {
      const { docs } = await projects.list(cursor);
      if (active !== generation) return;
      for (const item of docs) {
        if (!created.has(item.id)) list.append(row({ ...item.data(), id: item.id }));
      }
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

  add.onclick = () => editor.open(null, project => {
    created.add(project.id);
    const next = row(project);
    next.open = true;
    list.prepend(next);
    next.querySelector('summary').focus();
    status.textContent = 'Private draft created.';
  });
  more.onclick = load;
  return function show(visible) {
    if (visible === !panel.hidden) return;
    generation++;
    add.hidden = panel.hidden = !visible;
    if (!visible) editor.close();
    created.clear();
    cursor = undefined;
    list.replaceChildren();
    status.textContent = '';
    more.hidden = true;
    if (visible) load();
  };
}
