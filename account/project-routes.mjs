// Only register project paths explicitly approved for public link previews.
// Record IDs are never treated as arbitrary paths, and routes never grant access.
export const projectPages = [
  {
    id: 'derm1m-review',
    slug: 'derm1m-review',
    alias: 'derm1m-review',
    title: 'Derm1M Review',
    description:
      'Help improve the Derm1M dataset by deciding which photos belong in a dermatology collection. Sign up and apply to join the project.',
    image: 'derm1m-review-v1.jpg',
  },
];

const key = /^#project\/([a-z0-9][a-z0-9-]{0,79})(?:\/invite\/([A-Za-z0-9_-]{32}))?$/;
const valid = /^[a-z0-9][a-z0-9-]{0,79}$/;
export const projectId = (route) => key.exec(route)?.[1];
export const inviteToken = (route) => key.exec(route)?.[2];
export const directoryPath = '/projects/';
const base = (page) => directoryPath + page.slug + '/';

export function projectPath(id, { admin = false, invite } = {}) {
  if (!valid.test(id)) return directoryPath;
  const page = projectPages.find((item) => item.id === id);
  const query = new URLSearchParams();
  // Newly created projects can be opened immediately on a static host.
  if (!page) query.set('project', id);
  if (admin) query.set('view', 'admin');
  const hash = invite && /^[A-Za-z0-9_-]{32}$/.test(invite) ? '#invite/' + invite : '';
  return (page ? base(page) : directoryPath) + (query.size ? '?' + query : '') + hash;
}

// Keep legacy bookmarks and invitation fragments functional. Never pass a
// referral code in a query, HTTP request path or public share preview.
export function routeKey(url = location) {
  const { pathname, search, hash } = url;
  const page = projectPages.find((item) => base(item) === pathname);
  if (!page && pathname !== directoryPath) return hash;
  if (
    hash &&
    !hash.startsWith('#invite/') &&
    (key.test(hash) || ['#edit', '#home', '#projects', '#signup', '#signin', '#propose'].includes(hash))
  )
    return hash;
  const query = new URLSearchParams(search);
  const id = page?.id || (query.getAll('project').length === 1 && query.get('project'));
  if (!id || !valid.test(id)) return '#projects';
  const code = /^#invite\/([A-Za-z0-9_-]{32})$/.exec(hash)?.[1];
  return '#project/' + id + (code ? '/invite/' + code : '');
}

export function routePath(route, { signedIn, admin, reviewSearch = '' }) {
  const id = projectId(route);
  if (id) return projectPath(id, { admin, invite: inviteToken(route) });
  if (route === '#projects' || (signedIn && (!route || route === '#home')))
    return directoryPath + (admin ? '?view=admin' : '');
  return '/account/' + reviewSearch + (route || '');
}

export function inAppPath(url) {
  return (
    url.origin === location.origin &&
    (url.pathname === directoryPath ||
      projectPages.some((p) => url.pathname === base(p)) ||
      (url.pathname === '/account/' &&
        !url.search &&
        ['#edit', '#signin', '#signup', '#propose', '#home'].includes(url.hash)))
  );
}
