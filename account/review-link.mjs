import { projectPath } from './project-routes.mjs?v=1';
// A shared link identifies a task. Resolve membership, batch and assignment
// on the server for the person opening the link. Never accept a return URL.
export const screening = { project: 'derm1m-review', task: 'relevance' };

export function reviewTarget(search, legacy = false) {
  const query = new URLSearchParams(search);
  if (['project', 'task', 'mode'].some((key) => query.getAll(key).length > 1)) return null;
  const project = query.get('project') ?? (legacy ? screening.project : null);
  const task = query.get('task') ?? (legacy ? screening.task : null);
  const mode = query.get('mode') || '';
  if (project !== screening.project || !task || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(task)) return null;
  if (!['', 'admin', 'adjudicate', 'tutorial'].includes(mode)) return null;
  return { project, task, mode };
}

function parameters({ project, task, mode }) {
  const query = new URLSearchParams({ project, task });
  if (mode) query.set('mode', mode);
  return query;
}
export function reviewPath({ project = screening.project, task = screening.task, mode } = screening) {
  const query = new URLSearchParams({ task });
  if (mode) query.set('mode', mode);
  return projectPath(project) + 'review/?' + query;
}
export const signInPath = (target) => '/account/?review=1&' + parameters(target) + '#signin';
