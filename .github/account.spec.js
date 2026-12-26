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

const draft = { name: 'Sample study', status: 'draft', privacy: 'private', applicationMethod: 'closed',
  description: 'Review paired images and text.' };

test('only confirmed admins can switch views, including when navigating by URL', async ({ page }) => {
  await signIn(page, { profile });
  await expect(page.locator('#heading')).toHaveText('More coming soon');
  expect((await readState(page)).rolePath).toBe('projectAdmins/sample');
  await page.evaluate(() => { window.location.hash = 'admin'; });
  await expect(page.locator('#views')).toBeHidden();
  await expect(page.locator('#project-panel')).toBeHidden();
  await page.evaluate(() => { window.location.hash = 'edit'; });
  await expect(page.locator('#profile')).toBeVisible();
  for (const state of [{ admin: true, cached: true }, { cached: false, pending: true },
    { pending: false, roleError: true }]) {
    await update(page, state);
    await page.evaluate(() => window.refreshRole());
    await expect(page.locator('#views')).toBeHidden();
    await expect(page.locator('#role-note')).toBeHidden();
  }
  expect((await readState(page)).reads).toEqual(['profiles/sample']);
});

test('admins switch home and profile in place with a shared draft and one profile write', async ({ page }) => {
  await signIn(page, { profile, admin: true, projects: [draft] });
  await expect(page.locator('#personal-view')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#project-panel')).toBeHidden();
  await page.locator('#admin-view').click();
  await expect(page.locator('#heading')).toHaveText('Project overview');
  await page.locator('#project-list summary').click();
  await expect(page.getByText('Private · Applications closed')).toBeVisible();
  await checkLayout(page);
  await page.getByRole('link', { name: 'Profile', exact: true }).click();
  await expect(page.locator('#heading')).toHaveText('Admin profile');
  await expect(page.locator('#role-note')).toContainText('Project administrator');
  await expect(page.locator('#project-list')).toBeEmpty();
  await checkLayout(page);
  await page.locator('#institution').fill('New institution');
  await page.locator('#personal-view').click();
  await expect(page.locator('#heading')).toHaveText('Edit profile');
  await expect(page.locator('#role-note')).toBeHidden();
  await expect(page.locator('#institution')).toHaveValue('New institution');
  await page.locator('#admin-view').click();
  await page.locator('#save-profile').click();
  await expect(page.locator('#heading')).toHaveText('Project overview');
  await expect(page.locator('#project-list summary')).toBeVisible();
  await page.locator('#personal-view').click();
  await openEditor(page);
  await expect(page.locator('#institution')).toHaveValue('New institution');
  expect((await readState(page)).writes).toEqual([{ path: 'profiles/sample',
    data: { ...profile, institution: 'New institution', updatedAt: 'server-time' } }]);
});

test('losing the admin role or signing out clears project data and ignores stale reads', async ({ page }) => {
  await signIn(page, { profile, admin: true, projects: [draft], delay: true });
  await page.locator('#admin-view').click();
  await page.waitForFunction(() => !!window.finishRead);
  await update(page, { admin: false });
  await page.evaluate(() => { window.refreshRole(); window.finishRead(); });
  await expect(page.locator('#views')).toBeHidden();
  await expect(page.locator('#heading')).toHaveText('More coming soon');
  await expect(page.locator('#project-list')).toBeEmpty();
  await update(page, { admin: true, delay: false });
  await page.evaluate(() => window.refreshRole());
  await page.locator('#admin-view').click();
  await expect(page.locator('#project-list summary')).toBeVisible();
  await page.locator('#sign-out').click();
  await expect(page.locator('#sign-in')).toBeVisible();
  await expect(page.locator('#views')).toBeHidden();
  await expect(page.locator('#project-list')).toBeEmpty();
  expect(await page.evaluate(() => typeof window.refreshRole)).toBe('undefined');
});

test('admin project list handles retry, pagination, plain text and empty results', async ({ page }) => {
  const projects = Array.from({ length: 51 }, (_, index) => ({ ...draft, name: '<b>Study</b> ' + index }));
  await signIn(page, { profile, admin: true, projectError: true, projects });
  await page.locator('#admin-view').click();
  await expect(page.locator('#project-status')).toContainText('Could not load');
  await update(page, { projectError: false });
  await page.locator('#project-more').click();
  const rows = page.locator('#project-list summary');
  await expect(rows).toHaveCount(50);
  await expect(rows.first()).toContainText('<b>Study</b> 0');
  await expect(page.locator('#project-list b')).toHaveCount(0);
  await page.locator('#project-more').click();
  await expect(rows).toHaveCount(51);
  await expect(rows.last()).toContainText('<b>Study</b> 50');
  await expect(page.locator('#project-more')).toBeHidden();
  await page.locator('#personal-view').click();
  await update(page, { projects: [] });
  await page.locator('#admin-view').click();
  await expect(page.locator('#project-status')).toHaveText('No projects yet.');
});

test('admins create private drafts with a required start date and optional end date', async ({ page }) => {
  await signIn(page, { profile, admin: true, projects: [] });
  await page.locator('#admin-view').click();
  await page.locator('#project-new').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.locator('#project-name').fill('  Sample project  ');
  await page.locator('#project-description').fill('  Review photos.  ');
  await page.locator('#project-save').click();
  expect((await readState(page)).writes).toEqual([]);
  await page.locator('#project-start').fill('2026-12-26');
  await page.locator('#project-end').fill('2026-12-25');
  await page.locator('#project-save').click();
  await expect(page.locator('#project-error')).toContainText('on or before');
  expect((await readState(page)).writes).toEqual([]);
  await checkLayout(page);
  await page.locator('#project-end').fill('');
  await page.locator('#project-save').click();
  await expect(page.locator('#project-list summary')).toContainText('Sample project');
  await expect(page.locator('.schedule')).toHaveText('Dec 26, 2026 · No end date');
  const { writes } = await readState(page);
  expect(writes).toHaveLength(1);
  expect(writes[0].path).toMatch(/^projects\/[0-9a-f-]{36}$/);
  expect(writes[0].data).toMatchObject({
    name: 'Sample project', description: 'Review photos.', type: 'general',
    privacy: 'private', status: 'draft', applicationMethod: 'closed', endDate: null,
  });
  expect(await page.evaluate(() => window.fakeFirebase.writes[0].data.startDate.toISOString()))
    .toBe('2026-12-26T00:00:00.000Z');
});

test('edit shared details without changing project settings and clear the form on role loss', async ({ page }) => {
  await signIn(page, { profile, admin: true, projects: [{ ...draft, id: 'example-study' }] });
  await page.locator('#admin-view').click();
  await page.locator('#project-list summary').click();
  await expect(page.locator('.schedule')).toHaveText('Unscheduled');
  const edit = page.getByRole('button', { name: 'Edit project' });
  await edit.click();
  await page.locator('#project-name').fill('Discard');
  await page.locator('#project-cancel').click();
  await edit.click();
  await expect(page.locator('#project-name')).toHaveValue(draft.name);
  await page.locator('#project-name').fill('Image screening');
  await page.locator('#project-start').fill('2028-02-29');
  await page.locator('#project-end').fill('2028-03-31');
  await update(page, { writeFails: true });
  await page.locator('#project-save').click();
  await expect(page.locator('#project-error')).toContainText('Could not save');
  await update(page, { writeFails: false });
  await page.locator('#project-save').click();
  await expect(page.locator('.schedule')).toHaveText('Feb 29, 2028 – Mar 31, 2028');
  const { writes } = await readState(page);
  expect(writes).toHaveLength(1);
  expect(writes[0].path).toBe('projects/example-study');
  expect(Object.keys(writes[0].data).sort()).toEqual(['description', 'endDate', 'name', 'startDate', 'updatedAt']);
  await edit.click();
  await expect(page.locator('#project-end')).toHaveValue('2028-03-31');
  await page.locator('#project-end').fill('');
  await page.locator('#project-save').click();
  await expect(page.locator('.schedule')).toHaveText('Feb 29, 2028 · No end date');
  await edit.click();
  await update(page, { admin: false });
  await page.evaluate(() => window.refreshRole());
  await expect(page.locator('#project-dialog')).toBeHidden();
  await expect(page.locator('#project-name')).toHaveValue('');
  await expect(page.locator('#project-new')).toBeHidden();
  expect((await readState(page)).writes).toHaveLength(2);
});
