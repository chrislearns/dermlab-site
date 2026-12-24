const { test, expect, checkLayout } = require('./browser');
const path = require('node:path');

const profile = { firstName: 'Alex', lastName: 'Lee', institution: 'Sample Hospital' };
const readState = page => page.evaluate(() => window.fakeFirebase);
const update = (page, values) => page.evaluate(v => Object.assign(window.fakeFirebase, v), values);

test.beforeEach(async ({ page }) => {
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
});

test('missing runtime configuration fails closed with a clear message', async ({ page }) => {
  await page.route('https://dermlab-223b5.firebaseapp.com/__/firebase/init.js', route =>
    route.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.goto('/account/');
  await expect(page.locator('#message')).toContainText('temporarily unavailable');
  await expect(page.locator('#sign-in')).toBeHidden();
  await expect(page.locator('#profile')).toBeHidden();
});

async function signIn(page, options = {}) {
  await page.goto('/account/');
  await update(page, options);
  await expect(page.locator('#profile')).toBeHidden();
  await page.getByRole('button', { name: 'Continue with Google' }).click();
}

test('account is reachable from home and links back', async ({ page, isMobile }) => {
  await page.goto('/');
  if (isMobile) await page.getByRole('button', { name: 'Navigation' }).click();
  await page.locator('nav a[href="/account/"]').click();
  await expect(page).toHaveURL('/account/');
  await expect(page.locator('#sign-in')).toBeVisible();
  await expect(page.locator('#sign-out')).toBeHidden();
  await expect(page.locator('#change-email')).toBeHidden();
  await checkLayout(page);
  await page.getByRole('link', { name: /Back to the main site/ }).click();
  await expect(page).toHaveURL('/');
});

test('sign up and sign in share Google authentication without exposing private screens', async ({ page }) => {
  await page.goto('/account/');
  await expect(page.locator('#heading')).toHaveText('Welcome back');
  await page.getByRole('link', {name: 'Create an account'}).click();
  await expect(page.locator('#heading')).toHaveText('Join DermLab');
  await expect(page.locator('#profile')).toBeHidden();
  await checkLayout(page);
  await page.locator('#returning a').click();
  await expect(page.locator('#heading')).toHaveText('Welcome back');
  await page.goto('/account/#edit');
  await expect(page.locator('#sign-in')).toBeVisible();
  await expect(page.locator('#profile')).toBeHidden();
  await expect(page.locator('#home')).toBeHidden();
  expect((await readState(page)).reads).toEqual([]);
});

async function openEditor(page) {
  await expect(page.locator('#heading')).toHaveText('More coming soon');
  await expect(page.locator('#profile')).toBeHidden();
  await checkLayout(page);
  await page.locator('#home a').click();
  await expect(page.locator('#heading')).toHaveText('Edit profile');
  await expect(page.locator('#profile')).toBeVisible();
}

test('returning users can leave the editor without saving drafts or changing email', async ({ page }) => {
  await signIn(page, { profile });
  await openEditor(page);
  await page.locator('#firstName').fill('Unsaved');
  await page.locator('#change').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.locator('#new-email').fill('draft@example.test');
  await checkLayout(page);
  await page.getByRole('button', {name: 'Cancel'}).click();
  await page.locator('#back').click();
  await openEditor(page);
  await expect(page.locator('#firstName')).toHaveValue('Alex');
  await page.locator('#change').click();
  await expect(page.locator('#new-email')).toHaveValue('');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  expect((await readState(page)).writes).toEqual([]);
  expect((await readState(page)).sent).toEqual([]);
});

test('a blocked Google popup can be retried and unverified accounts cannot read profiles', async ({ page }) => {
  await signIn(page, { popupFails: true });
  await expect(page.locator('#message')).toContainText('Sign-in could not be completed');
  await update(page, { popupFails: false, verified: false });
  await page.locator('#sign-in').click();
  await expect(page.locator('#message')).toContainText('needs a verified email');
  await expect(page.locator('#profile')).toBeHidden();
  expect((await readState(page)).reads).toEqual([]);
  await page.locator('#sign-out').click();
  await expect(page.locator('#sign-in')).toBeVisible();
});

test('signup validates, trims and saves only the expected profile fields', async ({ page }) => {
  await signIn(page);
  await expect(page.locator('#heading')).toContainText('Join DermLab');
  await expect(page.locator('#email')).toHaveValue('alex@example.test');
  await expect(page.locator('#email')).not.toBeEditable();
  await expect(page.locator('#change-email')).toBeHidden();
  await checkLayout(page);
  for (const [key, value] of Object.entries(profile)) {
    await page.locator('#' + key).fill('  ' + value + '  ');
  }
  await page.locator('#institution').fill('   ');
  await page.locator('#save-profile').click();
  await expect(page.locator('#message')).toContainText('Please enter');
  expect((await readState(page)).writes).toEqual([]);
  await page.locator('#institution').fill(profile.institution);
  await page.locator('#save-profile').click();
  await expect(page.locator('#message')).toHaveText('Profile saved.');
  expect((await readState(page)).writes).toEqual([
    { path: 'profiles/sample', data: { ...profile, updatedAt: 'server-time' } },
  ]);
  await openEditor(page);
  await expect(page.locator('#change')).toBeVisible();
  await expect(page.locator('#change-email')).toBeHidden();
  await page.locator('#sign-out').click();
  await expect(page.locator('#profile')).toBeHidden();
  await expect(page.locator('#firstName')).toHaveValue('');
  await expect(page.locator('#change-email')).toBeHidden();
});

test('saved profiles support editing and retry after a failed write', async ({ page }) => {
  await signIn(page, { profile, writeFails: true });
  await openEditor(page);
  await expect(page.locator('#firstName')).toHaveValue('Alex');
  expect((await readState(page)).reads).toEqual(['profiles/sample']);
  await checkLayout(page);
  await page.locator('#institution').fill('New Lab');
  await page.locator('#save-profile').click();
  await expect(page.locator('#message')).toContainText('Could not save');
  await expect(page.locator('#save-profile')).toBeEnabled();
  await update(page, { writeFails: false });
  await page.locator('#save-profile').click();
  await expect(page.locator('#message')).toHaveText('Profile saved.');
  expect((await readState(page)).profile.institution).toBe('New Lab');
});

test('a failed read does not offer to overwrite an existing profile', async ({ page }) => {
  await signIn(page, { profile, readFails: true });
  await expect(page.locator('#message')).toContainText('Could not load your profile');
  await expect(page.locator('#profile')).toBeHidden();
  expect((await readState(page)).writes).toEqual([]);
});

test('changing email requires verification and refreshing the identity', async ({ page }) => {
  await signIn(page, { profile });
  await openEditor(page);
  await page.locator('#change').click();
  const submit = page.getByRole('button', { name: 'Send verification link' });
  const status = page.locator('#email-message');
  await page.locator('#new-email').fill('ALEX@example.test');
  await submit.click();
  await expect(status).toContainText('already your verified email');
  await update(page, { reauthenticate: true });
  await page.locator('#new-email').fill('new@example.test');
  await submit.click();
  await expect(status).toContainText('sign in again');
  await update(page, { reauthenticate: false });
  await submit.click();
  await expect(status).toContainText('verification link');
  expect((await readState(page)).sent).toEqual(['new@example.test']);
  await expect(page.locator('#email')).toHaveValue('alex@example.test');
  await update(page, { confirmed: 'new@example.test' });
  await page.locator('#refresh-email').click();
  await expect(page.locator('#email')).toHaveValue('new@example.test');
  expect((await readState(page)).refreshed).toBe(true);
});
