import { screening } from './review-link.mjs?v=3';
// One bounded count per active project, shared by all the controls leading to its queue.
// The member view never downloads the list of applicants to draw a badge.
export function approvalBadges(api) {
  const projects = new Map();
  let scope,
    uid,
    canDecideOwn,
    timer,
    user,
    memberProject,
    alertVersion = 0;
  const adminButton = document.getElementById('admin-view');
  function clearAlert() {
    adminButton.classList.remove('release-due');
    adminButton.removeAttribute('title');
  }
  async function reviewAlert() {
    if (!memberProject || document.hidden) return;
    const version = ++alertVersion;
    try {
      const token = await user.getIdToken();
      if (version !== alertVersion) return;
      const result = await fetch('https://dermlab-review-11533392174.us-central1.run.app/review', {
        method: 'POST',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...screening, admin: true, action: 'progress', allReleased: true }),
      });
      if (!result.ok) throw Error();
      const { live } = await result.json();
      if (version !== alertVersion) return;
      clearAlert();
      if (live?.alerts?.length) {
        adminButton.classList.add('release-due');
        adminButton.title = 'Photo review update available in Admin';
      }
    } catch {
      if (version === alertVersion) clearAlert();
    }
  }

  function paint(control, value) {
    let dot = control.querySelector('.approval-badge');
    if (!value) {
      dot?.remove();
      control.removeAttribute('aria-description');
      return;
    }
    if (!dot) {
      dot = document.createElement('span');
      dot.className = 'approval-badge';
      dot.setAttribute('aria-hidden', 'true');
      control.append(dot);
    }
    dot.textContent = value;
    control.setAttribute(
      'aria-description',
      value + (value === '1' ? ' pending application' : ' pending applications'),
    );
  }

  async function refresh(id) {
    const entry = projects.get(id);
    if (!entry || document.hidden) return;
    for (const el of entry.controls) if (!el.isConnected) entry.controls.delete(el);
    if (!entry.controls.size) {
      projects.delete(id);
      return;
    }
    const request = ++entry.revision;
    let value = '';
    try {
      const count = await api.pendingCount(id, canDecideOwn ? null : uid);
      if (count) value = count;
    } catch {
      // Never retain stale counts on an access or network failure.
    }
    if (entry !== projects.get(id) || request !== entry.revision) return;
    entry.value = value;
    for (const control of entry.controls) paint(control, value);
  }

  function mark(id, ...controls) {
    if (!scope) return;
    let entry = projects.get(id);
    if (!entry) {
      entry = { controls: new Set(), revision: 0 };
      projects.set(id, entry);
      queueMicrotask(() => {
        if (entry === projects.get(id)) refresh(id);
      });
    }
    for (const control of controls) {
      entry.controls.add(control);
      paint(control, entry.value);
    }
  }

  function refreshAll() {
    if (!document.hidden) for (const id of projects.keys()) refresh(id);
    reviewAlert();
  }
  document.addEventListener('visibilitychange', refreshAll);
  window.addEventListener('focus', refreshAll);
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) refreshAll();
  });

  function show(account, project, own, adminView) {
    user = account;
    const next = user ? [user.uid, project, own, adminView].join('/') : '';
    if (scope === next) return;
    scope = next;
    clearInterval(timer);
    alertVersion++;
    clearAlert();
    memberProject = !!user && !adminView && project === screening.project;
    reviewAlert();
    for (const entry of projects.values()) for (const control of entry.controls) paint(control, '');
    projects.clear();
    if (!scope) return;
    uid = user.uid;
    canDecideOwn = own;
    if (project) mark(project, document.getElementById('admin-view'));
    timer = setInterval(refreshAll, 45000);
  }
  return { show, mark, refresh };
}
