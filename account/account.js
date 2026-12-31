import { track, observePresence } from './activity.mjs?v=2';
import { directoryPath, inAppPath, projectId, routeKey, routePath } from './project-routes.mjs?v=1';
import { dermLabApp } from './firebase-app.mjs?v=1';
import { GoogleAuthProvider, getAuth, onAuthStateChanged, reload, signInWithPopup, signOut, verifyBeforeUpdateEmail } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import { reviewTarget, reviewPath } from './review-link.mjs?v=3';
import { messages } from './messages.mjs?v=13';
import { approvalBadges } from './approval-badges.mjs?v=4';
import { projects } from './projects.mjs?v=23';
import { profilePhoto } from './profile-photo.mjs?v=1';
import { collaboration } from './collaboration.mjs?v=3';
import { discovery } from './discovery.mjs?v=46';
import { overview } from './overview.mjs?v=21';
import { applicationReview } from './reviews.mjs?v=24';
import { memberDirectory } from './members.mjs?v=22';
import * as firestore from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';

const get = id => document.getElementById(id);
const projectRoute = () => projectId(routeKey());
import { agreementVersion, hasCurrentAgreement } from './agreement.mjs?v=12';
import { typePicker, profileIssues } from './qualification.mjs?v=19';
import { locationFields } from './location.mjs?v=1';
import { phoneField } from './phone.mjs?v=1';
const fields = ['firstName', 'lastName', 'institution'];
const profile = get('profile');
const picker = typePicker(profile);
const phone = phoneField(profile);
const residence = locationFields(profile);
const emailForm = get('change-email');
const message = get('message');
const emailMessage = get('email-message');

async function initialize() {
  const app = dermLabApp();
  const auth = getAuth(app);
  const { doc, getDocFromServer, getFirestore, serverTimestamp, setDoc, onSnapshot } = firestore;
  const database = getFirestore(app);
  const avatar = profilePhoto({
    read: user => getDocFromServer(doc(database, 'profiles', user.uid, 'media', 'avatar')),
    refresh: refreshForm,
  });
  let lastPage;
  const api = projects(database, firestore, (event,id) => { void track(auth.currentUser,event,id); });
  const badges = approvalBadges(api);
  const showCollaboration = collaboration(database, firestore, () => auth.currentUser, badges.proposals);
  const inbox = messages(database);
  const members = memberDirectory(api, () => isAdmin && adminView && savedProfile ? auth.currentUser : null,
    () => canBrowseSiteMembers, () => canModerateMembers, inbox.openDirect);
  get('site-members').onclick = () => members.open(null);
  let resumeMessages = location.pathname === '/messages/';
  get('messages').addEventListener('close', () => {
    if (location.pathname === '/messages/' && savedProfile && !get('messages').open) {
      history.replaceState(null, '', directoryPath);
      document.title = 'My projects · DermLab';
    }
  });
  const reviews = applicationReview(api, () => isAdmin && canApproveOwnApplications, members, badges);
  const showProjects = overview(api, project => {
    if (isAdmin && adminView && auth.currentUser) reviews.open(project, auth.currentUser);
  }, members.open, badges);
  const showDiscovery = discovery(api, () => signIn.click(), project => {
    const user = auth.currentUser;
    if (!user) return;
    if (isAdmin && adminView) return reviews.open(project, user);
    const assignment = doc(database, 'projects', project.id, 'reviewers', user.uid);
    reviews.open(project, user, lostAccess => onSnapshot(assignment, { includeMetadataChanges: true },
      snapshot => {
        if (!snapshot.metadata.fromCache && !snapshot.exists()) lostAccess();
      }, lostAccess));
  }, members.open, badges);
  let returnProject = '';
  const returnReview = new URLSearchParams(location.search).get('review') === '1'
    ? reviewTarget(location.search) : null;
  let stopRole;
  let isAdmin = false;
  let canApproveOwnApplications = false;
  let canBrowseSiteMembers = false;
  let canModerateMembers = false;
  let adminView = false;
  const profileRef = user => doc(database, 'profiles', user.uid);
  let savedProfile = null;
  let receipt = null;
  let previousReceipt = null;
  let updating = false;
  let attempted = false;
  let loading = true;
  let revision = 0;
  const dialog = get('email-dialog');
  const signIn = get('sign-in');
  const signOutButton = get('sign-out');
  const save = get('save-profile');

  function watchRole(user, active) {
    function roleChanged(granted, ownApproval = false, browseSite = false, moderate = false) {
      if (active !== revision || auth.currentUser?.uid !== user.uid) return;
      if (isAdmin === granted && canApproveOwnApplications === ownApproval && canBrowseSiteMembers === browseSite && canModerateMembers === moderate) return;
      isAdmin = granted;
      canApproveOwnApplications = ownApproval;
      canBrowseSiteMembers = browseSite;
      canModerateMembers = moderate;
      if (!granted) adminView = false;
      else if (new URLSearchParams(location.search).get('view') === 'admin') adminView = true;
      render();
    }
    // A cached role must never reveal the admin UI on a shared device.
    stopRole = onSnapshot(doc(database, 'projectAdmins', user.uid), { includeMetadataChanges: true },
      snapshot => {
        const granted = !snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites && snapshot.exists();
        roleChanged(granted, granted && snapshot.data().canApproveOwnApplications === true,
          granted && snapshot.data().canBrowseSiteMembers === true,
          granted && snapshot.data().canModerateMembers === true);
      },
      () => roleChanged(false));
  }

  function switchView(useAdmin) {
    if (!savedProfile || !isAdmin || adminView === useAdmin) return;
    adminView = useAdmin;
    if (projectRoute() || location.pathname === directoryPath || new URLSearchParams(location.search).has('view')) {
      const url = new URL(location.href);
      if (adminView) url.searchParams.set('view', 'admin');
      else url.searchParams.delete('view');
      history.replaceState(null, '', url);
    }
    render();
  }
  get('personal-view').onclick = () => switchView(false);
  get('admin-view').onclick = () => switchView(true);

  function render() {
    members.close();
    reviews.close();
    const user = auth.currentUser;
    const signup = !user && location.hash === '#signup';
    const id = !loading && (!user || savedProfile) && projectRoute();
    const directory = !loading && !user && routeKey() === '#projects';
    const proposing = location.hash === '#propose' && !returnReview;
    const home = !!savedProfile && !id && location.hash !== '#edit' && !proposing;
    const editing = !!savedProfile && location.hash === '#edit';
    const enrolling = !!user && !loading && !savedProfile && user.emailVerified && !!user.email && get('retry').hidden;
    const adminHome = home && adminView;
    const wasEditing = document.body.dataset.screen === 'edit';
    const screen = loading ? 'loading' : id ? 'project' : directory ? 'directory' : !user ? (signup ? 'signup' : 'signin') :
      savedProfile && proposing ? 'propose' : adminHome ? 'admin' : home ? 'home' : editing ? 'edit' : enrolling ? 'complete' : 'problem';
    const page = screen === 'project' && adminView ? 'adminProject' : screen;
    const pageKey = [user?.uid, page, id].join('/');
    if (user && !loading && pageKey !== lastPage) void track(user, page, id);
    lastPage = pageKey;
    document.body.dataset.screen = screen;
    document.body.classList.toggle('proposing', proposing);
    const titles = {
      loading: ['DermLab', ''],
      signin: proposing ? ['Propose a', 'collaboration.'] : ['Welcome', 'back.'],
      propose: ['Propose a', 'collaboration.'],
      signup: ['Join', 'DermLab.'],
      complete: updating ? ['Confirm your', 'details.'] : previousReceipt ? ['Updated', 'agreement.'] : ['Join', 'DermLab.'],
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
    get('context').textContent = proposing && !enrolling ? 'Work with DermLab' : id ? 'Research project' : directory ? 'Public directory' : adminView ? 'Project administration' : home ? 'Welcome, ' + savedProfile.firstName :
      editing ? 'Account settings' : enrolling ? (updating ? 'Welcome back' : previousReceipt ? 'Account settings' : 'Create account') : 'Dermatology Research Lab';
    document.querySelector('.shell').classList.toggle('details', editing || enrolling);
    const current = home ? '#home' : editing ? '#edit' : signup ? '#signup' : '#signin';
    get('tabs').hidden = loading || (!!user && !savedProfile);
    get('views').hidden = !savedProfile || !isAdmin || proposing;
    get('personal-view').lastChild.textContent = id ? 'Member' : 'Personal';
    get('project-return').hidden = !id;
    get('project-return').href = directoryPath + (user && adminView ? '?view=admin' : '');
    get('project-return').textContent = user ? (adminView ? '← Project overview' : '← My projects') : '← Explore projects';
    get('admin-view').setAttribute('aria-pressed', String(adminView));
    get('personal-view').setAttribute('aria-pressed', String(!adminView));
    get('my-projects').textContent = isAdmin ? 'Home' : 'My projects';
    get('profile-label').textContent = isAdmin ? 'Profile' : 'Edit profile';
    inbox.bind(savedProfile && !loading ? user : null, id);
    for (const link of get('tabs').querySelectorAll('a')) {
      const tab = link.id === 'my-projects' ? '#home' : link.hash;
      link.hidden = ['#home', '#edit'].includes(tab) !== !!savedProfile;
      if (!id && !directory && !proposing && tab === current) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    const photo = signup || enrolling ? 1 : savedProfile || directory || id ? 2 : 0;
    document.querySelectorAll('.art img').forEach((image, i) => image.classList.toggle('on', i === photo));
    document.title = (home && !adminHome ? 'My projects' : (title + ' ' + accent).trim().replace(/\.$/, '')) + ' · DermLab';
    signOutButton.hidden = !user;
    const authScreen = screen === 'signup' || screen === 'signin';
    get('auth-options').hidden = !authScreen;
    get('public-projects').hidden = !authScreen;
    signIn.hidden = loading || !!user;
    get('new-member').hidden = signup || proposing;
    get('returning').hidden = !signup;
    const adminUser = isAdmin && savedProfile && !loading ? user : null;
    badges.show(adminUser, id || '', canApproveOwnApplications, adminView, home);
    showDiscovery(screen, id || '', savedProfile ? { user, profile: savedProfile, admin: isAdmin && adminView } : null);
    showProjects(adminHome);
    get('admin-actions').hidden = !adminHome;
    get('site-members').hidden = !(adminHome && isAdmin && canBrowseSiteMembers);
    showCollaboration(screen === 'propose' ? {user, profile:savedProfile} : undefined,
      adminUser?.uid, adminHome);
    get('role-note').hidden = !editing || !adminView;
    profile.hidden = !(editing || enrolling);
    get('profile-updates').hidden = !(enrolling && updating);
    if (!updating) get('update-fields').replaceChildren();
    get('consent').hidden = get('agree').disabled = !enrolling || !!receipt;
    get('receipt').hidden = !editing && !(enrolling && receipt);
    get('change').hidden = !editing;
    get('back').hidden = !editing;
    const fromProject = returnProject.startsWith('#project/');
    save.textContent = editing ? 'Save changes' : updating ? 'Save updates and continue' : previousReceipt ? 'Accept and continue' :
      fromProject ? 'Create account and continue' : 'Create account';
    get('intro').textContent = screen === 'signin' && proposing ?
      'Sign in or create a profile with Google to send a short research idea to DermLab admins.' :
      screen === 'signin' && resumeMessages ? 'Sign in to read and reply to your DermLab messages.' :
      screen === 'signin' ? (returnReview ? 'Sign in to continue to Derm1M Review.' : 'Sign in to DermLab to pick up where you left off.') :
      signup ? 'All backgrounds are welcome. Use Google to create your profile, then apply to projects that match your experience.' :
      enrolling && updating ? 'Your DermLab profile is already saved. Please confirm a few details to continue. Your projects and reviews will stay with your account.' +
        (previousReceipt ? ' Please also accept the updated Contributor Agreement.' : '') :
      enrolling && previousReceipt ? 'Version ' + agreementVersion + ' requires you to follow the rules for every dataset you access. Check your profile and accept the updated agreement to continue.' :
      enrolling && fromProject ? 'First, create your DermLab account. Then review and submit your project application.' :
      enrolling ? 'Confirm your details and role to continue.' : '';
    if (!editing && dialog.open) dialog.close();
    if (wasEditing && !editing && !saving) avatar.clearDraft();
    if (!editing && !enrolling) clearValidation();
    if (editing && !wasEditing) {
      picker.load(savedProfile.qualification, savedProfile.institution);
      phone.load(savedProfile.phone);
      residence.load(savedProfile);
      for (const name of ['firstName', 'lastName']) get(name).value = savedProfile[name] || '';
    }
    refreshForm();
  }

  function sameProfile(values) {
    return savedProfile && values.phone === savedProfile.phone &&
      [...fields, 'country', 'state', 'city'].every(id => values[id] === savedProfile[id]) &&
      Object.entries(values.qualification).every(([k, value]) => savedProfile.qualification[k] === value);
  }
  function refreshForm() {
    const values = readProfile();
    avatar.identify(values, savedProfile);
    avatar.setBusy(saving);
    save.disabled = saving || avatar.preparing || (!!sameProfile(values) && !avatar.changed());
  }
  let saving = false;
  function readProfile() {
    const values = Object.fromEntries(fields.map(id => [id, get(id).value.trim()]));
    const qualification = picker.read();
    if (get('independent').checked) values.institution = 'Independent';
    return { ...values, ...residence.read(), phone: phone.read(), qualification };
  }

  function clearValidation() {
    attempted = false;
    for (const error of profile.querySelectorAll('.field-error')) error.remove();
    for (const field of profile.querySelectorAll('[aria-invalid]')) {
      field.removeAttribute('aria-invalid');
      field.removeAttribute('aria-describedby');
    }
    get('phone').setAttribute('aria-describedby', 'phone-help');
  }

  function validateProfile(submit) {
    const errors = profileIssues(readProfile());
    if (submit && !receipt && !get('agree').checked) errors.agree = 'Accept the Contributor Agreement to continue.';
    clearValidation();
    attempted = submit;
    for (const [id, description] of Object.entries(errors)) {
      const field = get(id);
      const note = document.createElement('small');
      note.id = id + '-error';
      note.className = 'field-error';
      note.textContent = description;
      field.setAttribute('aria-invalid', 'true');
      field.setAttribute('aria-describedby', id === 'phone' ? note.id + ' phone-help' : note.id);
      field.closest('label').append(note);
    }
    const missing = Object.keys(errors);
    if (updating) {
      const list=get('update-fields');
      const fields=missing.filter(id=>id!=='agree');
      get('profile-updates').hidden=!fields.length;
      list.replaceChildren(...fields.map(id=>{
        const field=get(id);
        const jump=document.createElement('button');
        jump.type='button';
        jump.textContent=field.closest('label').firstChild.textContent.trim();
        jump.onclick=()=>{field.scrollIntoView({block:'center'});field.focus({preventScroll:true})};
        return jump;
      }));
    }
    if (submit && missing.length) {
      const names = missing.map(id => id === 'agree' ? 'Contributor Agreement' :
        get(id).closest('label').firstChild.textContent.trim());
      message.textContent = 'Please enter or check ' + new Intl.ListFormat('en').format(names) + '.';
    }
    return missing[0];
  }

  profile.oninput = () => {
    message.textContent = '';
    refreshForm();
    if (attempted || updating) validateProfile(attempted);
  };

  function navigate(route, push = false) {
    const setup = ['#complete', '#agreement', '#update-profile'].includes(route);
    const restoreAdmin = !!auth.currentUser && history.state?.uid === auth.currentUser.uid && history.state?.admin;
    const requestedAdmin = adminView || wantsAdmin() || restoreAdmin;
    const resume = setup && projectId(returnProject)
      ? { project: returnProject, uid: auth.currentUser?.uid, admin: !!requestedAdmin } : null;
    if (isAdmin && savedProfile && projectId(route) && requestedAdmin) adminView = true;
    if(push && !['#signin','#signup'].includes(route)) resumeMessages = false;
    const path = resumeMessages ? '/messages/' + (['#signup','#signin'].includes(route)?route:'') : routePath(route, {
      signedIn: !!savedProfile,
      admin: requestedAdmin,
      reviewSearch: returnReview ? location.search : '',
    });
    if (push) history.pushState(resume, '', path);
    else history.replaceState(resume, '', path);
    render();
    get('heading').focus();
    if (resumeMessages && savedProfile && auth.currentUser && !loading) {
      resumeMessages=false;
      document.title='Messages · DermLab';
      inbox.open();
    }
  }
  function wantsAdmin() {
    return new URLSearchParams(location.search).get('view') === 'admin';
  }

  // Keep the current session during navigation. Native links still work in new tabs.
  document.addEventListener('click', (event) => {
    const link = event.target.closest('a[href]');
    if (!link || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey ||
        event.altKey || event.shiftKey || link.target || link.hasAttribute('download') || loading) return;
    const url = new URL(link.href);
    if (!inAppPath(url) || (auth.currentUser && !savedProfile)) return;
    event.preventDefault();
    message.textContent = '';
    navigate(routeKey(url), true);
  });
  function followHistory() {
    if (loading) return;
    if (auth.currentUser && !savedProfile) {
      if (!profile.hidden) {
        const route = returnProject === '#propose' ? '#propose' : updating ? '#update-profile' : previousReceipt ? '#agreement' : '#complete';
        navigate(route);
      }
      return;
    }
    if (isAdmin && location.pathname.startsWith(directoryPath) && !location.hash) adminView = wantsAdmin();
    message.textContent = '';
    navigate(routeKey());
  }
  window.addEventListener('popstate', followHistory);
  window.addEventListener('hashchange', followHistory);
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
      observePresence(null);
      void track(auth.currentUser, 'signOutRequested');
      await signOut(auth);
    } catch {
      observePresence(auth.currentUser);
      message.textContent = 'Could not sign out. Try again.';
    }
  };

  onAuthStateChanged(auth, async user => {
    inbox.bind(null);
    observePresence(user);
    if (user) void track(user, 'session');
    const active = ++revision;
    const initial = active === 1;
    stopRole?.();
    stopRole = undefined;
    isAdmin = false;
    canApproveOwnApplications = false;
    canBrowseSiteMembers = false;
    canModerateMembers = false;
    adminView = false;
    savedProfile = null;
    receipt = null;
    previousReceipt = null;
    updating = false;
    clearValidation();
    avatar.bind(null);
    saving = false;
    profile.reset();
    residence.load();
    emailForm.reset();
    emailMessage.textContent = '';
    get('retry').hidden = true;
    loading = false;
    if (!user) {
      message.textContent = '';
      returnProject = '';
      navigate(initial && (projectRoute() || ['#signup', '#projects', '#propose'].includes(routeKey())) ? routeKey() : '');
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
      receipt = hasCurrentAgreement(stored) ? stored.agreement : null;
      previousReceipt = receipt ? null : stored?.agreement;
      if (previousReceipt?.version >= agreementVersion) throw new Error('Refresh the agreement');
      updating = !!stored && (Object.keys(profileIssues(stored)).length > 0 || (!receipt && !previousReceipt));
      savedProfile = !updating && receipt ? stored : null;
      if (stored && !savedProfile) {
        picker.load(stored.qualification, stored.institution);
        phone.load(stored.phone);
        residence.load(stored);
        for (const field of ['firstName', 'lastName']) get(field).value = stored[field] || '';
      }
      if (savedProfile && returnReview) return location.replace(reviewPath(returnReview));
      avatar.bind(user, !!receipt);
      watchRole(user, active);
      get('email').value = user.email;
      loading = false;
      message.textContent = '';
      const previous = history.state?.project || history.state?.invite;
      const resume = history.state?.uid === user.uid && projectId(previous) ? previous : '';
      returnProject = projectRoute() || location.hash === '#propose' ? routeKey() : resume;
      const setup = updating ? '#update-profile' : previousReceipt ? '#agreement' : '#complete';
      navigate(savedProfile ? (location.hash === '#edit' ? '#edit' : returnProject) :
        returnProject === '#propose' ? '#propose' : setup);
      if (updating) validateProfile(false);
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
    if (saving || avatar.preparing || !user?.emailVerified || !user.email) return;
    const invalid = validateProfile(true);
    if (invalid) {
      get(invalid).focus();
      return;
    }
    const values = readProfile();
    const active = revision;
    const joining = !receipt && !previousReceipt && !updating && returnProject.startsWith('#project/');
    message.textContent = '';
    saving = true;
    refreshForm();
    try {
      const agreement = receipt || { version: agreementVersion, acceptedAt: serverTimestamp() };
      const data = { ...values, agreement, updatedAt: serverTimestamp() };
      if (previousReceipt) {
        const batch = firestore.writeBatch(database);
        const history = doc(profileRef(user), 'agreementHistory', String(previousReceipt.version));
        batch.set(history, previousReceipt);
        batch.set(profileRef(user), data);
        await batch.commit();
      } else if (!sameProfile(values)) {
        await setDoc(profileRef(user), data);
      }
      if (active !== revision || auth.currentUser?.uid !== user.uid) return;
      const stored = receipt ? { ...values, agreement } : (await getDocFromServer(profileRef(user))).data();
      if (active !== revision || auth.currentUser?.uid !== user.uid) return;
      if (!hasCurrentAgreement(stored) || Object.keys(profileIssues(stored)).length) throw new Error('Profile incomplete');
      void track(user, !receipt && !previousReceipt && !updating ? 'accountCreated' : 'profileSaved');
      savedProfile = stored;
      updating = false;
      previousReceipt = null;
      receipt = stored.agreement;
      try {
        await avatar.save();
      } catch {
        if (active !== revision) return;
        navigate('#edit');
        message.textContent = 'Profile details saved. Check the photo below and try again.';
        return;
      }
      if (active !== revision || auth.currentUser?.uid !== user.uid) return;
      if (returnReview) return location.replace(reviewPath(returnReview));
      navigate(returnProject);
      returnProject = '';
      message.textContent = joining ? 'Account created.' : 'Profile saved.';
    } catch {
      if (active !== revision) return;
      message.textContent = 'Could not save your profile. Try again.';
    } finally {
      if (active === revision) {
        saving = false;
        refreshForm();
      }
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
      void track(user, 'emailChangeRequested');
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
