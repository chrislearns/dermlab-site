const path = require('node:path');

async function firebasePage({ page }) {
  await page.addInitScript(() => {
    window.fakeFirebase = { verified: true, reads: [], writes: [], sent: [] };
  });
  await page.route('https://www.gstatic.com/firebasejs/*/firebase-app-compat.js', route =>
    route.fulfill({ contentType: 'text/javascript', body: 'window.firebase = {};' }));
  await page.route('https://dermlab-223b5.firebaseapp.com/__/firebase/init.js', route =>
    route.fulfill({
      contentType: 'text/javascript',
      body: "window.firebase.app = () => ({ options: { projectId: 'dermlab-223b5', authDomain: 'example.test', appId: 'test', apiKey: 'test' } });",
    }));
  await page.route(/^https:\/\/www\.gstatic\.com\/firebasejs\/[^/]+\/firebase-(app|auth|firestore)\.js$/, route =>
    route.fulfill({
      path: path.join(__dirname, 'firebase-double.js'),
      contentType: 'text/javascript',
      headers: { 'Access-Control-Allow-Origin': '*' },
    }));
}
module.exports = { firebasePage };
