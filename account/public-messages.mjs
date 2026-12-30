import { getAuth, onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import { getFirestore } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';
import { dermLabApp } from './firebase-app.mjs?v=1';
import { observePresence } from './activity.mjs?v=2';
import { messages } from './messages.mjs?v=10';

// Public content remains usable without authentication or a network connection.
// The badge appears only after an authorized, server-confirmed signal. These
// pages never load profile documents or message text to display the count.
try {
  const app = dermLabApp();
  const auth = getAuth(app);
  let inbox;
  onAuthStateChanged(auth, user => {
    observePresence(user, true);
    if (!user?.emailVerified) {
      inbox?.bind(null);
      return;
    }
    inbox ??= messages(getFirestore(app), { publicPage: true });
    inbox.bind(user);
  });
} catch {
  // Keep the public page readable when Firebase is unavailable.
}
