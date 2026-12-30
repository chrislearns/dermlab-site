import { track, observePresence } from '../activity.mjs?v=2';
import { dermLabApp } from '../firebase-app.mjs?v=1';
import { getAuth, onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import { profileIssues } from '../qualification.mjs?v=19';
import { hasCurrentAgreement } from '../agreement.mjs?v=12';
import {
  doc,
  getDocFromServer,
  getFirestore,
  onSnapshot,
} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';
import { messages } from '../messages.mjs?v=11';
import { review } from './review.mjs?v=19';
import { management } from './admin.mjs?v=15';
import { reviewPath, reviewTarget, signInPath } from '../review-link.mjs?v=3';

const target = reviewTarget(location.search, true);
const { project, task, mode } = target || {};
const admin = mode === 'admin' || mode === 'adjudicate';
const endpoint = 'https://dermlab-review-11533392174.us-central1.run.app/review';
const get = (id) => document.getElementById(id);
const status = get('status');
let dispose, unsubscribe, inbox;
let started = false;
let revoked = false;
const controller = new AbortController();

function lock(message, signIn = false) {
  revoked = true;
  observePresence(null);
  inbox?.bind(null);
  controller.abort();
  unsubscribe?.();
  dispose?.();
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  get('review').replaceChildren();
  get('review').hidden = true;
  get('taskChoice')?.remove();
  status.textContent = message;
  get('gate').hidden = false;
  get('gateTitle').textContent = signIn ? 'Sign in to review' : 'Review unavailable';
  get('gateNote').textContent = signIn
    ? 'Use your approved DermLab account to review photos.'
    : message;
  get('continue').textContent = signIn ? 'Sign in to DermLab' : 'Return to project';
  get('continue').href = signIn ? signInPath(target) : '/projects/derm1m-review/';
}

function start() {
  if (!target) return lock('This review link is invalid. Open the task from your project.');
  const browse = mode === 'admin' && location.hash === '#photos';
  history.replaceState(null, '', reviewPath(target) + (browse ? '#photos' : ''));
  if (admin) {
    for (const link of document.querySelectorAll('a[href="/projects/derm1m-review/"]'))
      link.href = '/projects/derm1m-review/?view=admin';
  }
  const app = dermLabApp();
  const auth = getAuth(app);
  const db = getFirestore(app);
  onAuthStateChanged(auth, async (user) => {
    if (started || revoked || !user?.emailVerified) {
      lock('Sign in to your verified account to continue.', true);
      return;
    }
    started = true;
    observePresence(user);
    void track(user, 'session');
    void track(user, admin ? 'adminReviewPage' : mode === 'tutorial' ? 'tutorialPage' : 'reviewPage', project);
    const permission = admin
      ? doc(db, 'projectAdmins', user.uid)
      : doc(db, 'projects', project, 'applications', user.uid);
    const deny = () => lock('This task requires project approval. Open the project to check your access.');
    try {
      const profile = await getDocFromServer(doc(db, 'profiles', user.uid));
      if (revoked) return;
      if (!hasCurrentAgreement(profile.data()) || Object.keys(profileIssues(profile.data())).length) {
        location.replace(signInPath(target));
        return;
      }
    } catch {
      deny();
      return;
    }
    inbox = messages(db);
    inbox.bind(user, project);
    const call = async (action, fields = {}, signal) => {
      const token = await user.getIdToken();
      if (revoked || auth.currentUser?.uid !== user.uid) throw Error('Sign in again.');
      const response = await fetch(endpoint, {
        method: 'POST',
        credentials: 'omit',
        cache: 'no-store',
        priority: ['vote','voteRow','editRow'].includes(action) ? 'high' : action === 'tierRemaining' ? 'low' : 'auto',
        redirect: 'error',
        signal: AbortSignal.any([
          controller.signal,
          ...(signal ? [signal] : []),
          AbortSignal.timeout(action === 'release' ? 125000 : ['processMap','tutorial'].includes(action) ? 90000 : 25000),
        ]),
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...fields, action, project, task, admin }),
      });
      signal?.throwIfAborted();
      if (response.status === 404) {
        lock('This review task is unavailable. Check the link or open the project.');
        throw Error('Task unavailable.');
      }
      if ([401, 403].includes(response.status)) {
        deny();
        throw Error('Access denied.');
      }
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw Object.assign(Error(data.error || 'Connection interrupted. Try again.'), {
          status: response.status,
        });
      }
      if (action === 'tierRemaining' && response.status === 204)
        throw Object.assign(Error('Assignment changed'), { status: 409 });
      if (action === 'prefetch' && response.status === 204) return { previews: [] };
      if (action === 'tutorial') {
        if (response.headers.get('content-type') !== 'video/mp4') throw Error('Video unavailable.');
        const header = response.headers.get('X-Tutorial-Playback');
        return { blob: await response.blob(), playback: header ? JSON.parse(header) : null };
      }
      if (action === 'image' || action === 'browseImage') return response.blob();
      if (action === 'preview') return response.arrayBuffer();
      const result = await response.json();
      if (result.tasks?.length > 1 && !get('taskChoice')) {
        const select = document.createElement('select');
        select.id = 'taskChoice';
        select.setAttribute('aria-label', 'Project task');
        for (const option of result.tasks) select.add(new Option(option.name, option.id));
        select.value = task;
        select.onchange = () => {
          const url = new URL(location.href);
          url.searchParams.set('task', select.value);
          location.assign(url);
        };
        document.querySelector('footer').prepend(select);
      }
      return result;
    };
    unsubscribe = onSnapshot(
      permission,
      { includeMetadataChanges: true },
      (snap) => {
        if (snap.metadata.fromCache || snap.metadata.hasPendingWrites) return;
        if (!snap.exists() || (!admin && (snap.data().status !== 'accepted' || snap.data().revokedAt)))
          deny();
      },
      deny,
    );
    if (mode === 'admin')
      dispose = management(call, new URL(reviewPath({ project, task }), location.origin).href);
    else dispose = review(call, mode === 'adjudicate', mode === 'tutorial');
  });
}
window.addEventListener('pagehide', () => lock('Review closed.'));
window.addEventListener('pageshow', (event) => {
  if (event.persisted) location.reload();
});
try {
  start();
} catch {
  lock('Unable to check your account. Refresh to try again.');
}
