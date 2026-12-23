import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import { GoogleAuthProvider, getAuth, onAuthStateChanged, reload, signInWithPopup, signOut, verifyBeforeUpdateEmail } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import { doc, getDocFromServer, getFirestore, serverTimestamp, setDoc } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';

const get = id => document.getElementById(id);
const fields = ['firstName', 'lastName', 'institution'];
const profile = get('profile');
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
  const database = getFirestore(app);
  const profileRef = user => doc(database, 'profiles', user.uid);
  let profileReady = false;

  get('sign-in').onclick = async () => {
    try {
      await signInWithPopup(auth, new GoogleAuthProvider());
    } catch {
      message.textContent = 'Sign-in could not be completed. Try again.';
    }
  };
  get('sign-out').onclick = async () => {
    try {
      await signOut(auth);
    } catch {
      message.textContent = 'Could not sign out. Try again.';
    }
  };

  onAuthStateChanged(auth, async user => {
    profileReady = false;
    profile.reset();
    emailForm.reset();
    emailMessage.textContent = '';
    profile.hidden = true;
    emailForm.hidden = true;
    get('sign-in').hidden = Boolean(user);
    get('sign-out').hidden = !user;
    get('heading').textContent = 'Sign in to DermLab';
    message.textContent = user ? 'Loading your profile…' : 'Use your Google account to sign in or create a profile.';
    if (!user) return;
    if (!user.emailVerified || !user.email) {
      message.textContent = 'Your sign-in account needs a verified email address.';
      return;
    }
    try {
      const saved = await getDocFromServer(profileRef(user));
      if (auth.currentUser?.uid !== user.uid) return;
      profileReady = saved.exists();
      get('email').value = user.email;
      for (const name of fields) get(name).value = saved.data()?.[name] ?? '';
      get('heading').textContent = profileReady ? 'Your DermLab profile' : 'Complete your DermLab signup';
      message.textContent = profileReady ? '' : 'Your verified email, first name, last name, and institution are required.';
      get('save-profile').textContent = profileReady ? 'Save profile' : 'Create profile';
      profile.hidden = false;
      emailForm.hidden = !profileReady;
    } catch {
      if (auth.currentUser?.uid === user.uid) message.textContent = 'Could not load your profile. Reload the page to try again.';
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
    const save = get('save-profile');
    save.disabled = true;
    try {
      await setDoc(profileRef(user), { ...values, updatedAt: serverTimestamp() });
      if (auth.currentUser?.uid !== user.uid) return;
      profileReady = true;
      get('heading').textContent = 'Your DermLab profile';
      save.textContent = 'Save profile';
      message.textContent = 'Profile saved.';
      emailForm.hidden = false;
    } catch {
      message.textContent = 'Could not save your profile. Try again.';
    } finally {
      save.disabled = false;
    }
  };

  emailForm.onsubmit = async event => {
    event.preventDefault();
    const user = auth.currentUser;
    if (!user || !profileReady) return;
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

initialize().catch(() => { message.textContent = 'Sign-in is temporarily unavailable. Reload the page to try again.'; });
