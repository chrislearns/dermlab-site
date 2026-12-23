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
  state.profile = data;
}
export async function verifyBeforeUpdateEmail(user, email) {
  if (state.reauthenticate) throw { code: 'auth/requires-recent-login' };
  state.sent.push(email);
}
export async function reload(user) {
  if (state.confirmed) user.email = state.confirmed;
}
