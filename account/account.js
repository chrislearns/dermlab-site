import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import { GoogleAuthProvider, getAuth, onAuthStateChanged, reload, signInWithPopup, signOut, verifyBeforeUpdateEmail } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import { projects } from './projects.mjs?v=11';
import { discovery } from './discovery.mjs?v=11';
import { overview } from './overview.mjs?v=11';
import { applicationReview } from './reviews.mjs?v=11';
import * as firestore from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';

const get = id => document.getElementById(id);
const projectRoute = () => /^#project\/([a-z0-9][a-z0-9-]{0,79})$/.exec(location.hash)?.[1];
import { typePicker } from './qualification.mjs?v=11';
const fields = ['firstName', 'lastName', 'institution'];
const profile = get('profile');
const picker = typePicker(profile);
const emailForm = get('change-email');
const message = get('message');
const emailMessage = get('email-message');

async function initialize() {
  // The reserved Hosting script initializes the compat app. Use its public options
  // for the modular SDK without checking a browser key into source control.
  const config = window.firebase?.app().options;
  if (config?.projectId !== 'dermlab-223b5' || !config.apiKey || !config.appId || !config.authDomain) {
    throw new Error('Missing Firebase Hosting configuration');
  }
  const app = initializeApp(config);
  const auth = getAuth(app);
  const { doc, getDocFromServer, getFirestore, serverTimestamp, setDoc, onSnapshot } = firestore;
  const database = getFirestore(app);
  const api = projects(database, firestore);
  const reviews = applicationReview(api, () => isAdmin && canApproveOwnApplications);
  const showProjects = overview(api, project => {
    if (isAdmin && adminView && auth.currentUser) reviews.open(project, auth.currentUser);
  });
  const showDiscovery = discovery(api, () => signIn.click(), project => {
    const user = auth.currentUser;
    if (!user) return;
    const assignment = doc(database, 'projects', project.id, 'reviewers', user.uid);
    reviews.open(project, user, lostAccess => onSnapshot(assignment, { includeMetadataChanges: true },
      snapshot => {
        if (!snapshot.metadata.fromCache && !snapshot.exists()) lostAccess();
      }, lostAccess));
  });
  let returnProject = '';
  let stopRole;
  let isAdmin = false;
  let canApproveOwnApplications = false;
  let adminView = false;
  const profileRef = user => doc(database, 'profiles', user.uid);
  let savedProfile = null;
  let receipt = null;
  let loading = true;
  let revision = 0;
  const dialog = get('email-dialog');
  const signIn = get('sign-in');
  const signOutButton = get('sign-out');
  const save = get('save-profile');

  function watchRole(user, active) {
    function roleChanged(granted, ownApproval = false) {
      if (active !== revision || auth.currentUser?.uid !== user.uid) return;
      if (isAdmin === granted && canApproveOwnApplications === ownApproval) return;
      isAdmin = granted;
      canApproveOwnApplications = ownApproval;
      if (!granted) adminView = false;
      render();
    }
    // A cached role must never reveal the admin UI on a shared device.
    stopRole = onSnapshot(doc(database, 'projectAdmins', user.uid), { includeMetadataChanges: true },
      snapshot => {
        const granted = !snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites && snapshot.exists();
        roleChanged(granted, granted && snapshot.data().canApproveOwnApplications === true);
      },
      () => roleChanged(false));
  }

  function switchView(useAdmin) {
    if (!savedProfile || !isAdmin || adminView === useAdmin) return;
    adminView = useAdmin;
    render();
  }
  get('personal-view').onclick = () => switchView(false);
  get('admin-view').onclick = () => switchView(true);

  function render() {
    reviews.close();
    const user = auth.currentUser;
    const signup = !user && location.hash === '#signup';
    const id = !loading && (!user || savedProfile) && projectRoute();
    const directory = !loading && !user && location.hash === '#projects';
    const home = !!savedProfile && !id && location.hash !== '#edit';
    const editing = !!savedProfile && location.hash === '#edit';
    const enrolling = !!user && !loading && !savedProfile && user.emailVerified && !!user.email && get('retry').hidden;
    const adminHome = home && adminView;
    const wasEditing = document.body.dataset.screen === 'edit';
    const screen = loading ? 'loading' : id ? 'project' : directory ? 'directory' : !user ? (signup ? 'signup' : 'signin') :
      adminHome ? 'admin' : home ? 'home' : editing ? 'edit' : enrolling ? 'complete' : 'problem';
    document.body.dataset.screen = screen;
    const titles = {
      loading: ['DermLab', ''],
      signin: ['Welcome', 'back.'],
      signup: ['Join', 'DermLab.'],
      complete: ['Join', 'DermLab.'],
      home: ['My', 'projects.'],
      directory: ['Explore', 'projects.'],
      project: ['Project', ''],
      admin: ['Project', 'overview.'],
      edit: [adminView ? 'Admin' : 'Edit', 'profile.'],
      problem: ['Your', 'account.'],
    };
    const [title, accent] = titles[screen];
    get('title').textContent = title;
    get('accent').textContent = accent.replace(/\.$/, '');
    get('context').textContent = id ? 'Research project' : directory ? 'Public directory' : adminView ? 'Project administration' : home ? 'Welcome, ' + savedProfile.firstName :
      editing ? 'Account settings' : enrolling ? 'Create account' : 'Dermatology Research Lab';
    document.querySelector('.shell').classList.toggle('details', editing || enrolling);
    const current = home ? '#home' : editing ? '#edit' : signup ? '#signup' : '#signin';
    get('tabs').hidden = loading || (!!user && !savedProfile);
    get('views').hidden = !savedProfile || !isAdmin || !!id;
    get('project-return').hidden = !id;
    get('project-return').href = user ? '#home' : '#projects';
    get('project-return').textContent = user ? (adminView ? '← Project overview' : '← My projects') : '← Explore projects';
    get('admin-view').setAttribute('aria-pressed', String(adminView));
    get('personal-view').setAttribute('aria-pressed', String(!adminView));
    get('tabs').querySelector('[href="#home"]').textContent = isAdmin ? 'Home' : 'Account';
    get('tabs').querySelector('[href="#edit"]').textContent = isAdmin ? 'Profile' : 'Edit profile';
    for (const link of get('tabs').children) {
      link.hidden = ['#home', '#edit'].includes(link.hash) !== !!savedProfile;
      if (!id && !directory && link.hash === current) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    const photo = signup || enrolling ? 1 : savedProfile || directory || id ? 2 : 0;
    document.querySelectorAll('.art img').forEach((image, i) => image.classList.toggle('on', i === photo));
    document.title = (home && !adminHome ? 'Account' : (title + ' ' + accent).trim().replace(/\.$/, '')) + ' · DermLab';
    signOutButton.hidden = !user;
    const authScreen = screen === 'signup' || screen === 'signin';
    get('auth-options').hidden = !authScreen;
    get('public-projects').hidden = !authScreen;
    signIn.hidden = loading || !!user;
    get('new-member').hidden = signup;
    get('returning').hidden = !signup;
    showDiscovery(screen, id || '', savedProfile ? { user, profile: savedProfile } : null);
    showProjects(adminHome);
    get('role-note').hidden = !editing || !adminView;
    profile.hidden = !(editing || enrolling);
    get('consent').hidden = get('agree').disabled = !enrolling || !!receipt;
    get('receipt').hidden = !editing && !(enrolling && receipt);
    get('change').hidden = !editing;
    get('back').hidden = !editing;
    save.textContent = editing ? 'Save changes' : 'Create account';
    get('intro').textContent = screen === 'signin' ? 'Sign in to DermLab to pick up where you left off.' :
      signup ? 'Use Google to create your DermLab account.' :
      enrolling ? 'Confirm your details and role to continue.' : '';
    if (!editing && dialog.open) dialog.close();
    if (editing && !wasEditing) {
      picker.load(savedProfile.qualification);
      for (const name of fields) get(name).value = savedProfile[name] || '';
    }
    refreshForm();
  }

  function refreshForm() {
    get('initials').textContent = fields.slice(0, 2).map(id => Array.from(get(id).value.trim())[0] || '').join('').toUpperCase()
      || (auth.currentUser?.email || '').charAt(0).toUpperCase();
    const q = picker.read();
    save.disabled = saving || (!!savedProfile && Object.keys(q).every(k => q[k] === savedProfile.qualification[k]) && fields.every(id => get(id).value.trim() === savedProfile[id]));
  }
  let saving = false;
  profile.oninput = () => { message.textContent = ''; refreshForm(); };

  function navigate(hash) {
    history.replaceState(null, '', location.pathname + location.search + hash);
    render();
    get('heading').focus();
  }

  window.addEventListener('hashchange', () => {
    if (loading || (auth.currentUser && !savedProfile)) return;
    message.textContent = '';
    render();
    get('heading').focus();
  });
  get('retry').onclick = () => location.reload();
  signIn.onclick = async () => {
    signIn.disabled = true;
    message.textContent = 'Opening Google…';
    try {
      await signInWithPopup(auth, new GoogleAuthProvider());
    } catch {
      message.textContent = 'Sign-in could not be completed. Try again.';
    } finally {
      signIn.disabled = false;
    }
  };
  signOutButton.onclick = async () => {
    try {
      await signOut(auth);
    } catch {
      message.textContent = 'Could not sign out. Try again.';
    }
  };

  onAuthStateChanged(auth, async user => {
    const active = ++revision;
    const initial = active === 1;
    stopRole?.();
    stopRole = undefined;
    isAdmin = false;
    canApproveOwnApplications = false;
    adminView = false;
    savedProfile = null;
    receipt = null;
    profile.reset();
    emailForm.reset();
    emailMessage.textContent = '';
    get('retry').hidden = true;
    loading = false;
    if (!user) {
      message.textContent = '';
      returnProject = '';
      navigate(initial && (projectRoute() || ['#signup', '#projects'].includes(location.hash)) ? location.hash : '');
      return;
    }
    if (!user.emailVerified || !user.email) {
      message.textContent = 'Your sign-in account needs a verified email address.';
      render();
      return;
    }
    loading = true;
    message.textContent = 'Loading your profile…';
    render();
    try {
      const saved = await getDocFromServer(profileRef(user));
      if (active !== revision || auth.currentUser?.uid !== user.uid) return;
      const stored = saved.data();
      receipt = stored?.agreement?.version === 1 ? stored.agreement : null;
      savedProfile = stored?.qualification?.type && receipt ? stored : null;
      if (stored && !savedProfile) {
        picker.load(stored.qualification);
        for (const field of fields) get(field).value = stored[field] || '';
      }
      watchRole(user, active);
      get('email').value = user.email;
      loading = false;
      message.textContent = '';
      returnProject = projectRoute() ? location.hash : '';
      navigate(savedProfile ? (location.hash === '#edit' ? '#edit' : returnProject) : '#complete');
      if (savedProfile) returnProject = '';
    } catch {
      if (active !== revision) return;
      loading = false;
      get('retry').hidden = false;
      message.textContent = 'Could not load your profile. Reload the page to try again.';
      render();
    }
  });

  profile.onsubmit = async event => {
    event.preventDefault();
    const user = auth.currentUser;
    if (!user?.emailVerified || !user.email) return;
    const values = Object.fromEntries(fields.map(id => [id, get(id).value.trim()]));
    if (Object.values(values).some(value => !value)) {
      message.textContent = 'Please enter your first name, last name, and institution.';
      return;
    }
    values.qualification = picker.read();
    if (!profile.reportValidity()) return;
    const active = revision;
    message.textContent = '';
    saving = true;
    refreshForm();
    try {
      const agreement = receipt || { version: 1, acceptedAt: serverTimestamp() };
      await setDoc(profileRef(user), { ...values, agreement, updatedAt: serverTimestamp() });
      const stored = receipt ? { ...values, agreement } : (await getDocFromServer(profileRef(user))).data();
      if (active !== revision || auth.currentUser?.uid !== user.uid) return;
      savedProfile = stored;
      receipt = stored.agreement;
      navigate(returnProject);
      returnProject = '';
      message.textContent = 'Profile saved.';
    } catch {
      if (active !== revision) return;
      message.textContent = 'Could not save your profile. Try again.';
    } finally {
      saving = false;
      refreshForm();
    }
  };

  get('change').onclick = () => {
    dialog.showModal();
    get('new-email').focus();
  };
  get('close').onclick = () => dialog.close();
  dialog.onclose = () => {
    emailMessage.textContent = '';
    emailForm.reset();
  };

  emailForm.onsubmit = async event => {
    event.preventDefault();
    const user = auth.currentUser;
    if (!user || !savedProfile) return;
    const address = get('new-email').value.trim();
    if (address.toLowerCase() === user.email?.toLowerCase()) {
      emailMessage.textContent = 'This is already your verified email.';
      return;
    }
    const submit = emailForm.querySelector('button[type=submit]');
    submit.disabled = true;
    try {
      await verifyBeforeUpdateEmail(user, address);
      if (auth.currentUser?.uid !== user.uid) return;
      emailForm.reset();
      emailMessage.textContent = 'Open the verification link in your new inbox, then select Refresh verified email.';
    } catch (error) {
      emailMessage.textContent = error.code === 'auth/requires-recent-login'
        ? 'Sign out and sign in again before requesting an email change.'
        : 'Could not send the verification link. Check the address and try again.';
    } finally {
      submit.disabled = false;
    }
  };

  get('refresh-email').onclick = async () => {
    const user = auth.currentUser;
    if (!user) return;
    try {
      await reload(user);
      await user.getIdToken(true);
      if (auth.currentUser?.uid !== user.uid) return;
      get('email').value = user.emailVerified ? user.email : '';
      emailMessage.textContent = 'Verified email refreshed.';
    } catch {
      emailMessage.textContent = 'Sign out and sign in again to refresh your verified email.';
    }
  };
}

initialize().catch(() => {
  message.textContent = 'Sign-in is temporarily unavailable. Reload the page to try again.';
  get('retry').hidden = false;
  get('retry').onclick = () => location.reload();
});
