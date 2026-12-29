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
  const homeButton = document.getElementById('my-projects');
  let personalHome = false,
    homeVisible = false,
    unread = 0,
    pending = '',
    homeVersion = 0;

  function navigation() {
    const proposalLabel = unread + (unread === 1 ? ' unread proposal' : ' unread proposals');
    paint(homeButton, scope && !homeVisible && unread, proposalLabel);
    if (!personalHome) return;
    const count = (Number.parseInt(pending, 10) || 0) + unread;
    const label = [unread && proposalLabel, pending && applicationLabel(pending)].filter(Boolean).join(', ');
    paint(adminButton, count ? String(count) + (pending.endsWith('+') ? '+' : '') : '', label);
  }
  function proposals(count) {
    unread = count;
    navigation();
  }
  // Count active projects in small groups. Stop at the badge cap. No
  // application lists or proposal contents are needed on the personal home.
  async function homeCounts() {
    if (!personalHome || document.hidden) return;
    const revision = ++homeVersion;
    let total = 0,
      cursor,
      capped = false;
    try {
      do {
        const { docs } = await api.list(cursor);
        if (revision !== homeVersion) return;
        const active = docs.filter((doc) => doc.data().status === 'active');
        for (let i = 0; i < active.length && !capped; i += 6) {
          const counts = await Promise.all(
            active.slice(i, i + 6).map((doc) => api.pendingCount(doc.id, canDecideOwn ? null : uid)),
          );
          if (revision !== homeVersion) return;
          for (const value of counts) {
            total += Number.parseInt(value, 10) || 0;
            capped ||= value.endsWith('+') || total >= 50;
          }
        }
        cursor = docs.length === 50 && docs.at(-1);
      } while (cursor && !capped);
      pending = total ? String(Math.min(total, 50)) + (capped ? '+' : '') : '';
    } catch {
      if (revision !== homeVersion) return;
      pending = '';
    }
    navigation();
  }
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
      const { live, canRelease, openAdmin } = await result.json();
      if (version !== alertVersion) return;
      clearAlert();
      if ((canRelease && live?.alerts?.length) || openAdmin > 0) {
        adminButton.classList.add('release-due');
        adminButton.title = 'Photo review update available in Admin';
      }
    } catch {
      if (version === alertVersion) clearAlert();
    }
  }

  function applicationLabel(value) {
    return value + (value === '1' ? ' pending application' : ' pending applications');
  }

  function paint(control, value, label = applicationLabel(value)) {
    let dot = control.querySelector('.approval-badge');
    if (!value) {
      dot?.remove();
      control.removeAttribute('aria-description');
      if (control === homeButton || (control === adminButton && !control.classList.contains('release-due')))
        control.removeAttribute('title');
      return;
    }
    if (!dot) {
      dot = document.createElement('span');
      dot.className = 'approval-badge';
      dot.setAttribute('aria-hidden', 'true');
      control.append(dot);
    }
    dot.textContent = value;
    control.setAttribute('aria-description', label);
    if (control === homeButton || (control === adminButton && personalHome)) control.title = label;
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
    homeCounts();
    if (!document.hidden) for (const id of projects.keys()) refresh(id);
    reviewAlert();
  }
  document.addEventListener('visibilitychange', refreshAll);
  window.addEventListener('focus', refreshAll);
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) refreshAll();
  });

  function show(account, project, own, adminView, home) {
    user = account;
    const next = user ? [user.uid, project, own, adminView, home].join('/') : '';
    if (scope === next) return navigation();
    scope = next;
    homeVersion++;
    pending = '';
    if (!user || uid !== user.uid) unread = 0;
    homeVisible = !!home;
    personalHome = !!user && homeVisible && !adminView;
    paint(adminButton, '');
    clearInterval(timer);
    alertVersion++;
    clearAlert();
    memberProject = !!user && !adminView && project === screening.project;
    reviewAlert();
    for (const entry of projects.values()) for (const control of entry.controls) paint(control, '');
    projects.clear();
    navigation();
    if (!scope) return;
    uid = user.uid;
    canDecideOwn = own;
    if (project) mark(project, adminButton);
    homeCounts();
    timer = setInterval(refreshAll, 45000);
  }
  return { show, mark, refresh, proposals };
}
