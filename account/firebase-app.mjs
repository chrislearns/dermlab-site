import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';

// Keep the Firebase project and default app identity across the account and
// review pages. The OAuth host must never come from a link or return address.
export function dermLabApp() {
  if (window.self !== window.top) throw new Error('Open DermLab directly.');
  const config = window.firebase?.app().options;
  if (config?.projectId !== 'dermlab-223b5' || !config.apiKey || !config.appId || !config.authDomain) {
    throw new Error('Missing Firebase Hosting configuration');
  }
  return initializeApp({ ...config, authDomain: 'auth.dermlab.ai' });
}
