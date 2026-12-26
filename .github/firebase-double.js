// Served only by Playwright. Each browser context starts with a fresh, signed-out user.
const state = window.fakeFirebase;
const auth = { currentUser: null };
let notify;
export function initializeApp(config) {
  if (config.projectId !== 'dermlab-223b5' || !config.authDomain || !config.apiKey || !config.appId) {
    throw new Error('Missing or incorrect Firebase app configuration');
  }
  return {};
}
export const getAuth = () => auth;
export const getFirestore = () => ({});
export const doc = (_, collection, id) => collection + '/' + id;
export const serverTimestamp = () => 'server-time';
export class GoogleAuthProvider {}
export function onAuthStateChanged(_, callback) {
  notify = callback;
  return callback(null);
}
export async function signInWithPopup(client, provider) {
  if (client !== auth || !(provider instanceof GoogleAuthProvider) || state.popupFails) {
    throw new Error('Popup failed');
  }
  auth.currentUser = {
    uid: 'sample', email: 'alex@example.test', emailVerified: state.verified,
    getIdToken: async force => { state.refreshed = force; },
  };
  return notify(auth.currentUser);
}
export function signOut() {
  auth.currentUser = null;
  return notify(null);
}
export async function getDocFromServer(path) {
  state.reads.push(path);
  if (state.readFails) throw new Error('Read failed');
  return { exists: () => Boolean(state.profile), data: () => state.profile };
}
export async function setDoc(path, data) {
  if (state.writeFails) throw new Error('Write failed');
  state.writes.push({ path, data });
  if (path.startsWith('projects/')) {
    if (!state.admin) throw new Error('Not authorized');
    state.projects.unshift({ ...data, id: path.split('/')[1] });
  } else state.profile = data;
}
export async function verifyBeforeUpdateEmail(user, email) {
  if (state.reauthenticate) throw { code: 'auth/requires-recent-login' };
  state.sent.push(email);
}
export async function reload(user) {
  if (state.confirmed) user.email = state.confirmed;
}

export function onSnapshot(path, options, change, fail) {
  state.rolePath = path;
  if (options.includeMetadataChanges !== true) throw new Error('Expected server metadata');
  const refresh = () => {
    if (state.roleError) return fail(new Error('Role unavailable'));
    change({
      metadata: { fromCache: !!state.cached, hasPendingWrites: !!state.pending },
      exists: () => !!state.admin,
    });
  };
  window.refreshRole = refresh;
  queueMicrotask(refresh);
  return () => { delete window.refreshRole; };
}
export const collection = (_, name) => name;
export const limit = count => ({ count });
export const startAfter = snapshot => ({ first: snapshot.index + 1 });
export const query = (name, ...constraints) => Object.assign({ name, first: 0 }, ...constraints);
export async function getDocsFromServer({ name, first, count }) {
  state.reads.push(name);
  if (!state.admin || state.projectError || name !== 'projects' || count !== 50) throw new Error('Project read failed');
  const rows = state.projects ?? [];
  if (state.delay) await new Promise(done => { window.finishRead = done; });
  return { docs: rows.slice(first, first + count).map((data, i) => ({ id: data.id ?? 'study-' + (first + i), index: first + i, data: () => data })) };
}

export async function updateDoc(path, changes) {
  if (!state.admin || state.writeFails) throw new Error('Write failed');
  const row = state.projects.find((data, i) => path === 'projects/' + (data.id ?? 'study-' + i));
  if (!row) throw new Error('Missing project');
  state.writes.push({ path, data: changes });
  Object.assign(row, changes);
}
