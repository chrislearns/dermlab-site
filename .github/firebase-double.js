// Served only by Playwright. Each browser context starts with a fresh, signed-out user.
const state = window.fakeFirebase;
const auth = { currentUser: null };
let notify;
export function initializeApp(config) {
  if (config.projectId !== 'dermlab-223b5' || !config.authDomain || !config.apiKey || !config.appId) {
    throw new Error('Missing or incorrect Firebase app configuration');
  }
  state.authDomain = config.authDomain;
  return {};
}
export const getAuth = () => auth;
export const getFirestore = () => ({});
export const doc = (parent, ...parts) => [typeof parent === 'string' ? parent : '', ...parts].filter(Boolean).join('/');
export const serverTimestamp = () => 'server-time';
export class GoogleAuthProvider {}
export function onAuthStateChanged(_, callback) {
  notify = callback;
  if (state.initialSession) {
    auth.currentUser = { uid: 'sample', email: 'alex@example.test', emailVerified: true,
      getIdToken: async () => 'synthetic-test-only' };
  }
  return callback(auth.currentUser);
}
export async function signInWithPopup(client, provider) {
  if (client !== auth || !(provider instanceof GoogleAuthProvider) || state.popupFails) {
    throw new Error('Popup failed');
  }
  state.signedIn = true;
  auth.currentUser = {
    uid: 'sample', email: 'alex@example.test', emailVerified: state.verified,
    getIdToken: async force => { state.refreshed = force; return 'synthetic-test-only'; },
  };
  return notify(auth.currentUser);
}
export function signOut() {
  state.signedIn = false;
  auth.currentUser = null;
  return notify(null);
}
export async function getDocFromServer(path) {
  state.reads.push(path);
  if (state.readFails) throw new Error('Read failed');
  const [collection, id, group] = path.split('/');
  let data;
  if (collection === 'collaborationProposals') {
    if (!state.admin) throw Error('Admin required');
    if (state.delayProposal) await new Promise(done => {window.finishProposalRead=done;});
    data = state.records?.[path];
  } else if (path === 'profiles/sample/media/avatar') {
    if (state.photoReadFails) throw Error('Photo unavailable');
    data = state.photo && {version:state.photo.version,thumbnail:{toBase64:()=>state.photo.thumbnail}};
  } else if (collection === 'profiles') data = state.profile;
  else if (group) data = state.records?.[path];
  else {
    data = state.projects?.find(item => item.id === id);
    const granted = ['invitations', 'reviewers'].some(group => state.records?.[path + '/' + group + '/sample']) ||
      state.records?.[path + '/applications/sample']?.status === 'accepted';
    if (!state.admin && (data?.status !== 'active' || (!['anyone','unlisted'].includes(data.privacy) &&
      (!state.signedIn || (data.privacy === 'private' && !granted))))) throw { code: 'permission-denied' };
  }
  return { id, exists: () => Boolean(data), data: () => data };
}
export async function setDoc(path, data) {
  if (state.writeFails) throw new Error('Write failed');
  state.writes.push({ path, data });
  if (path.startsWith('projectAdmins/sample/readProposals/')) {
    if (!state.admin) throw Error('Admin required');
    state.records ??= {};
    state.records[path] = data;
    window.refreshInbox?.();
  } else if (path.startsWith('projects/')) {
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

const notifications = new Set();
window.refreshInbox = () => { for (const refresh of notifications) refresh(); };
const entries = name => Object.entries(state.records || {})
  .filter(([key]) => key.startsWith(name+'/') && !key.slice(name.length+1).includes('/'));
export const documentId = () => 'proposalIds';
export const orderBy = field => ({ order:field });
export const getCountFromServer = async input => {
  if (typeof input === 'string') return {data:()=>({count:entries(input).length})};
  if (!state.admin || input.count !== 50 || input.status?.[0] !== 'pending') throw Error('Unexpected count');
  const count = entries(input.name).filter(([,data]) => data.status==='pending').length;
  return {data:()=>({count:Math.min(count,input.count)})};
};
export function onSnapshot(path, options, change, fail) {
  if (path === 'messageSignals/sample') {
    const refresh = () => change({metadata:{fromCache:false,hasPendingWrites:false},
      data:()=>state.signal});
    window.refreshMessages=refresh;
    queueMicrotask(refresh);
    return () => { delete window.refreshMessages; };
  }
  if (path === 'projectAdmins/sample/proposalInbox/lastUnread' && state.oldProposalRules) {
    queueMicrotask(()=>fail({code:'permission-denied'}));
    return ()=>{};
  }
  if (typeof path !== 'string' || path === 'projectAdmins/sample/proposalInbox/lastUnread') {
    if (!state.admin || (typeof path !== 'string' && path.count!==1)) throw Error('Unauthorized listener');
    const refresh=()=>change({metadata:{fromCache:false,hasPendingWrites:false}});
    notifications.add(refresh);
    queueMicrotask(refresh);
    return ()=>notifications.delete(refresh);
  }
  if (path.startsWith('projects/')) {
    const refresh = () => change({
      metadata: { fromCache: !!state.applicationCached, hasPendingWrites: !!state.applicationWriting },
      exists: () => Boolean(state.records?.[path]),
      data: () => {
        const record = state.records?.[path];
        return record?.submittedAt === 'server-time'
          ? { ...record, submittedAt: { toDate: () => new Date('2026-12-28T15:30:00Z') } } : record;
      },
    });
    window.refreshAssignment = refresh;
    queueMicrotask(refresh);
    return () => { delete window.refreshAssignment; };
  }
  state.rolePath = path;
  if (options.includeMetadataChanges !== true) throw new Error('Expected server metadata');
  const refresh = () => {
    if (state.roleError) return fail(new Error('Role unavailable'));
    change({
      metadata: { fromCache: !!state.cached, hasPendingWrites: !!state.pending },
      exists: () => !!state.admin,
      data: () => ({ canApproveOwnApplications: state.canApproveOwnApplications, canBrowseSiteMembers:state.canBrowseSiteMembers, canModerateMembers:state.canModerateMembers }),
    });
  };
  window.refreshRole = refresh;
  queueMicrotask(refresh);
  return () => { delete window.refreshRole; };
}
export const collection = doc;
export const where = (key, op, value) => ({ [key]: op === 'in' ? value : [value] });
export function writeBatch() {
  const writes = [];
  return {
    set: (path, data) => writes.push({ path, data }),
    delete: path => writes.push({path, deleted:true}),
    async commit() {
      if (state.writeFails) throw new Error('Write failed');
      state.records ??= {};
      for (const { path, data } of writes) {
        if (data === undefined) delete state.records[path];
        else if (path === 'profiles/sample') state.profile = data;
        else state.records[path] = data;
      }
      state.writes.push(...writes);
      if(writes.some(w=>w.path.startsWith('projectAdmins/')))window.refreshInbox?.();
    },
  };
}
export const limit = count => ({ count });
export const startAfter = snapshot => ({ first: snapshot.index + 1 });
export const query = (name, ...constraints) => Object.assign({ name, first: 0 }, ...constraints);
export async function getDocsFromServer({ name, first, count, privacy, status, proposalIds }) {
  state.reads.push(name);
  if (name==='collaborationProposals'||name.endsWith('/readProposals')) {
    if (!state.admin || count!==20) throw Error('Invalid inbox request');
    const rows = entries(name).filter(([key])=> !proposalIds || proposalIds.includes(key.split('/').at(-1)));
    return { docs:rows.slice(first,first+count).map(([key,data],i)=>({id:key.split('/').at(-1),index:first+i,data:()=>data})) };
  }
  if (count !== 50) throw new Error('Unbounded read');
  let rows;
  if (name.includes('/applications')) {
    const project = name.split('/')[1];
    if (!canReview(project) || state.reviewError) throw new Error('Access denied');
    rows = Object.entries(state.records || {}).filter(([key, item]) =>
      key.startsWith(name + '/') && !key.slice(name.length + 1).includes('/') &&
      (!status || status.includes(item.status)))
      .map(([key, item]) => ({ id: key.split('/').at(-1), ...item }));
    if (state.delayReview) await new Promise(done => { window.finishReview = done; });
  } else if (name.startsWith('profiles/sample/')) {
    rows = Object.entries(state.records ?? {}).filter(([key]) => key.startsWith(name + '/'))
      .map(([key, value]) => ({ id: key.split('/').at(-1), ...value }));
  } else if (name === 'projects' && privacy && status) {
    if (state.directoryError) throw new Error('Discovery failed');
    rows = (state.projects || []).filter(item => privacy.includes(item.privacy) && status.includes(item.status));
  } else {
    if (!state.admin || state.projectError || name !== 'projects') throw new Error('Project read failed');
    rows = state.projects ?? [];
    if (state.delay) await new Promise(done => { window.finishRead = done; });
  }
  return { docs: rows.slice(first, first + count).map((data, i) => ({ id: data.id ?? 'study-' + (first + i), index: first + i, data: () => data })) };
}

function canReview(id) {
  return state.signedIn && (state.admin || state.records?.['projects/' + id + '/reviewers/sample']);
}

export async function updateDoc(path, changes) {
  const [, id, group, uid] = path.split('/');
  if (group === 'applications') {
    const record = state.records[path];
    const ownApproval = state.admin && state.canApproveOwnApplications === true && changes.status === 'accepted';
    if (!canReview(id) || state.writeFails || (uid === 'sample' && !ownApproval) || changes.decidedBy !== 'sample' ||
        record.status !== 'pending' || changes.attempt !== record.attempt ||
        !state.projects.some(p => p.id === id && p.status === 'active')) throw new Error('Invalid decision');
    state.writes.push({ path, data: changes });
    Object.assign(record, changes);
    return;
  }
  if (!state.admin || state.writeFails) throw new Error('Write failed');
  const row = state.projects.find((data, i) => path === 'projects/' + (data.id ?? 'study-' + i));
  if (!row) throw new Error('Missing project');
  state.writes.push({ path, data: changes });
  Object.assign(row, changes);
}
