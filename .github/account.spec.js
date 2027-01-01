const { firebasePage } = require('./firebase-page');
const { test, expect, checkLayout } = require('./browser');

const profile = { country: 'US', state: 'MD', phone: '+12025550123', firstName: 'Alex', lastName: 'Lee', institution: 'Sample Hospital', agreement:{version:2,acceptedAt:'server-time'}, qualification: {type:'attending',email:'alex@clinic.edu',specialty:'Dermatology'} };
const readState = page => page.evaluate(() => window.fakeFirebase);
const update = (page, values) => page.evaluate(v => Object.assign(window.fakeFirebase, v), values);

test.beforeEach(firebasePage);

test('missing runtime configuration fails closed with a clear message', async ({ page }) => {
  await page.route('https://dermlab-223b5.firebaseapp.com/__/firebase/init.js', route =>
    route.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.goto('/account/');
  await expect(page.locator('#message')).toContainText('temporarily unavailable');
  await expect(page.locator('#sign-in')).toBeHidden();
  await expect(page.locator('#profile')).toBeHidden();
});

test('account and review entry use only the DermLab OAuth host and reject framing', async ({ page }) => {
  for (const path of ['/account/', '/projects/', '/projects/derm1m-review/', '/projects/derm1m-review/review/?task=relevance']) {
    await page.goto(path);
    await expect.poll(async () => (await readState(page)).authDomain).toBe('auth.dermlab.ai');
    const policy = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("frame-src https://auth.dermlab.ai/__/auth/;");
    expect(policy).not.toMatch(/unsafe-(inline|eval)/);
  }
  await page.goto('/account/');
  await page.route('**/frame-test', route => route.fulfill({
    contentType: 'text/html', body: '<iframe src="/account/"></iframe>',
  }));
  await page.goto('/frame-test');
  const frame = page.frameLocator('iframe');
  await expect(frame.locator('#message')).toContainText('temporarily unavailable');
  await expect(frame.locator('#sign-in')).toBeHidden();
  await expect(frame.locator('#profile')).toBeHidden();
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
  await expect(page.locator('#heading')).toHaveText('My projects');
  await expect(page.locator('#profile')).toBeHidden();
  await checkLayout(page);
  await page.locator('#tabs a[href="/account/#edit"]').click();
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
  await page.locator('#userType').selectOption('attending');
  await page.selectOption('#specialty','Dermatology');
  await page.locator('#institutionalEmail').fill(profile.qualification.email);
  for (const [key, value] of Object.entries(profile)) {
    if (key === 'qualification' || key === 'agreement') continue;
    if (key === 'country' || key === 'state') {
      await page.selectOption('#'+key, value);
      continue;
    }
    await page.locator('#' + key).fill('  ' + value + '  ');
  }
  await expect(page.locator('#agree')).not.toBeChecked();
  await page.locator('#save-profile').click();
  expect((await readState(page)).writes).toEqual([]);
  await expect(page.locator('#consent a')).toHaveAttribute('href','/account/agreement-v2.html');
  await page.locator('#agree').check();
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
  expect((await readState(page)).reads.filter(path => path.split('/').length === 2)).toEqual(['profiles/sample']);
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
  await expect(page.locator('#heading')).toHaveText('My projects');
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
  expect((await readState(page)).reads.filter(path => path.split('/').length === 2)).toEqual(['profiles/sample']);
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
  await expect(page.locator('#heading')).toHaveText('My projects');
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
  await page.locator('#project-synopsis').fill('  Improve dataset quality.  ');
  await page.locator('#project-description').fill('  Review photos.  ');
  await page.locator('#project-approval summary').click();
  await expect(page.locator('#project-email-title')).toHaveText('Sample project');
  await page.locator('#project-welcome').fill('Thank you for joining.');
  await page.locator('#project-instructions').fill('Watch the introduction.');
  await page.locator('#project-approval summary').click();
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
    name: 'Sample project', synopsis: 'Improve dataset quality.', description: 'Review photos.', type: 'general',
    approvalEmail: {templateId:1, welcome:'Thank you for joining.', instructions:'Watch the introduction.'},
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

const webStudy = { id: 'web', name: 'Open research', status: 'active', privacy: 'anyone',
  applicationMethod: 'apply', eligibleUserTypes:['attending'], type: 'annotation', questions: ['What interests you?'],
  description: 'Study clinical photography.', startDate: '2026-12-26T00:00:00Z' };
const signedStudy = { ...webStudy, id: 'signed', privacy: 'public', name: 'Members study', applicationMethod: 'closed' };
const privateStudy = { ...webStudy, id: 'restricted', privacy: 'private', name: 'Private study', applicationMethod: 'invite_only' };

test('public directory filters audiences and sign-in returns to the project to apply', async ({ page }) => {
  await page.goto('/account/');
  await update(page, { profile, projects: [webStudy, signedStudy, privateStudy, draft] });
  await page.locator('#public-projects').click();
  await expect(page.locator('.project-link')).toHaveCount(1);
  await expect(page.locator('.project-link')).toContainText(webStudy.name);
  await page.locator('.project-link').click();
  await expect(page).toHaveURL('/projects/?project=web');
  await expect(page.locator('#heading')).toHaveText(webStudy.name);
  await expect(page.locator('.project-meta')).toContainText('Anyone');
  await page.getByRole('button', { name: 'Login to join project' }).click();
  await expect(page.locator('.application-box')).toContainText('You haven’t applied yet');
  await page.getByRole('button', { name: 'Join Project' }).click();
  await expect(page.locator('.application-box:visible')).toContainText(profile.institution);
  const answer = page.getByLabel('What interests you?');
  await answer.fill('   ');
  const submit = page.getByRole('button', { name: 'Submit application' });
  await submit.click();
  await expect(page.locator('.application-box [role=alert]')).toContainText('Answer each');
  await checkLayout(page);
  await answer.fill('  Photography  ');
  await update(page, { writeFails: true });
  await submit.click();
  await expect(page.locator('.application-box [role=alert]')).toContainText('Could not submit');
  await expect(page.locator('.application-receipt')).toHaveCount(0);
  await expect(submit).toBeEnabled();
  await update(page, { writeFails: false });
  await submit.click();
  await expect(page.locator('.application-receipt')).toContainText('Application received!');
  await expect(page.locator('.application-receipt')).toBeFocused();
  const { writes } = await readState(page);
  expect(writes.map(w => w.path)).toEqual(['profiles/sample/projectApplications/web', 'projects/web/applications/sample']);
  expect(writes[1].data).toMatchObject({ answers: ['Photography'], status: 'pending', attempt: 1 });
  await page.getByRole('link', { name: 'View my projects' }).click();
  await expect(page.locator('.project-link')).toHaveCount(2);
  await expect(page.locator('a[href="/projects/?project=web"]')).toContainText('Application received');
  await expect(page.locator('a[href="/projects/?project=web"]')).toContainText('Pending review');
  await page.locator('a[href="/projects/?project=web"]').click();
  await expect(page.locator('.application-box')).toContainText('Pending review');
  await expect(page.locator('.application-receipt')).toContainText('No further action is needed.');
  await expect(page.locator('.application-receipt')).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: 'Join Project' })).toHaveCount(0);
  await page.locator('#sign-out').click();
  await expect(page.locator('#home')).toBeEmpty();
  expect(await page.evaluate(() => typeof window.refreshAssignment)).toBe('undefined');
});

test('creating an account is separate from submitting and the receipt stays above the description', async ({ page }) => {
  const project = { ...webStudy, questions: [], description: 'A long project description. '.repeat(42) };
  await page.goto('/account/');
  await update(page, { projects: [project] });
  await page.goto('/account/#project/web');
  const button = name => page.getByRole('button', { name, exact: true });
  await expect(button('Login to join project')).toBeInViewport({ ratio: 1 });
  await button('Login to join project').click();
  await expect(page.locator('#intro')).toContainText('Then review and submit');
  await page.fill('#firstName', 'Alex');
  await page.fill('#lastName', 'Lee');
  await page.fill('#phone', profile.phone);
  await page.selectOption('#country','US');
  await page.selectOption('#state','MD');
  await page.selectOption('#userType', 'attending');
  await page.selectOption('#specialty','Dermatology');
  await page.fill('#institution', profile.institution);
  await page.fill('#institutionalEmail', profile.qualification.email);
  await page.check('#agree');
  await button('Create account and continue').click();
  await expect(page.locator('#message')).toHaveText('Account created.');
  await expect(page.locator('.application-box')).toContainText('You haven’t applied yet');
  await expect(button('Join Project')).toBeInViewport({ ratio: 1 });
  await button('Join Project').click();
  await button('Cancel').click();
  expect((await readState(page)).writes.map(w => w.path)).toEqual(['profiles/sample']);
  await button('Join Project').click();
  await button('Submit application').click();
  const receipt = page.getByRole('region', { name: 'Application submitted' });
  await expect(receipt).toBeInViewport({ ratio: 1 });
  await expect(receipt.locator('time')).toHaveAttribute('datetime', '2026-12-28T15:30:00.000Z');
  await expect(receipt).toContainText('You’ve applied to Open research');
  await expect(page.locator('#message')).toBeEmpty();
  await checkLayout(page);
  const record = (await readState(page)).records;
  await page.addInitScript(records => Object.assign(window.fakeFirebase, records),
    { records:record, profile, initialSession:true, signedIn:true, projects:[project] });
  await page.reload();
  await expect(receipt).toBeInViewport({ ratio:1 });
  await expect(receipt).toContainText('No further action is needed.');
  await expect(receipt.locator('time')).toHaveAttribute('datetime', '2026-12-28T15:30:00.000Z');
  await expect(page.locator('form.application-box, .application-box .eligible-list')).toHaveCount(0);
  await page.evaluate(() => {
    window.fakeFirebase.records['projects/web/applications/sample'].status = 'accepted';
    window.fakeFirebase.applicationCached = true;
    window.refreshAssignment();
  });
  await expect(receipt).toBeVisible();
  await page.evaluate(() => {
    window.fakeFirebase.applicationCached = false;
    window.fakeFirebase.applicationWriting = true;
    window.refreshAssignment();
  });
  await expect(receipt).toBeVisible();
  await page.evaluate(() => {
    window.fakeFirebase.applicationWriting = false;
    window.refreshAssignment();
  });
  await expect(page.locator('.joined-project')).toContainText('Member');
  await expect(receipt).toHaveCount(0);
  expect(await page.evaluate(() => typeof window.refreshAssignment)).toBe('undefined');
  expect((await readState(page)).writes).toHaveLength(0);
});

test('signed-in discovery searches beyond the first page and respects closed intake', async ({ page }) => {
  const many = Array.from({length: 50}, (_, i) => ({ ...webStudy, id: 'test-' + i, name: 'Test ' + i }));
  await signIn(page, { profile, projects: [...many, signedStudy, privateStudy, draft] });
  await expect(page.locator('#home')).toContainText('haven’t joined');
  const search = page.getByRole('searchbox');
  await expect(page.locator('.project-link')).toHaveCount(10);
  expect((await readState(page)).reads.filter(path => path === 'projects')).toHaveLength(1);
  await search.fill('MEMBERS photography');
  await expect(page.locator('.project-link')).toHaveCount(1);
  await page.getByRole('combobox', { name: 'Filter projects' }).selectOption('open');
  await expect(page.locator('#home')).toContainText('No matching projects');
  await page.getByRole('combobox', { name: 'Filter projects' }).selectOption('all');
  await page.locator('.project-link').click();
  await expect(page.locator('.application-box')).toHaveText('Applications closed');
  await expect(page.locator('.application-box button')).toHaveCount(0);
  await page.locator('#project-return').click();
  await expect(search).toHaveValue('MEMBERS photography');
  await search.fill('Private study');
  await expect(page.locator('#home')).toContainText('No matching projects');
  await checkLayout(page);
});

test('private invitations, memberships and application outcomes stay associated with the right project', async ({ page }) => {
  await signIn(page, { profile, projects: [privateStudy, signedStudy, webStudy], records: {
    'profiles/sample/projectInvitations/restricted': {},
    'projects/restricted/invitations/sample': {},
    'profiles/sample/projectApplications/signed': {name: signedStudy.name},
    'projects/signed/applications/sample': {status:'accepted', attempt:1},
    'profiles/sample/projectApplications/web': {name: webStudy.name},
    'projects/web/applications/sample': {status:'rejected', attempt:1},
  } });
  await expect(page.locator('a[href="/projects/?project=signed"]')).toContainText('Member');
  await expect(page.locator('a[href="/projects/?project=restricted"]')).toContainText('Invited');
  await page.locator('a[href="/projects/?project=restricted"]').click();
  await expect(page.getByRole('button', { name: 'Join Project' })).toBeVisible();
  await page.locator('#project-return').click();
  await page.locator('a[href="/projects/?project=web"]').click();
  await page.getByRole('button', { name: 'Apply again' }).click();
  await page.getByLabel('What interests you?').fill('Research');
  await page.getByRole('button', {name:'Submit application'}).click();
  await expect(page.locator('.application-receipt')).toContainText('Application received!');
  expect((await readState(page)).writes[0].path).toBe('projects/web/applications/sample/history/1');
});

test('restricted direct links reveal no metadata and directory failures can be retried', async ({ page }) => {
  await page.goto('/account/');
  await update(page, { projects: [privateStudy, signedStudy], directoryError: true });
  await page.evaluate(() => { location.hash = 'project/signed'; });
  await expect(page.locator('#home')).toContainText('access is restricted');
  await expect(page.locator('body')).not.toContainText(signedStudy.name);
  await page.locator('#project-return').click();
  await expect(page.locator('#home')).toContainText('Could not load');
  await update(page,{directoryError:false});
  await page.locator('#home').getByRole('button', { name:'Try again' }).click();
  await expect(page.locator('#home')).toContainText('No public projects');
});

test('admins choose audience, project state and recruitment separately', async ({page}) => {
  await signIn(page,{profile,admin:true,projects:[{...draft,id:'audience',startDate:webStudy.startDate}]});
  await page.locator('#admin-view').click();
  await page.locator('#project-list summary').click();
  await page.getByRole('button',{name:'Edit project'}).click();
  await page.locator('#project-privacy').selectOption('public');
  await page.locator('#project-status-select').selectOption('active');
  await page.locator('#project-save').click();
  await expect(page.locator('#project-list')).toContainText('Signed-in users · Applications closed');
  await page.getByRole('button',{name:'Edit project'}).click();
  await page.locator('#project-privacy').selectOption('anyone');
  await page.locator('#project-applicationMethod').selectOption('apply');
  await page.locator('#project-types [value=attending]').check();
  await page.locator('#project-save').click();
  await expect(page.locator('#project-list')).toContainText('Anyone · Applications open');
  expect((await readState(page)).writes[1].data).toMatchObject({privacy:'anyone',applicationMethod:'apply'});
  await page.getByRole('button',{name:'Edit project'}).click();
  await page.locator('#project-privacy').selectOption('unlisted');
  await page.locator('#project-save').click();
  await expect(page.locator('#project-list')).toContainText('Unlisted · Applications open');
  expect((await readState(page)).writes[2].data.privacy).toBe('unlisted');
});

test('project cards separate activity and discovery with readable status and responsive columns', async ({ page, isMobile }) => {
  const own = { ...webStudy, id: 'mine', name: 'Long study name ' + 'x'.repeat(90) };
  await signIn(page, { profile, projects: [own, webStudy, signedStudy], records: {
    'profiles/sample/projectApplications/mine': { name: own.name },
    'projects/mine/applications/sample': { status: 'pending', attempt: 1 },
  } });
  const grids = page.locator('.project-grid');
  await expect(grids).toHaveCount(2);
  await expect(grids.first().locator('.chip')).toHaveText('Pending review');
  const cards = grids.last().locator('.project-link');
  await expect(cards).toHaveCount(2);
  await expect(cards.first().locator('.chip')).toHaveText('Applications open');
  await expect(cards.last().locator('.chip')).toHaveText('Applications closed');
  await expect(cards.first().locator('.card-date')).toContainText('Dec 26, 2026');
  await checkLayout(page);
  const first = await cards.first().boundingBox();
  const last = await cards.last().boundingBox();
  if (isMobile) expect(last.y).toBeGreaterThanOrEqual(first.y + first.height);
  else expect(last.x).toBeGreaterThanOrEqual(first.x + first.width);
  await cards.first().focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.project-about .chip')).toHaveText('Anyone');
  await expect(page.locator('.application-box')).toBeVisible();
  await expect(page.getByRole('region', {name:'Contributor maps'})).toHaveCount(0);
  await checkLayout(page);
});

test('project filter and sort work across pages and survive a project visit', async ({ page }) => {
  const projects = Array.from({ length: 50 }, (_, i) => ({ ...webStudy, id: 'm-' + i, name: 'Study ' + i }));
  projects.push({ ...signedStudy, name: 'Alpha', startDate: '2024-01-15' },
    { ...webStudy, id: 'latest', name: 'Zenith', applicationMethod: 'invite_only', startDate: '2029-09-15' });
  await signIn(page, { profile, projects });
  const filter = page.getByRole('combobox', { name: 'Filter projects' });
  const order = page.getByRole('combobox', { name: 'Sort projects' });
  await expect(page.getByRole('checkbox', { name: 'Open to apply' })).toHaveCount(0);
  await expect(page.locator('.project-link')).toHaveCount(10);
  const first = page.locator('.project-link strong').first();
  await order.selectOption('name');
  await expect(first).toHaveText('Alpha');
  await order.selectOption('newest');
  await expect(first).toHaveText('Zenith');
  await order.selectOption('oldest');
  await expect(first).toHaveText('Alpha');
  await filter.selectOption('invite');
  await expect(first).toHaveText('Zenith');
  await filter.selectOption('open');
  await expect(first).toHaveText('Study 0');
  await filter.selectOption('closed');
  await expect(page.locator('.project-link')).toHaveCount(1);
  await first.click();
  await page.locator('#project-return').click();
  await expect(filter).toHaveValue('closed');
  await expect(order).toHaveValue('oldest');
  await checkLayout(page);
});

const applicant = {
  firstName: 'Sam', lastName: 'Patel', institution: 'Example Clinic', qualification:profile.qualification, email: 'sam@example.test',
  status: 'pending', attempt: 1, questions: ['Why this project?'], answers: ['I like <b>imaging</b>.'],
};
const reviewButton = page => page.getByRole('button', { name: 'Review applications' });
const reviewDialog = page => page.locator('#review-dialog');
const choose = (page, name) => reviewDialog(page).getByRole('button', { name, exact: true }).click();

async function adminQueue(page, records, options = {}) {
  await signIn(page, { profile, admin: true, projects: [signedStudy], records, ...options });
  await page.locator('#admin-view').click();
  await page.locator('#project-list summary').click();
  await reviewButton(page).click();
}

test('admins can confirm an exact attempt, inspect history and finish closed intake', async ({ page }) => {
  await mockDirectory(page);
  const path = 'projects/signed/applications/sam';
  await adminQueue(page, {
    [path]: { ...applicant, attempt: 2 },
    [path + '/history/1']: { ...applicant, status: 'rejected', answers: ['Earlier answer'] },
  });
  const dialog = reviewDialog(page);
  await expect(dialog).toContainText(signedStudy.name);
  await dialog.locator('summary').click();
  await expect(dialog).toContainText('sam@example.test');
  await expect(dialog).toContainText('I like <b>imaging</b>.');
  await expect(dialog.locator('b')).toHaveCount(0);
  await choose(page, 'Earlier attempts');
  await dialog.getByText('Attempt 1 · Rejected').click();
  await expect(dialog.getByText('Earlier answer')).toBeVisible();
  await choose(page, 'Reject');
  await choose(page, 'Cancel');
  expect((await readState(page)).writes).toEqual([]);
  await choose(page, 'Accept');
  await expect(dialog).toContainText('Accept Sam Patel for Members study?');
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await choose(page, 'Confirm acceptance');
  await expect(dialog).toContainText('Sam Patel was accepted.');
  expect((await readState(page)).writes).toEqual([{ path, data: {
    status: 'accepted', attempt: 2, decidedBy: 'sample', decidedAt: 'server-time',
  } }]);
  await choose(page, 'Accepted');
  await expect(dialog.locator('summary .member-avatar img')).toHaveAttribute('src','data:image/webp;base64,'+tinyImage);
  await dialog.locator('summary').click();
  await choose(page,'View profile');
  await expect(page.locator('#member-name')).toHaveText('Sam Patel');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Accept', exact: true })).toHaveCount(0);
  await choose(page, 'Close');
  await expect(dialog).toBeEmpty();
});

test('the rejection preview is private, editable and saved only with a confirmed decision', async ({page}) => {
  const path='projects/signed/applications/sam';
  await adminQueue(page,{[path]:applicant});
  const dialog = reviewDialog(page);
  await dialog.locator('summary').click();
  await choose(page,'Reject');
  const field=dialog.getByRole('textbox',{name:'Reason for the applicant'});
  const preview=dialog.getByRole('region',{name:'Email preview'});
  const submit=dialog.getByRole('button',{name:'Reject & email'});
  await expect(field).toBeFocused();
  await expect(preview).toContainText('sam@example.test');
  await expect(preview).toContainText('unable to accept');
  await field.fill('Please visit https://example.test');
  await expect(submit).toBeDisabled();
  await expect(dialog).toContainText('Use plain text');
  await expect(preview).toBeHidden();
  await choose(page,'Cancel');
  await expect(field).toHaveCount(0);
  await choose(page,'Reject');
  await expect(field).toHaveValue('');
  const reason='Please update your role & training dates.\nWe can review a new application after that.';
  await field.fill(reason);
  await expect(preview.locator('.reason-note p')).toHaveText(reason);
  await expect(preview).toContainText('Your application to Members study');
  await expect(preview).not.toContainText('Why this project?');
  expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  expect((await readState(page)).writes).toEqual([]);
  await submit.click();
  await expect(dialog).toContainText('Email requested.');
  expect((await readState(page)).writes).toEqual([{path,data:{
    status:'rejected',attempt:1,decidedBy:'sample',decidedAt:'server-time',
    rejectionEmail:{templateId:3,projectName:'Members study',reason},
  }}]);
  await choose(page,'Rejected');
  await dialog.locator('summary').click();
  await expect(dialog).toContainText('Reason for the applicant');
  await expect(dialog.locator('.review-copy')).toContainText('Please update your role');
  await expect(field).toHaveCount(0);
  await expect(submit).toHaveCount(0);
});

test('assigned reviewers see only their queue and lose the open view on removal', async ({ page }) => {
  const path = 'projects/restricted/applications/sam';
  await signIn(page, { profile, projects: [privateStudy, webStudy], records: {
    'profiles/sample/projectReviews/restricted': {}, 'projects/restricted/reviewers/sample': {},
    [path]: applicant, 'projects/web/applications/other': { ...applicant, firstName: 'Hidden' },
  } });
  await page.locator('a[href="/projects/?project=web"]').click();
  await expect(page.locator('#heading')).toHaveText(webStudy.name);
  await expect(reviewButton(page)).toHaveCount(0);
  await page.locator('#project-return').click();
  await page.locator('a[href="/projects/?project=restricted"]').click();
  await reviewButton(page).click();
  const dialog = reviewDialog(page);
  await dialog.locator('summary').click();
  await expect(dialog).not.toContainText('Hidden');
  await choose(page, 'Reject');
  await choose(page, 'Reject & email');
  await expect(dialog).toContainText('Sam Patel was rejected.');
  expect((await readState(page)).writes[0]).toMatchObject({ path, data: { status: 'rejected', attempt: 1 } });
  await choose(page, 'Rejected');
  await expect(dialog).toContainText('Sam Patel');
  await page.evaluate(() => {
    delete window.fakeFirebase.records['projects/restricted/reviewers/sample'];
    window.refreshAssignment();
  });
  await expect(dialog).toBeHidden();
  await expect(dialog).toBeEmpty();
  expect((await readState(page)).reads).not.toContain('projects/web/applications');
});

test('accepted applications sort across pages by first name, last name and actual acceptance time', async ({page}) => {
  const calls = await mockDirectory(page);
  const prefix = 'projects/signed/applications/';
  const accepted = { ...applicant, status:'accepted', submittedAt:Date.UTC(2026,10,2) };
  const records = {};
  for (let i = 0; i < 50; i++) records[prefix + i] = {
    ...accepted, firstName:'Morgan', lastName:'Lane ' + i, decidedAt:Date.UTC(2026,11,12,12,i),
  };
  records[prefix+'a'] = { ...accepted, firstName:'Ána', lastName:'Zimmer', decidedAt:Date.UTC(2026,11,23,12) };
  records[prefix+'b'] = { ...accepted, firstName:'Zoe', lastName:'Adams', decidedAt:Date.UTC(2026,11,5,12) };
  records[prefix+'c'] = { ...accepted, firstName:'Nia', lastName:'Chen' };
  records[prefix+'d'] = { ...accepted, firstName:'Lea', lastName:'Jones', decidedAt:Date.UTC(2026,11,23,12) };
  records[prefix+'pending'] = { ...applicant, firstName:'Pending' };
  await adminQueue(page, records);
  const dialog = reviewDialog(page);
  const order = dialog.getByLabel('Sort accepted applications');
  await expect(order).toBeHidden();
  await choose(page, 'Accepted');
  await expect(order).toHaveValue('newest');
  const rows = dialog.locator('summary');
  await expect(rows).toHaveCount(50);
  await expect(rows.first()).toContainText('Ána Zimmer');
  await expect(rows.first()).toContainText('Accepted Dec 23, 2026');
  await expect(rows.nth(1)).toContainText('Lea Jones');
  await expect(rows.nth(2)).toContainText('Morgan Lane 49');
  const reads = async () => (await readState(page)).reads.filter(name => name === prefix.slice(0,-1)).length;
  const loaded = await reads();
  for (const [value,first] of [['oldest','Zoe Adams'],['name','Ána Zimmer'],['name-desc','Zoe Adams'],
    ['surname','Zoe Adams'],['surname-desc','Ána Zimmer']]) {
    await order.selectOption(value);
    await expect(rows.first()).toContainText(first);
  }
  await choose(page,'Load more applications');
  await expect(rows).toHaveCount(54);
  await expect(rows.last()).toContainText('Zoe Adams');
  for (const value of ['newest','oldest']) {
    await order.selectOption(value);
    await expect(rows).toHaveCount(54);
    await expect(rows.last()).toContainText('Acceptance date unavailable');
  }
  expect(await reads()).toBe(loaded);
  expect(calls.every(call=>call.portraits.length<=50)).toBe(true);
  await choose(page,'Refresh');
  await expect(rows.first()).toContainText('Zoe Adams');
  await expect(order).toHaveValue('oldest');
  expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await choose(page,'Pending');
  await expect(order).toBeHidden();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Pending Patel');
  expect((await readState(page)).writes).toEqual([]);
});

test('review pages protect self-review and refuse stale decisions', async ({ page }) => {
  const records = { 'projects/signed/applications/sample': { ...applicant, ...profile } };
  for (let i = 1; i <= 50; i++) records['projects/signed/applications/' + i] = { ...applicant, lastName: 'Person' + i };
  await adminQueue(page, records);
  const dialog = reviewDialog(page);
  await expect(dialog.locator('summary')).toHaveCount(50);
  await choose(page, 'Load more applications');
  await expect(dialog.locator('summary')).toHaveCount(51);
  await dialog.locator('summary').first().click();
  await expect(dialog.getByText('Another reviewer must decide your application.')).toBeVisible();
  await dialog.locator('summary').nth(1).click();
  await choose(page, 'Accept');
  await page.evaluate(() => { window.fakeFirebase.records['projects/signed/applications/1'].attempt++; });
  await choose(page, 'Confirm acceptance');
  await expect(dialog.getByRole('alert')).toContainText('Decision not saved');
  expect((await readState(page)).writes).toEqual([]);
  await choose(page, 'Refresh');
  await dialog.locator('summary').nth(1).click();
  await expect(dialog.getByText('Attempt 2', { exact: true })).toBeVisible();
});

test('admin revocation discards in-flight reads, even after a retry', async ({ page }) => {
  await adminQueue(page, { 'projects/signed/applications/sam': applicant }, { reviewError: true });
  const dialog = reviewDialog(page);
  await expect(dialog).toContainText('Could not load applications');
  await update(page, { reviewError: false, delayReview: true });
  await choose(page, 'Refresh');
  await page.waitForFunction(() => Boolean(window.finishReview));
  await page.evaluate(() => {
    window.fakeFirebase.admin = false;
    window.refreshRole();
    window.finishReview();
  });
  await expect(dialog).toBeHidden();
  await expect(dialog).toBeEmpty();
  await expect(reviewButton(page)).toHaveCount(0);
});

test('cards and search use the synopsis while descriptions link only named HTTPS resources', async ({ page }) => {
  const synopsis = 'Identify unrelated photos.';
  const description = 'Review images. Read the [paper](https://example.org/paper) or [data](https://example.org/data).\n' +
    '[Bad](javascript:void) ![image](https://example.org/thumb) <b>plain text</b>';
  await signIn(page, { profile, admin: true, projects: [{ ...webStudy, synopsis, description }, signedStudy] });
  const search = page.getByRole('searchbox');
  await search.fill('unrelated');
  await expect(page.locator('.project-link small.project-synopsis')).toHaveText(synopsis);
  await search.fill('review images');
  await page.locator('.project-link').click();
  const copy = page.locator('.project-copy');
  await expect(copy.locator('a')).toHaveCount(2);
  await expect(copy.getByRole('link', { name: 'paper' })).toHaveAttribute('href', 'https://example.org/paper');
  await expect(copy.getByRole('link', { name: 'data' })).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(copy.locator('img, b')).toHaveCount(0);
  await expect(copy).toContainText('<b>plain text</b>');
  await page.locator('#project-return').click();
  await page.locator('#admin-view').click();
  await page.locator('#project-list summary').first().click();
  await page.getByRole('button', { name: 'Edit project' }).click();
  await expect(page.locator('#project-synopsis')).toHaveValue(synopsis);
  await expect(page.locator('#project-description')).toHaveValue(description);
  await page.locator('#project-synopsis').fill('');
  await page.locator('#project-save').click();
  await expect(page.locator('#project-dialog')).toBeHidden();
  expect((await readState(page)).writes[0].data.synopsis).toBe('');
  await page.locator('#personal-view').click();
  const card = page.locator('a[href="/projects/?project=web"]');
  await expect(card.locator('.project-caption')).toContainText('Read the paper or data.');
  await expect(card.locator('.eligible-list')).toHaveText('Eligible · Attending physician');
  await checkLayout(page);
});

test('self-approval needs the live admin flag and a confirmed acceptance', async ({ page }) => {
  const path = 'projects/signed/applications/sample';
  const dialog = reviewDialog(page);
  await adminQueue(page, { [path]: { ...applicant, ...profile } }, { canApproveOwnApplications: true });
  await dialog.locator('summary').click();
  await expect(dialog.getByRole('button', { name: 'Rejected', exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Reject', exact: true })).toHaveCount(0);
  await choose(page, 'Approve my application');
  await expect(dialog).toContainText('Approve your own application for Members study?');
  await choose(page, 'Cancel');
  expect((await readState(page)).writes).toEqual([]);
  await update(page, { canApproveOwnApplications: false });
  await page.evaluate(() => window.refreshRole());
  await expect(dialog).toBeHidden();
  await reviewButton(page).click();
  await dialog.locator('summary').click();
  await expect(dialog).toContainText('Another reviewer must decide your application.');
  await update(page, { canApproveOwnApplications: true });
  await page.evaluate(() => window.refreshRole());
  await reviewButton(page).click();
  await dialog.locator('summary').click();
  await choose(page, 'Approve my application');
  await choose(page, 'Confirm acceptance');
  await expect(dialog).toContainText('Alex Lee was accepted.');
  expect((await readState(page)).writes).toEqual([{ path, data: {
    status: 'accepted', attempt: 1, decidedBy: 'sample', decidedAt: 'server-time',
  } }]);
});

test('Markdown in project cards, details, admin and editor previews keeps project markup inert', async ({ page }) => {
  const synopsis = 'Review **clinical** photos with [the *team*](https://example.org/team).';
  const description = '## Steps\n\n- Read the **guide**\n- Mark *yes* or *no*\n\n![Site example](/assets/1.webp)\n\n' +
    '![Remote](https://example.org/pixel.png) [No](javascript:void) <img src=x onerror=alert(1)>';
  await signIn(page, { profile, admin: true, projects: [{ ...webStudy, synopsis, description }] });
  const card = page.locator('.project-link');
  await expect(card.locator('small strong')).toHaveText('clinical');
  await expect(card.locator('small em')).toHaveText('team');
  await expect(card.locator('a,img')).toHaveCount(0);
  await page.getByRole('searchbox').fill('clinical photos');
  await card.click();
  await expect(page.locator('.project-about a')).toHaveCount(1);
  await expect(page.locator('.project-about a')).toHaveAttribute('href', 'https://example.org/team');
  await expect(page.locator('.project-copy h3')).toHaveText('Steps');
  await expect(page.locator('.project-copy li')).toHaveCount(2);
  await expect(page.locator('.project-copy img')).toHaveCount(1);
  await expect(page.locator('.project-copy img')).toHaveAttribute('alt', 'Site example');
  await expect(page.locator('.project-copy')).toContainText('<img src=x');
  await checkLayout(page);
  await page.locator('#project-return').click();
  await page.locator('#admin-view').click();
  await page.locator('#project-list summary').click();
  await expect(page.locator('#project-list .project-synopsis strong')).toHaveText('clinical');
  await expect(page.locator('#project-list li')).toHaveCount(2);
  await page.getByRole('button', { name: 'Edit project' }).click();
  await expect(page.locator('#project-synopsis')).toHaveValue(synopsis);
  await page.locator('#project-preview summary').click();
  await expect(page.locator('#project-render li')).toHaveCount(2);
  await page.locator('#project-synopsis').fill('New *goal*');
  await page.locator('#project-description').fill('**Short** example');
  await expect(page.locator('#project-render em')).toHaveText('goal');
  await expect(page.locator('#project-render strong')).toHaveText('Short');
  await page.locator('#project-save').click();
  await expect(page.locator('#project-list .project-synopsis em')).toHaveText('goal');
  expect((await readState(page)).writes[0].data).toMatchObject({ synopsis: 'New *goal*', description: '**Short** example' });
});

test('existing profiles complete a role before entering and ineligible applicants see requirements',async({page})=>{
  await signIn(page,{profile:{...profile,qualification:null,agreement:null},projects:[webStudy]});
  await expect(page.locator('#firstName')).toHaveValue('Alex');
  await page.locator('#agree').check();
  await page.locator('#userType').selectOption('resident');
  await page.locator('#institutionalEmail').fill('a@gmail.com');
  await page.locator('#graduationMonth').selectOption('5');
  await page.locator('#graduationYear').fill('2090');
  await page.locator('#save-profile').click();
  expect((await readState(page)).writes).toHaveLength(0);
  await page.locator('#userType').selectOption('other');
  await expect(page.locator('#graduationYear')).toBeHidden();
  await expect(page.locator('#graduationMonth')).toBeHidden();
  await expect(page.locator('#otherType')).toHaveAttribute('maxlength','25');
  await page.locator('#otherType').fill('Scientist');
  await page.locator('#save-profile').click();
  await page.locator('.project-link').first().click();
  await expect(page.locator('.application-box')).toContainText('Attending physician');
  await expect(page.locator('.application-box')).toContainText('outside');
});

test('agreement can be read independently and protects volunteers',async({page})=>{
  await page.goto('/account/agreement-v1.html');
  await expect(page.locator('main')).toContainText('volunteers');
  await expect(page.locator('main')).toContainText('DRM, Inc.');
  await checkLayout(page);
});

test('a pending legacy applicant updates their role while preserving the first attempt', async ({ page }) => {
  const project = { ...webStudy, id: 'derm1m-review', questions: [], eligibleUserTypes: ['medical', 'resident', 'attending'] };
  const path = 'projects/derm1m-review/applications/sample';
  const old = { status: 'pending', attempt: 1, submittedAt: 'earlier', answers: [], questions: [] };
  await signIn(page, {
    projects: [project], profile: { firstName: 'Alex', lastName: 'Lee', institution: 'Lab' },
    records: { [path]: old, 'profiles/sample/projectApplications/derm1m-review': { name: project.name } },
  });
  await expect(page.locator('#agree')).not.toBeChecked();
  await page.locator('#userType').selectOption('medical');
  await page.locator('#institutionalEmail').fill('alex@clinic.edu');
  await page.locator('#graduationMonth').selectOption('5');
  await page.locator('#graduationYear').fill('2090');
  await page.locator('#phone').fill(profile.phone);
  await page.selectOption('#country','US');
  await page.selectOption('#state','MD');
  await page.locator('#agree').check();
  await page.locator('#save-profile').click();
  await page.locator('.project-link').first().click();
  await page.getByRole('button', { name: 'Update application' }).click();
  await page.getByRole('button', { name: 'Submit application' }).click();
  await expect(page.locator('.application-box')).toContainText('Pending review');
  const { records } = await readState(page);
  expect(records[path + '/history/1']).toEqual(old);
  expect(records[path]).toMatchObject({
    status: 'pending', attempt: 2, qualification: { type: 'medical', month: 5, year: 2090, email: 'alex@clinic.edu' },
  });
  await checkLayout(page);
});

test('accepted members and admins have separate photo review entry points', async ({ page }) => {
  const study = { ...webStudy, id: 'derm1m-review' };
  const key = 'projects/derm1m-review/applications/sample';
  await page.route('https://dermlab-review-11533392174.us-central1.run.app/review', route =>
    route.fulfill({ headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,content-type'}, json:{ personal:{ count:0 } } }));
  await signIn(page, { profile, admin:true, projects:[study], records:{[key]:{status:'pending',qualification:profile.qualification}} });
  await page.locator('.project-link').first().click();
  await expect(page.getByRole('link', { name:'Start Reviewing' })).toHaveCount(0);
  await page.locator('#project-return').click();
  await update(page, {records:{[key]:{status:'accepted',qualification:profile.qualification}}});
  await page.locator('.project-link').first().click();
  await expect(page.getByRole('link', { name:'Start Reviewing' })).toHaveAttribute('href','/projects/derm1m-review/review/?task=relevance');
  await page.locator('#project-return').click();
  await page.locator('#admin-view').click();
  await page.locator('#project-list summary').click();
  await expect(page.getByRole('link', { name:'Manage photo reviews' })).toHaveAttribute('href','/projects/derm1m-review/review/?task=relevance&mode=admin');
  await checkLayout(page);
});

test('physician specialties are alphabetical with Other last and existing members update in place',async({page})=>{
  const original={...profile,qualification:{type:'attending',email:profile.qualification.email}};
  await signIn(page,{profile:original,projects:[webStudy]});
  const specialty=page.locator('#specialty');
  const custom=page.locator('#specialtyOther');
  await expect(page.locator('#update-fields')).toContainText('Specialty');
  await expect(page.locator('#agree')).toBeHidden();
  const options=(await specialty.locator('option').allTextContents()).slice(1);
  expect(options.pop()).toBe('Other');
  expect(options.length).toBeGreaterThan(150);
  expect(options).toEqual([...new Set(options)].sort((a,b)=>a.localeCompare(b,'en')));
  expect(options).toEqual(expect.arrayContaining(['Dermatology','Dermatopathology','Transitional Year','Internal Medicine / Pediatrics']));
  await page.locator('#save-profile').click();
  await expect(specialty).toBeFocused();
  await expect(page.locator('#specialty-error')).toContainText('Choose your specialty');
  await specialty.selectOption('Other');
  await expect(custom).toBeVisible();
  await custom.fill('   ');
  await page.locator('#save-profile').click();
  await expect(custom).toBeFocused();
  expect((await readState(page)).writes).toHaveLength(0);
  await custom.fill('  Teledermatology  ');
  await page.selectOption('#userType','medical');
  await expect(specialty).toBeHidden();
  await expect(custom).toBeHidden();
  await page.selectOption('#userType','resident');
  await expect(specialty).toBeVisible();
  await expect(custom).toBeVisible();
  await page.selectOption('#userType','attending');
  await checkLayout(page);
  await page.locator('#save-profile').click();
  await expect(page.locator('#message')).toHaveText('Profile saved.');
  let state=await readState(page);
  expect(state.profile.qualification).toEqual({...original.qualification,specialty:'Other',specialtyOther:'Teledermatology'});
  expect(state.profile.agreement).toEqual(profile.agreement);
  expect(state.writes.map(w=>w.path)).toEqual(['profiles/sample']);
  await page.getByRole('link',{name:'Edit profile'}).click();
  await expect(custom).toHaveValue('Teledermatology');
  await expect(specialty).toHaveCSS('height', '50px');
  await specialty.selectOption('Pediatrics / Psychiatry / Child and Adolescent Psychiatry');
  const bounds=await specialty.boundingBox();
  expect(bounds.x+bounds.width).toBeLessThanOrEqual(page.viewportSize().width);
  await specialty.selectOption('Dermatology');
  await expect(custom).toBeHidden();
  await page.locator('#save-profile').click();
  await expect(page.locator('#message')).toHaveText('Profile saved.');
  state=await readState(page);
  expect(state.profile.qualification).toEqual(profile.qualification);
});

test('year-only profiles supply a graduation month once, preserving their signature and prior attempt', async ({page}) => {
  const qualification = { type:'resident',email:'alex@hospital.org',year:2090 };
  const key = 'projects/web/applications/sample';
  const old = { qualification, status:'pending', attempt:1 };
  await signIn(page,{profile:{...profile,qualification},projects:[{...webStudy,eligibleUserTypes:['resident'],questions:[]}],
    records:{[key]:old}});
  const month = page.locator('#graduationMonth');
  await expect(page.locator('#agree')).toBeHidden();
  await expect(month).toHaveValue('');
  await expect(page.locator('#graduationYear')).toHaveValue('2090');
  await page.locator('#save-profile').click();
  expect((await readState(page)).writes).toHaveLength(0);
  for (const type of ['attending','other','undergraduate','medical','resident']) {
    await page.locator('#userType').selectOption(type);
    expect(await month.isVisible()).toBe(!['attending','other'].includes(type));
  }
  await month.selectOption({label:'June'});
  await page.selectOption('#specialty','Dermatology');
  await checkLayout(page);
  await page.locator('#save-profile').click();
  await page.locator('.project-link').first().click();
  await page.getByRole('button',{name:'Update application'}).click();
  await expect(page.locator('.application-box:visible')).toContainText('June 2090');
  await page.getByRole('button',{name:'Submit application'}).click();
  await expect(page.locator('.application-receipt')).toContainText('Application received!');
  const state = await readState(page);
  expect(state.profile.agreement).toEqual(profile.agreement);
  expect(state.records[key+'/history/1']).toEqual(old);
  expect(state.records[key].qualification.month).toBe(6);
  await page.locator('#project-return').click();
  await page.getByRole('link',{name:'Edit profile'}).click();
  await expect(month).toHaveValue('6');
});

test('updated data rules gate login until signed and keep each signed version', async ({page}) => {
  const previous = {version:1,acceptedAt:'first-signature'};
  await signIn(page,{profile:{...profile,agreement:previous},admin:true});
  await expect(page.locator('#consent a')).toHaveAttribute('href','/account/agreement-v2.html');
  await expect(page.locator('#agree')).not.toBeChecked();
  await expect(page.locator('#consent')).toContainText('rules for every dataset');
  await expect(page.locator('#intro')).toContainText('Version 2');
  await expect(page.locator('#admin-view')).toBeHidden();
  await page.evaluate(()=>{location.hash='#home';});
  await page.locator('#save-profile').click();
  expect((await readState(page)).writes).toHaveLength(0);
  await page.locator('#agree').check();
  await page.locator('#save-profile').click();
  await expect(page.locator('#admin-view')).toBeVisible();
  const state = await readState(page);
  expect(state.profile.agreement).toEqual(profile.agreement);
  expect(state.records['profiles/sample/agreementHistory/1']).toEqual(previous);
  await page.locator('#sign-out').click();
  await page.locator('#sign-in').click();
  await expect(page.locator('#admin-view')).toBeVisible();
  await expect(page.locator('#consent')).toBeHidden();
  expect((await readState(page)).writes).toHaveLength(2);
  await page.goto('/account/agreement-v2.html');
  await expect(page.locator('main')).toContainText('all rules that apply to any data you access');
  await expect(page.locator('main')).toContainText('volunteers');
  await checkLayout(page);
});

test('a signed-in user missing several fields must save the update page before entering a project', async ({page})=>{
  await signIn(page, { admin:true, profile:{ ...profile,lastName:' ',institution:'',
    qualification:{type:'medical',year:2090} },projects:[webStudy] });
  await expect(page).toHaveURL('/account/#update-profile');
  await expect(page.locator('#heading')).toHaveText('Confirm your details');
  await expect(page.locator('#intro')).toContainText('Your DermLab profile is already saved');
  await expect(page.locator('#update-fields button')).toHaveCount(4);
  await expect(page.locator('#firstName')).toHaveValue('Alex');
  await expect(page.locator('#graduationYear')).toHaveValue('2090');
  await expect(page.locator('#agree')).toBeHidden();
  await page.evaluate(()=>{location.hash='#project/web';});
  await page.getByRole('button',{name:'Save updates and continue'}).click();
  await expect(page.locator('#lastName')).toBeFocused();
  await expect(page.locator('#profile [aria-invalid=true]')).toHaveCount(4);
  for (const label of ['Last name','Institution','Institutional email','Graduation month'])
    await expect(page.locator('#message')).toContainText(label);
  await expect(page.locator('#graduationMonth-error')).toHaveText('Choose your graduation month.');
  await expect(page.locator('#views')).toBeHidden();
  await expect(page.locator('#home')).toBeHidden();
  await checkLayout(page);
  await page.locator('#lastName').fill('Lee');
  await page.locator('#institution').fill('Lab');
  await page.locator('#institutionalEmail').fill('alex@hospital.org');
  await page.locator('#graduationMonth').selectOption('6');
  await expect(page.locator('#profile [aria-invalid=true]')).toHaveCount(0);
  await page.locator('#save-profile').click();
  await expect(page.locator('#admin-view')).toBeVisible();
  expect((await readState(page)).profile.qualification.month).toBe(6);
});

test('member details open below actions and counts while admin details stay collapsed', async ({ page }) => {
  const study = { ...webStudy, name:'Derm1M Review', id:'derm1m-review' };
  await page.addInitScript(({ profile, study }) => Object.assign(window.fakeFirebase, {
    admin:true, initialSession:true, signedIn:true, profile, projects:[study],
    records:{'projects/derm1m-review/applications/sample':{status:'accepted',qualification:profile.qualification}},
  }), {profile,study});
  let requests = 0;
  const details = [];
  await page.route('https://dermlab-review-11533392174.us-central1.run.app/review', async route => {
    const req = route.request();
    const headers = {'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,content-type'};
    if (req.method() === 'OPTIONS') return route.fulfill({status:204,headers});
    expect(req.headers().authorization).toBe('Bearer synthetic-test-only');
    const personal = {count:146,yes:104,no:35,unsure:7,exclude:0};
    if (req.postDataJSON().action === 'leaderboard') {
      return route.fulfill({headers,json:{leaderboard:null}});
    }
    if (req.postDataJSON().action === 'contributions') {
      expect(req.postDataJSON()).toEqual({admin:false,action:'contributions',project:study.id,task:'relevance'});
      return route.fulfill({headers,json:{personal,tutorialAvailable:true}});
    }
    if(req.postDataJSON().action==='referralReport'){
      expect(req.postDataJSON().admin).toBe(true);
      return route.fulfill({headers,json:{rows:[{name:'Amina Hassan',opens:4,applicants:[{name:'Alex Lee',status:'accepted'}]}]}});
    }
    const { stage } = req.postDataJSON();
    if (stage !== undefined) {
      expect(req.postDataJSON()).toEqual({admin:true,action:'progress',allReleased:true,project:study.id,task:'relevance',stage});
      details.push(stage);
      const counts = {
        0: {yes:687,no:41,unsure:0,excluded:1},
        1: {byVotes:[66,53,21,6],anyVotes:80},
        2: {yes:1500,no:300,unsure:26,excluded:0},
        3: {yes:500,no:0,unsure:22,excluded:0},
        4: {yes:0,no:0,unsure:17,excluded:0},
      }[stage];
      return route.fulfill({headers,json:{stage,counts}});
    }
    expect(req.postDataJSON()).toEqual({admin:true,action:'progress',allReleased:true,project:study.id,task:'relevance'});
    requests++;
    return route.fulfill({headers,json:{personal, openAdmin:12, queues:[729,146,1826,522,17], released:{count:2,size:3240}, all:{count:256,size:423016}, canRelease:true,
      live:{size:3240,reviewed:3174,throughFirst:3094,alerts:['firstReview','firstStage']}}});
  });
  const path = '/projects/derm1m-review/';
  await page.goto(path);
  const member = page.locator('#personal-view');
  const admin = page.locator('#admin-view');
  await expect(member).toHaveText('Member');
  await expect(page.locator('.joined-project a.primary')).toHaveText('Start Reviewing');
  const startReview = page.getByRole('link', { name: 'Start Reviewing', exact: true });
  await expect(startReview).toHaveCSS('background-color', 'rgb(167, 231, 200)');
  await expect(page.getByRole('link',{name:'Watch tutorial'})).toHaveAttribute('href','/projects/derm1m-review/review/?task=relevance&mode=tutorial');
  await expect(page.locator('.joined-project .personal-counts strong')).toHaveText(['146','104','35','7']);
  await expect(page.getByRole('region', {name:'Contributor maps'})).toBeVisible();
  await expect(page.locator('.project-copy')).toBeVisible();
  const position = await page.locator('.project-info').evaluate(details => {
    const top = details.getBoundingClientRect().top;
    return ['.project-actions','.personal-counts'].every(selector =>
      document.querySelector('.joined-project ' + selector).getBoundingClientRect().bottom <= top);
  });
  expect(position).toBe(true);
  await expect(page.locator('.joined-project')).not.toContainText('Eligible applicants');
  await expect(page.locator('#admin-view')).toHaveClass(/release-due/);
  expect(requests).toBeGreaterThan(0);
  await checkLayout(page);
  await page.locator('.project-info summary').click();
  await expect(page.locator('.project-copy')).toBeHidden();
  await admin.click();
  await expect(page).toHaveURL('/projects/derm1m-review/?view=admin');
  await expect(page.getByRole('region', {name:'Contributor maps'})).toBeVisible();
  await expect(startReview).toHaveCSS('background-color', 'rgb(167, 231, 200)');
  const summary = page.locator('.batch-progress');
  await expect(page.locator('.project-completion')).toHaveCount(0);
  await expect(summary.getByRole('region',{name:'Released batches'})).toContainText('Released batches · 2');
  await expect(summary.getByRole('region',{name:'All batches'})).toContainText('All batches · 256');
  await expect(summary).not.toContainText(/Batch [0-9a-f]{2} ·/i);
  await expect(summary).toContainText('729 of 3,240 resolved');
  await expect(page.locator('.manage-review .review-badge')).toHaveText('12');
  await expect(page.locator('.manage-review')).toHaveAttribute('data-release','');
  await expect(summary).toContainText('2,511 left');
  await expect(summary.locator('strong')).toHaveText(['22.5%','0.172%']);
  await expect(summary).toContainText('729 of 423,016 resolved');
  await expect(summary).toContainText('422,287 left');
  const archive = summary.getByRole('group', {name:'Photo stages across all batches'});
  const meter = summary.getByRole('group', {name:'Photo stages across released batches'});
  await expect(meter.locator(':scope > *')).toHaveCount(5);
  await expect(archive.locator(':scope > *')).toHaveCount(6);
  await expect(summary.getByRole('button',{name:/Unreleased/})).toHaveCount(0);
  await expect(meter.getByRole('button')).toHaveCount(5);
  await expect(archive.getByRole('button')).toHaveCount(5);
  await expect(meter.locator('button.stage-complete')).toHaveAttribute('title','Complete · 729 (22.5%)');
  const table = summary.getByRole('table', { name:'Photos by review stage' });
  await expect(table.getByRole('rowheader')).toHaveText(['Complete','Tier 1','Tier 2','Tier 3','Admin / specialized review','Unreleased']);
  await expect(table.locator('td:nth-child(2)')).toHaveText(['729','146','1,826','522','17','419,776']);
  await expect(table.locator('tr:last-child td:nth-child(3)')).toHaveText('—');
  for (const column of [3,4]) {
    const shares = await table.locator('td:nth-child('+column+')').allTextContents();
    const sum = shares.reduce((total, text) => total + (text === '—' ? 0 : parseFloat(text)), 0);
    expect(sum).toBeCloseTo(100, 8);
  }
  expect(details).toEqual([]);
  const breakdown = page.locator('dialog.stage-results[open]');
  for (const source of [meter, archive, table]) {
    await source.getByRole('button',{name:/Tier 1/}).press('Enter');
    await expect(breakdown).toContainText('80 of 146 photos have at least one vote.');
    await expect(breakdown.locator('li span:nth-child(2)')).toHaveText(['66','53','21','6']);
    await expect(breakdown).not.toContainText('Unsure');
    await breakdown.getByRole('button',{name:'Close'}).click();
  }
  await meter.getByRole('button',{name:/Tier 2/}).click();
  await expect(breakdown).toContainText('Tier 1 results · 1,826 photos');
  await expect(breakdown.locator('li span:nth-child(2)')).toHaveText(['1,500','300','26']);
  await expect(breakdown).toContainText('Ties and disagreements count as Unsure.');
  await breakdown.getByRole('button',{name:'Close'}).click();
  await table.getByRole('button',{name:'Tier 3 results'}).click();
  await expect(breakdown).toContainText('Tier 2 results · 522 photos');
  await page.keyboard.press('Escape');
  await table.getByRole('button',{name:/Admin/}).click();
  await expect(breakdown).toContainText('Tier 3 results · 17 photos');
  await expect(breakdown.locator('li b')).toHaveText(['0%','0%','100%']);
  await breakdown.getByRole('button',{name:'Close'}).click();
  await archive.getByRole('button',{name:/Complete/}).press('Enter');
  await expect(breakdown).toContainText('Final decisions · 729 photos');
  await expect(breakdown.locator('li span:nth-child(2)')).toHaveText(['687','41','0','1']);
  await expect(breakdown).toContainText('Excluded');
  await breakdown.getByRole('button',{name:'Close'}).click();
  expect(details).toEqual([1,1,1,2,3,4,0]);
  await expect(page.locator('.release-alerts')).toContainText('66 untouched');
  await expect(page.locator('.release-alerts')).toContainText('146 left in Tier 1');
  await page.getByRole('button',{name:'View invites'}).click();
  const report=page.locator('dialog.invite-report');
  await expect(report.locator('summary')).toContainText('4 opens · 1 applied · 1 approved');
  await report.locator('summary').click();
  await expect(report.locator('li')).toContainText('Alex Lee');
  await report.getByRole('button',{name:'Close'}).click();
  await expect(page.locator('.project-management .personal-counts strong')).toHaveText(['146','104','35','7']);
  await expect(page.locator('.watch-tutorial')).toHaveCount(0);
  await expect(page.getByRole('link',{name:'Browse photos'})).toHaveAttribute('href','/projects/derm1m-review/review/?task=relevance&mode=admin#photos');
  await expect(page.locator('.project-copy')).toBeHidden();
  await checkLayout(page);
  await page.reload();
  await expect(admin).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('.batch-progress .stage-bar')).toHaveCount(2);
  await member.click();
  await expect(page).toHaveURL(path);
  await expect(page.locator('.joined-project')).toBeVisible();
  await expect(page.locator('.project-copy')).toBeVisible();
  await expect(page.locator('.project-management')).toHaveCount(0);
  await admin.click();
  await expect(page.locator('.project-management')).toBeVisible();
  await page.evaluate(()=>{ window.fakeFirebase.admin=false; window.refreshRole(); });
  await expect(admin).toBeHidden();
  await expect(page.locator('.project-management')).toHaveCount(0);
  await expect(page.locator('.joined-project')).toBeVisible();
});

test('research and engineering profiles can join independently without clinical details', async ({ page }) => {
  await signIn(page, {projects: [webStudy]});
  await page.locator('#firstName').fill('Alex');
  await page.locator('#lastName').fill('Lee');
  const role = page.locator('#userType');
  await role.selectOption('resident');
  await page.locator('#institutionalEmail').fill('alex@hospital.org');
  for (const label of ['Researcher', 'Data Scientist', 'Software Engineer', 'AI Engineer', 'AI Researcher']) {
    await role.selectOption({label});
    await expect(page.locator('#institutionalEmail')).toBeHidden();
    await expect(page.locator('#graduation')).toBeHidden();
    await expect(page.locator('#otherType')).toBeHidden();
  }
  await page.locator('#independent').check();
  await expect(page.locator('#institution')).toBeHidden();
  await page.locator('#phone').fill(profile.phone);
  await page.selectOption('#country','US');
  await page.selectOption('#state','MD');
  await page.locator('#agree').check();
  await checkLayout(page);
  await page.locator('#save-profile').click();
  await expect(page.locator('#heading')).toHaveText('My projects');
  expect((await readState(page)).profile).toMatchObject({ institution:'Independent', agreement:profile.agreement });
  expect((await readState(page)).profile.qualification).toEqual({type:'ai_researcher'});
  await page.locator('.project-link').first().click();
  await expect(page.locator('.application-box')).toContainText('outside');
  await page.locator('#project-return').click();
  await openEditor(page);
  await expect(page.locator('#independent')).toBeChecked();
  await expect(page.locator('#save-profile')).toBeDisabled();
  await role.selectOption('medical');
  await expect(page.locator('#independent')).toBeHidden();
  await expect(page.locator('#institution')).toHaveValue('');
  await expect(page.locator('#graduationMonth')).toBeVisible();
  await expect(page.locator('#institutionalEmail')).toBeVisible();
  await role.selectOption('ai_engineer');
  await page.locator('#institution').fill('Sample Research Group');
  await page.locator('#save-profile').click();
  await expect(page.locator('#heading')).toHaveText('My projects');
  expect((await readState(page)).profile.qualification).toEqual({type:'ai_engineer'});
  expect((await readState(page)).profile.institution).toBe('Sample Research Group');
});

test('Derm1M only offers clinical eligibility even as the role list grows', async ({ page }) => {
  const project = {...webStudy, id:'derm1m-review', eligibleUserTypes:['attending','resident','medical']};
  await signIn(page, {profile,admin:true,projects:[project]});
  await page.locator('#admin-view').click();
  await page.locator('#project-list summary').click();
  await page.getByRole('button',{name:'Edit project'}).click();
  await expect(page.locator('#project-types input:enabled')).toHaveCount(3);
  await expect(page.locator('#project-types input:checked')).toHaveCount(3);
  for (const value of ['ai_researcher', 'ai_engineer', 'other', 'undergraduate'])
    await expect(page.locator('#project-types [value=' + value + ']')).toBeDisabled();
  await checkLayout(page);
});

test('the homepage proposal link survives authentication, onboarding and a failed submission',async({page})=>{
  await page.goto('/');
  await page.locator('.intro a[href="/account/#propose"]').click();
  await expect(page.locator('#intro')).toContainText('short research idea');
  await expect(page.locator('#proposal-form')).toBeHidden();
  await page.locator('#sign-in').click();
  await page.locator('#firstName').fill('Alex');
  await page.locator('#lastName').fill('Lee');
  await page.locator('#userType').selectOption('ai_engineer');
  await page.locator('#independent').check();
  await page.locator('#phone').fill(profile.phone);
  await page.selectOption('#country','US');
  await page.selectOption('#state','MD');
  await page.locator('#agree').check();
  await page.locator('#save-profile').click();
  await expect(page.locator('#proposal-form')).toBeVisible();
  await expect(page.locator('#proposal-contact')).toHaveText('alex@example.test');
  await expect(page.locator('#proposal-inbox')).toBeHidden();
  await checkLayout(page);
  await page.locator('#proposal-title').fill('Test collaboration');
  await page.locator('#proposal-message').fill('  ');
  await page.locator('#proposal-send').click();
  await expect(page.locator('#proposal-feedback')).toContainText('description');
  await page.locator('#proposal-message').fill('Study proposal');
  await update(page,{writeFails:true});
  await page.locator('#proposal-send').click();
  await expect(page.locator('#proposal-feedback')).toContainText('try again');
  await expect(page.locator('#proposal-message')).toHaveValue('Study proposal');
  await update(page,{writeFails:false});
  await page.locator('#proposal-send').click();
  await expect(page.locator('#proposal-sent')).toBeVisible();
  const writes = (await readState(page)).writes.slice(1);
  expect(writes).toHaveLength(2);
  expect(writes[0].path).toMatch(/^collaborationProposals\/[a-f\d-]{36}$/);
  expect(writes[1].path).toBe(writes[0].path+'/private/submission');
  expect(writes[1].data).toMatchObject({uid:'sample',role:'ai_engineer', email:'alex@example.test',message:'Study proposal'});
  await page.locator('#proposal-sent a').click();
  await expect(page.locator('#heading')).toHaveText('My projects');
});

test('each admin sees a live unread count and only opening a message marks it read', async ({page})=>{
  const first='collaborationProposals/project1';
  const records = { [first]:{title:'<b>Study</b>'},
    [first+'/private/submission']:{...applicant,role:'ai_engineer',message:'Hello <img src=x>!'} };
  await signIn(page,{admin:true,profile,records});
  const inbox = page.locator('#proposal-inbox');
  await expect(inbox).toBeHidden();
  await expect(page.locator('#admin-view .approval-badge')).toHaveText('1');
  await expect(page.locator('#admin-view')).toHaveAttribute('aria-description','1 unread proposal');
  await page.locator('#admin-view').click();
  await expect(inbox).toContainText('1 unread');
  await page.evaluate(()=>{
    window.fakeFirebase.records['collaborationProposals/project2']={title:'Next project'};
    window.refreshInbox();
  });
  await expect(inbox).toContainText('2 unread');
  await inbox.click();
  const panel = page.locator('#proposal-dialog');
  await expect(panel.locator('summary')).toHaveCount(2);
  expect((await readState(page)).writes).toHaveLength(0);
  expect((await readState(page)).reads).not.toContain(first+'/private/submission');
  await panel.locator('summary').first().click();
  await expect(panel).toContainText('sam@example.test');
  await expect(panel).toContainText('Hello <img src=x>!');
  await expect(panel.locator('b,img')).toHaveCount(0);
  await expect(inbox).toContainText('1 unread');
  expect((await readState(page)).writes).toEqual([{path:'projectAdmins/sample/readProposals/project1',data:{readAt:'server-time'}}]);
  await page.locator('#proposal-close').click();
  await inbox.click();
  await expect(panel.locator('.idea-unread:visible')).toHaveCount(1);
  const toggle=panel.getByRole('button',{name:'Mark as unread'});
  await expect(toggle).toBeVisible();
  await toggle.click();
  await expect(inbox).toContainText('2 unread');
  await expect(panel.locator('.idea-unread:visible')).toHaveCount(2);
  await expect(panel.locator('details[open]')).toHaveCount(0);
  await expect(panel.locator('summary').first()).toBeFocused();
  await page.locator('#proposal-refresh').click();
  await expect(panel.locator('.idea-unread:visible')).toHaveCount(2);
  await panel.locator('summary').first().click();
  await expect(inbox).toContainText('1 unread');
  await page.evaluate(()=>{window.fakeFirebase.writeFails=true;});
  await toggle.click();
  await expect(panel.locator('#proposal-status')).toContainText('Could not mark');
  await expect(panel.locator('.idea-body')).toContainText('Hello');
  await expect(toggle).toBeEnabled();
  await page.evaluate(()=>{window.fakeFirebase.writeFails=false;});
  await toggle.click();
  await expect(inbox).toContainText('2 unread');
  await expect(panel.locator('.idea-body')).toHaveCount(0);
  await expect(panel.locator('details[open]')).toHaveCount(0);
  await page.evaluate(()=>{ window.fakeFirebase.admin=false;window.refreshRole(); });
  await expect(inbox).toBeHidden();
  await expect(panel).toBeHidden();
  await expect(panel.locator('details')).toHaveCount(0);
  await checkLayout(page);
});

test('read-only proposal controls keep working until unread permissions deploy',async({page})=>{
  const key='collaborationProposals/sample';
  const records={ [key]:{title:'A proposed study'},[key+'/private/submission']:{...applicant,message:'Example idea'} };
  await signIn(page,{admin:true,profile,records,oldProposalRules:true});
  await page.locator('#admin-view').click();
  await expect(page.locator('#proposal-count')).toContainText('1 unread');
  await page.locator('#proposal-inbox').click();
  await page.locator('#proposal-dialog summary').click();
  await expect(page.locator('.idea-body')).toHaveText('Example idea');
  await expect(page.locator('#proposal-count')).toBeHidden();
  await expect(page.locator('.idea-mark')).toBeHidden();
});

test('an admin can follow personal and project badges without opening private proposals',async({page})=>{
  const first='collaborationProposals/project1';
  const records={ [first]:{title:'Test idea'},[first+'/private/submission']:{...applicant,message:'Private idea'},
    'projects/signed/applications/one':applicant,'projects/web/applications/two':applicant,
    'projects/signed/applications/sample':{...applicant,status:'accepted'} };
  await signIn(page,{admin:true,profile,projects:[signedStudy,webStudy],records});
  const indicator=page.locator('#admin-view .approval-badge');
  await expect(indicator).toHaveText('3');
  await expect(page.locator('#admin-view')).toHaveAttribute('aria-description','1 unread proposal, 2 pending applications');
  expect((await readState(page)).reads).not.toContain(first+'/private/submission');
  await page.locator('a[href="/projects/?project=signed"]').click();
  await expect(indicator).toHaveText('1');
  await expect(page.locator('#my-projects .approval-badge')).toHaveText('1');
  await checkLayout(page);
  await page.locator('#my-projects').click();
  await expect(indicator).toHaveText('3');
  await page.locator('#admin-view').click();
  await expect(page.locator('#proposal-count')).toContainText('1 unread');
  await expect(page.locator('#project-list summary .approval-badge')).toHaveCount(2);
  await page.locator('#personal-view').click();
  await expect(indicator).toHaveText('3');
  await page.evaluate(()=>{window.fakeFirebase.admin=false;window.refreshRole();window.refreshInbox();});
  await expect(page.locator('.approval-badge')).toHaveCount(0);
  await expect(page.locator('#proposal-count')).toHaveText('');
  await expect(page.locator('#proposal-inbox')).toBeHidden();
});

test('independent project applicants get an additional required review', async ({page})=>{
  const key='projects/signed/applications/sam';
  await adminQueue(page,{[key]:{...applicant,institution:'Independent',qualification:{type:'ai_researcher'}}},
    {projects:[{...signedStudy,eligibleUserTypes:['ai_researcher']}]});
  const dialog=reviewDialog(page);
  await dialog.locator('summary').click();
  await expect(dialog).toContainText('Independent contributor');
  await choose(page,'Accept');
  await expect(dialog.getByRole('button',{name:'Confirm acceptance'})).toBeDisabled();
  await dialog.getByRole('checkbox').check();
  await choose(page,'Confirm acceptance');
  await expect(dialog).toContainText('was accepted');
  expect((await readState(page)).writes[0].data.independentReview).toBe(true);
});

test('unlisted Derm1M can be shared with guests and appears in signed-in discovery only', async ({ page, isMobile }) => {
  const requests=[];
  const previewURL='https://dermlab-review-11533392174.us-central1.run.app/leaderboard-preview';
  page.on('request', r => { if (r.url().includes('.run.app/')) requests.push(r.url()); });
  await page.route(previewURL,route=>{
    const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'content-type'};
    const req=route.request();
    if(req.method()==='OPTIONS') return route.fulfill({status:204,headers});
    expect(req.headers().authorization).toBeUndefined();
    expect(req.postDataJSON()).toEqual({project:'derm1m-review',task:'relevance'});
    const leaders=Array.from({length:8},(_,i)=>({rank:i+1,score:930-i*10,blurred:i===0?tinyImage:null}));
    return route.fulfill({headers,json:{leaderboard:{endDate:'2027-01-31',endsAt:Date.now()+100000,winners:3,
      prize:'Dermatology Surprise Gift Box',trophyRanks:[1,2],leaders}}});
  });
  const study = {...webStudy, id:'derm1m-review', name:'Derm1M Review', privacy:'unlisted'};
  await page.addInitScript(({profile,study}) => Object.assign(window.fakeFirebase, {profile, projects:[study]}), {profile,study});
  await page.goto('/account/#projects');
  await expect(page.locator('#home')).toContainText('No public projects');
  await expect(page.locator('.project-link')).toHaveCount(0);
  await page.goto('/account/#project/derm1m-review');
  await expect(page.locator('#heading')).toHaveText(study.name);
  await expect(page.locator('.project-copy')).toBeVisible();
  await expect(page.locator('.project-meta')).toContainText('Unlisted');
  const maps = page.getByRole('region',{name:'Contributor maps'});
  await expect(maps).toBeVisible();
  await expect(maps.getByRole('heading')).toHaveText('45 contributors across 18 states and Puerto Rico');
  await expect(maps.locator('time')).toHaveAttribute('datetime','2027-01-01');
  const world = maps.getByRole('button',{name:'Worldwide'});
  const us = maps.getByRole('button',{name:'United States'});
  const full = maps.getByRole('link');
  await expect(us).toHaveAttribute('aria-pressed','true');
  await maps.scrollIntoViewIfNeeded();
  await expect(maps.locator('img')).toHaveJSProperty('naturalWidth',3200);
  await expect(full).toHaveAttribute('href',/\/assets\/derm1m-contributors-us-2027-01-01\.png$/);
  const initialHeight = await maps.evaluate(node=>node.offsetHeight);
  if (isMobile) await world.tap();
  else { await world.focus(); await page.keyboard.press('Enter'); }
  await expect(world).toHaveAttribute('aria-pressed','true');
  await expect(us).toHaveAttribute('aria-pressed','false');
  await expect(maps.getByRole('heading')).toHaveText('51 contributors across five continents');
  await expect(maps.locator('img')).toHaveJSProperty('naturalWidth',3200);
  await expect(maps.locator('img')).toHaveAttribute('alt',/44 contributors in U.S. states/);
  expect(await maps.evaluate(node=>node.offsetHeight)).toBe(initialHeight);
  await expect(full).toHaveAttribute('href',/\/assets\/derm1m-contributors-world-2027-01-01\.png$/);
  await expect(full).toHaveAttribute('rel','noopener noreferrer');
  const [poster]=await Promise.all([page.waitForEvent('popup'),full.click()]);
  await expect(poster.locator('img')).toHaveJSProperty('naturalHeight',2200);
  await poster.close();
  await us.click();
  await expect(us).toHaveAttribute('aria-pressed','true');
  const guest=page.getByRole('complementary',{name:'Leaderboard preview'});
  await expect(guest).toBeVisible();
  const panel=guest.locator(':scope > .contest-content');
  await expect(panel.locator('.ranking-row:visible')).toHaveCount(isMobile?3:8);
  await expect(panel.locator('h2')).toHaveText('Monthly Leaderboard');
  await expect(panel.locator('.contest-end')).toHaveText('Ends on January 31, 2027');
  await expect(panel.locator('.contest-prize')).toContainText('Dermatology Surprise Gift Box');
  await expect(panel.locator('.ranking-score').first()).toHaveText('930');
  await expect(panel.locator('.ranking-cup')).toHaveCount(2);
  await expect(panel.locator('.leader-crown')).toHaveCount(1);
  await expect(panel.locator('.ranking-gift + .ranking-score')).toHaveCount(3);
  await expect(panel.locator('.ranking-name')).toHaveText(Array(8).fill(''));
  await expect(panel.locator('.guest-portrait img')).toHaveCount(1);
  await expect(panel.locator('[data-uid],.open-ranked-member,.pending-chip,.chip-settings')).toHaveCount(0);
  expect(new Set(requests)).toEqual(new Set([previewURL]));
  if(isMobile){
    await panel.getByRole('button',{name:'View leaderboard'}).tap();
    const modal=guest.getByRole('dialog',{name:'Leaderboard',exact:true});
    await expect(modal.locator('.ranking-row:visible')).toHaveCount(8);
    await expect(modal.locator('.ranking-gift + .ranking-score')).toHaveCount(3);
    await modal.getByRole('button',{name:'Close'}).tap();
  }
  await panel.getByRole('button',{name:'Prize disclaimer'}).click();
  await expect(guest.getByRole('dialog',{name:'Prize disclaimer'})).toBeVisible();
  await page.keyboard.press('Escape');
  await checkLayout(page);
  await expect(page.getByRole('link',{name:'Start Reviewing'})).toHaveCount(0);
  await page.getByRole('button',{name:'Login to join project'}).click();
  await expect(page.getByRole('button',{name:'Join Project'})).toBeVisible();
  await expect(maps).toBeVisible();
  await page.locator('#my-projects').click();
  await expect(page).toHaveURL('/projects/');
  await expect(maps).toHaveCount(0);
  await expect(page.locator('.project-link')).toContainText(study.name);
  await expect(page.locator('.project-link')).toHaveAttribute('href','/projects/derm1m-review/');
  await checkLayout(page);
});

// Synthetic solid-color image. Photo requests never contact production.
const tinyImage='UklGRkQAAABXRUJQVlA4IDgAAABQAwCdASogABgAPm00lkekIyIhKAgAgA2JZQB2APwAAI1/sAD+2ib//153OdnP//maGeSjxwAAAA==';
const selfie=()=>({name:'sample.webp',mimeType:'image/webp',buffer:Buffer.from(tinyImage,'base64')});
async function mockPhotos(page){
  const requests=[];
  const state={requests};
  await page.route('https://dermlab-review-11533392174.us-central1.run.app/profile-photo',async route=>{
    const req=route.request();
    const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET, POST, DELETE',
      'Access-Control-Allow-Headers':'Authorization, Content-Type, X-Profile-Version'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    const prior=req.headers()['x-profile-version'];
    expect(req.headers().authorization).toBe('Bearer synthetic-test-only');
    requests.push([req.method(),prior]);
    if(req.method()==='GET') return route.fulfill({headers,contentType:'image/webp',body:selfie().buffer});
    if(req.method()==='DELETE')return route.fulfill({headers,json:{version:null}});
    expect(req.headers()['content-type']).toBe('image/webp');
    expect(req.postDataBuffer()).toEqual(selfie().buffer);
    if(state.offline)return route.abort();
    return route.fulfill({headers,json:{version:'new-version',thumbnail:tinyImage}});
  });
  return state;
}

test('optional signup photo previews locally, waits for consent, and retries without repeating signup',async({page})=>{
  const mock=await mockPhotos(page);
  await signIn(page);
  await expect(page.locator('.photo-title')).toHaveText('Add a profile photo');
  await expect(page.locator('#photo-file')).not.toHaveAttribute('required');
  await expect(page.locator('#photo-help')).toHaveText('JPG, PNG or WebP · Up to 10 MB Admins and approved members can see your thumbnail. Guest leaderboards show a blurred version without your name.');
  await page.locator('#firstName').fill('Alex');
  await page.locator('#lastName').fill('Lee');
  await expect(page.locator('#initials')).toHaveText('AL');
  const color=await page.locator('#profile-face').evaluate(el=>getComputedStyle(el).backgroundColor);
  await page.locator('#userType').selectOption('ai_engineer');
  await page.locator('#independent').check();
  const chooser=page.waitForEvent('filechooser');
  await page.locator('#choose-photo').click();
  await (await chooser).setFiles(selfie());
  await expect(page.locator('#photo-preview')).toHaveAttribute('src',/^blob:/);
  await expect(page.locator('#initials')).toBeHidden();
  await checkLayout(page);
  await page.locator('#save-profile').click();
  await expect(page.locator('#agree-error')).toBeVisible();
  expect(mock.requests).toHaveLength(0);
  await page.locator('#phone').fill(profile.phone);
  await page.selectOption('#country','US');
  await page.selectOption('#state','MD');
  await page.locator('#agree').check();
  mock.offline=true;
  await page.locator('#save-profile').click();
  await expect(page.locator('#photo-notice')).toContainText('Try saving again');
  await expect(page.locator('#photo-preview')).toBeVisible();
  await expect(page.locator('#save-profile')).toBeEnabled();
  mock.offline=false;
  await page.locator('#save-profile').click();
  await expect(page.locator('#heading')).toHaveText('My projects');
  await expect(page.locator('#account-thumbnail')).toBeVisible();
  expect(await page.locator('#account-face').evaluate(el=>getComputedStyle(el).backgroundColor)).toBe(color);
  expect(mock.requests).toEqual([['POST','none'],['POST','none']]);
  expect((await readState(page)).writes).toHaveLength(1);
  await page.locator('#sign-out').click();
  await expect(page.locator('#sign-in')).toBeVisible();
  expect(await page.locator('#account-thumbnail').getAttribute('src')).toBeNull();
  expect(await page.locator('#photo-preview').getAttribute('src')).toBeNull();
});

test('saved avatar supports original download, invalid file, undo, cancel, replacement and removal',async({page})=>{
  const mock=await mockPhotos(page);
  await signIn(page,{profile,photo:{version:'first-version',thumbnail:tinyImage}});
  await openEditor(page);
  const preview=page.locator('#photo-preview');
  const input=page.locator('#photo-file');
  const save=page.locator('#save-profile');
  await expect(preview).toHaveAttribute('src',/^data:image\/webp/);
  await expect(save).toBeDisabled();
  const download=page.waitForEvent('download');
  await page.locator('#original-photo').click();
  expect((await download).suggestedFilename()).toBe('profile.webp');
  await input.setInputFiles({name:'fake.png',mimeType:'image/png',buffer:Buffer.from('<svg/>')});
  await expect(page.locator('#photo-notice')).toContainText('Choose a valid');
  await expect(save).toBeDisabled();
  await input.setInputFiles(selfie());
  await expect(save).toBeEnabled();
  await page.locator('#undo-photo').click();
  await expect(save).toBeDisabled();
  await input.setInputFiles(selfie());
  await expect(preview).toHaveAttribute('src',/^blob:/);
  await page.locator('#back').click();
  await openEditor(page);
  await expect(preview).toHaveAttribute('src',/^data:image\/webp/);
  await expect(save).toBeDisabled();
  await input.setInputFiles(selfie());
  await save.click();
  await openEditor(page);
  await page.locator('#remove-photo').click();
  await expect(page.locator('#initials')).toHaveText('AL');
  await expect(page.locator('#initials')).toBeVisible();
  await checkLayout(page);
  await save.click();
  await expect(page.locator('#heading')).toHaveText('My projects');
  await expect(page.locator('#account-thumbnail')).toBeHidden();
  expect(mock.requests).toEqual([['GET','first-version'],['POST','first-version'],['DELETE','new-version']]);
  expect((await readState(page)).writes).toHaveLength(0);
});

async function mockDirectory(page, moderate, details=()=>({})) {
  const calls=[];
  const people=[
    {id:'sam',firstName:'Sam',lastName:'Patel',institution:'Sample Hospital',role:'resident',thumbnail:tinyImage,joinedAt:Date.UTC(2026,11,10,12)},
    {id:'mel',firstName:'Mélanie',lastName:'Lee',institution:'Independent',role:'ai_engineer',joinedAt:Date.UTC(2026,11,20,12)},
  ];
  await page.route('https://dermlab-review-11533392174.us-central1.run.app/project-members',async route=>{
    const req=route.request();
    const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'POST','Access-Control-Allow-Headers':'Authorization, Content-Type'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    expect(req.headers().authorization).toBe('Bearer synthetic-test-only');
    const input=req.postDataJSON();
    calls.push(input);
    expect(input.project).toBe('signed');
    if(input.action) {
      const {http=200,...json}=moderate(input);
      return route.fulfill({status:http,headers,json});
    }
    if(input.portraits)return route.fulfill({headers,json:{portraits:people.filter(p=>input.portraits.includes(p.id))}});
    if(input.activity) return route.fulfill({headers,json:{events:[{at:1720000000000,label:'Reviewed a photo',source:'service'}],next:null}});
    if(input.member) return route.fulfill({headers,json:{
      ...people.find(p=>p.id===input.member),...details(input.member),phone:'+442079460123',applicationEmail:'sam@example.test',specialty:'Dermatology',
      institutionalEmail:'sam@lab.edu',graduationMonth:7,graduationYear:2090,approvedRole:'medical',joinedAt:1711209600000,
    }});
    const state=await readState(page);
    if(state.canBrowseSiteMembers) people[0].lastActive=1720000000000;
    const revoked=state.records?.['projects/signed/applications/sam']?.status==='revoked';
    return route.fulfill({headers,json:input.after||revoked?{members:people.slice(1),next:null}:{members:[people[0]],next:'sam'}});
  });
  return calls;
}

test('the directory grant adds recent activity and history to project members and closes on revocation',async({page})=>{
  const calls=await mockDirectory(page);
  const records=Object.fromEntries(['sam','mel'].map(id=>['projects/signed/applications/'+id,{...applicant,status:'accepted'}]));
  await signIn(page,{profile,projects:[signedStudy],admin:true,canBrowseSiteMembers:true,records});
  await page.locator('#admin-view').click();
  await page.locator('#project-list summary').click();
  await page.getByRole('button',{name:'View members',exact:true}).click();
  const dialog=page.locator('#members-dialog');
  const order=dialog.getByLabel('Sort project members');
  await expect(order).toHaveValue('recent');
  const names=dialog.locator('.member-row strong');
  await expect(names).toHaveText(['Sam Patel','Mélanie Lee']);
  await order.selectOption('name');
  await expect(names).toHaveText(['Mélanie Lee','Sam Patel']);
  await order.selectOption('recent');
  await names.first().click();
  await expect(dialog).toContainText('Dermatology');
  await expect(dialog.locator('.member-actions')).toHaveCount(0);
  await dialog.getByRole('button',{name:'Activity history'}).click();
  await expect(dialog).toContainText('Reviewed a photo');
  expect(calls.at(-1)).toEqual({project:'signed',member:'sam',activity:'all'});
  await checkLayout(page);
  await update(page,{canBrowseSiteMembers:false});
  await page.evaluate(()=>window.refreshRole());
  await expect(dialog).toBeHidden();
  await expect(dialog).toBeEmpty();
});

test('project members sort across pages and keep the order and filter when returning from a profile', async ({page})=>{
  const calls=await mockDirectory(page);
  const records={'projects/signed/applications/mel':{...applicant,status:'accepted'}};
  await signIn(page,{profile,projects:[signedStudy],admin:true,records});
  await page.locator('#admin-view').click();
  await page.locator('#project-list summary').click();
  await page.getByRole('button',{name:'View members',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Project members'});
  const type=dialog.getByLabel('Filter by user type');
  const names=dialog.locator('.member-row strong');
  const sort=dialog.getByLabel('Sort project members');
  await expect(names).toHaveText(['Mélanie Lee','Sam Patel']);
  await expect(sort.locator('option[value="recent"]')).toHaveCount(0);
  await expect(sort.locator('option[value="location"]')).toHaveCount(0);
  for (const value of ['name-desc','surname-desc','oldest']) {
    await sort.selectOption(value);
    await expect(names).toHaveText(['Sam Patel','Mélanie Lee']);
  }
  await expect(dialog.locator('.member-accepted').first()).toHaveText('Accepted Dec 10, 2026');
  await sort.selectOption('newest');
  await expect(names).toHaveText(['Mélanie Lee','Sam Patel']);
  await expect(type).toHaveValue('');
  await type.selectOption({label:'AI Engineer'});
  await expect(names).toHaveText(['Mélanie Lee']);
  expect(calls).toEqual([{project:'signed'},{project:'signed',after:'sam'}]);
  await names.first().click();
  await expect(dialog.locator('#member-name')).toHaveText('Mélanie Lee');
  await dialog.getByRole('button',{name:'← Members'}).click();
  await expect(type).toHaveValue('ai_engineer');
  await expect(names).toHaveText(['Mélanie Lee']);
  await type.selectOption('medical');
  await expect(dialog).toContainText('No matching members.');
  await expect(dialog.locator('.member-count')).toHaveText('0 of 2');
  await type.selectOption({label:'All user types'});
  await expect(names).toHaveCount(2);
  expect(calls).toHaveLength(3);
  await expect(sort).toHaveValue('newest');
  await dialog.getByRole('button',{name:'Refresh'}).click();
  await expect(names).toHaveText(['Mélanie Lee','Sam Patel']);
  await expect(sort).toHaveValue('newest');
  await checkLayout(page);
});

test('admins can search approved members, open a private profile, return and lose access immediately',async({page})=>{
  const calls=await mockDirectory(page);
  const records=Object.fromEntries(['sam','mel'].map(id=>['projects/signed/applications/'+id,{...applicant,status:'accepted'}]));
  await signIn(page,{profile,projects:[signedStudy],admin:true,records});
  const members=page.getByRole('button',{name:'View members',exact:true});
  await expect(members).toHaveCount(0);
  await page.locator('#admin-view').click();
  await page.locator('#project-list summary').click();
  await members.click();
  const dialog=page.locator('#members-dialog');
  await expect(dialog.locator('.member-row img')).toHaveCount(1);
  expect(calls).toEqual([{project:'signed'},{project:'signed',after:'sam'}]);
  const filter=dialog.getByRole('searchbox');
  await filter.fill('Melanie');
  await expect(dialog.locator('.member-row')).toContainText('Mélanie Lee');
  expect(calls[1]).toEqual({project:'signed',after:'sam'});
  await expect(dialog.locator('.member-avatar')).toHaveText('ML');
  await filter.fill('resident');
  const sam=dialog.getByRole('button',{name:'View profile for Sam Patel'});
  await sam.click();
  await expect(dialog.locator('#member-name')).toHaveText('Sam Patel');
  for (const value of ['+44 20 7946 0123','Sample Hospital','Resident physician','Medical student','July 2090','sam@lab.edu','sam@example.test']) {
    await expect(dialog.locator('.member-details')).toContainText(value);
  }
  expect(await dialog.evaluate(n=>n.scrollWidth<=n.clientWidth)).toBe(true);
  await dialog.getByRole('button',{name:'← Members'}).click();
  await expect(filter).toHaveValue('resident');
  await expect(sam).toBeFocused();
  await expect(dialog).not.toContainText('sam@lab.edu');
  await sam.click();
  await expect(dialog.locator('#member-name')).toBeVisible();
  await page.evaluate(()=>{
    window.fakeFirebase.records['projects/signed/applications/sam'].status='revoked';
    window.refreshAssignment();
  });
  await expect(dialog).toContainText('no longer available');
  await expect(dialog).not.toContainText('sam@lab.edu');
  await dialog.getByRole('button',{name:'Close'}).click();
  await page.getByRole('link',{name:'View project'}).click();
  await members.click();
  await expect(dialog.locator('.member-row strong')).toHaveText(['Mélanie Lee']);
  await page.evaluate(()=>{window.fakeFirebase.admin=false;window.refreshRole()});
  await expect(dialog).toBeHidden();
  await expect(dialog).toBeEmpty();
  await expect(members).toHaveCount(0);
  expect((await readState(page)).writes).toHaveLength(0);
});

test('missing phone requires repair, national and international entries save consistently without a new agreement',async({page})=>{
  const {phone, ...legacy}=profile;
  await signIn(page,{profile:legacy,projects:[webStudy]});
  await expect(page).toHaveURL(/#update-profile$/);
  const input=page.locator('#phone');
  await expect(input).toHaveAttribute('required','');
  await expect(page.locator('#agree')).toBeHidden();
  await page.locator('#save-profile').click();
  await expect(input).toBeFocused();
  await expect(page.locator('#phone-error')).toContainText('Enter your phone number');
  await page.selectOption('#phoneCountry','GB');
  for(const value of ['123','+999123456789','020 7946 0123 ext. 5','call +44 20 7946 0123']){
    await input.fill(value);
    await page.locator('#save-profile').click();
    await expect(page.locator('#phone-error')).toBeVisible();
    expect((await readState(page)).writes).toEqual([]);
  }
  await input.fill('020 7946 0123');
  await page.locator('#save-profile').click();
  await expect(page.locator('#heading')).toHaveText('My projects');
  expect((await readState(page)).profile).toMatchObject({phone:'+442079460123',agreement:profile.agreement});
  await openEditor(page);
  await expect(page.locator('#phoneCountry')).toHaveValue('GB');
  await expect(input).toHaveValue('020 7946 0123');
  await expect(page.locator('#save-profile')).toBeDisabled();
  await input.fill('+39 06 1234 5678');
  await input.blur();
  await expect(page.locator('#phoneCountry')).toHaveValue('IT');
  await checkLayout(page);
  await page.locator('#save-profile').click();
  await expect(page.locator('#message')).toHaveText('Profile saved.');
  expect((await readState(page)).profile.phone).toBe('+390612345678');
  await page.locator('#sign-out').click();
  await expect(input).toHaveValue('');
});

async function settleBoard(page) {
  await page.evaluate(async()=>{
    await document.fonts.ready;
    const entering=document.getAnimations().filter(animation=>animation.animationName==='enter');
    await Promise.allSettled(entering.map(animation=>animation.finished));
  });
}

test('the private leaderboard shows 25 on desktop or three with an expandable phone dialog and clears on revocation',async({page,isMobile})=>{
  const study={...webStudy,id:'derm1m-review',name:'Derm1M Review'};
  const path='projects/'+study.id+'/applications/sample';
  await page.addInitScript(({profile,study,path})=>Object.assign(window.fakeFirebase,{
    signedIn:true,initialSession:true,profile,projects:[study],records:{[path]:{status:'accepted',qualification:profile.qualification}},
  }),{profile,study,path});
  const leaders=Array.from({length:25},(_,i)=>({rank:i+1,firstName:i===2?'MaximilianusLongFirstname':'Reviewer'+i,
    lastName:'J.',you:i===2,score:325-i,thumbnail:i===1?tinyImage:null}));
  const leaderboard={leaders,pointsPerPhoto:10,sameTierPenalty:100,breakdown:{earned:420,lost:100},personal:{score:320,pending:77,excluded:false},endDate:'2027-01-31',prize:'Dermatology Surprise Gift Box'};
  await page.route('https://dermlab-review-11533392174.us-central1.run.app/review',route=>{
    const req=route.request();
    const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,content-type'};
    if (req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    expect(req.headers().authorization).toBe('Bearer synthetic-test-only');
    if(req.postDataJSON().action==='contributions')return route.fulfill({headers,json:{
      personal:{count:456,yes:390,no:26,unsure:40},tutorialAvailable:true,completionPercent:2.191,
    }});
    if(req.postDataJSON().action==='friendLink')return route.fulfill({headers,json:{code:'X'.repeat(32)}});
    expect(req.postDataJSON()).toEqual({action:'leaderboard',project:study.id,task:'relevance'});
    return route.fulfill({headers,json:{leaderboard}});
  });
  await page.goto('/account/#project/derm1m-review');
  const card=page.locator('.contest>.contest-content');
  await expect(card.locator('h2')).toHaveText('Monthly Leaderboard');
  await expect(card.locator('.contest-end')).toHaveText('Ends on January 31, 2027');
  await expect(card.locator('.contest-prize')).toContainText('Top winners gets a Dermatology Surprise Gift Box*');
  const info=card.getByRole('button',{name:'Prize disclaimer'});
  const notice=page.getByRole('dialog',{name:'Prize disclaimer'});
  if(isMobile) await info.tap();
  else {await info.focus();await page.keyboard.press('Enter')}
  await expect(notice).toContainText('withhold a prize in extenuating circumstances');
  await expect(notice).toContainText('shipping costs or other logistical challenges');
  await expect(notice).toContainText('offer a gift card instead');
  await expect(notice).toContainText('may differ from those shown in the photo');
  await expect(card.locator('img.contest-gift')).toHaveJSProperty('naturalWidth',1448);
  await expect(page.getByRole('dialog',{name:'Top 25 reviewers'})).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(notice).toBeHidden();
  if(!isMobile)await expect(info).toBeFocused();
  await expect(card.locator('.ranking-row:visible')).toHaveCount(isMobile?3:25);
  await expect(card.locator('.ranking-cup')).toHaveCount(2);
  await expect(card.locator('.ranking-row[data-rank="1"] .member-avatar')).toHaveCSS('outline-style','solid');
  await expect(card.locator('.ranking-name span + .leader-crown')).toHaveCount(1);
  await expect(card.locator('.ranking-gift + .ranking-score')).toHaveCount(3);
  await expect(card.locator('.ranking-self .you-chip')).toBeVisible();
  await expect(card.locator('.ranking-self .you-chip')).toHaveText('You');
  await expect(card.locator('.ranking-row:not(.ranking-self) .point-change,.accuracy-chip')).toHaveCount(0);
  const red=card.locator('.point-change.deducted'),green=card.locator('.point-change.earned');
  await expect(green).toHaveText('+420');
  await expect(red).toHaveText('−100');
  await expect(card.locator('.point-change svg')).toHaveCount(2);
  for (const property of ['fontSize','fontWeight','height','borderRadius','padding']) {
    const sizes=await card.locator('.ranking-self .you-chip,.ranking-self .point-change')
      .evaluateAll((nodes,key)=>nodes.map(node=>getComputedStyle(node)[key]),property);
    expect(new Set(sizes).size).toBe(1);
  }
  const layout=()=>card.locator('.ranking-list').evaluate(list=>[
    list.scrollHeight, ...Array.from(list.querySelectorAll('.ranking-row'),r=>[r.offsetTop,r.offsetHeight]),
  ]);
  await settleBoard(page);
  const initial=await layout();
  if(isMobile)await green.tap(); else await green.hover();
  await expect(card.locator('.point-explanation')).toContainText('42 finalized credits × 10 points');
  expect(await layout()).toEqual(initial);
  if(isMobile)await red.tap(); else await red.focus();
  await expect(card.locator('.point-explanation')).toContainText('1 same-tier overturn × 100 points');
  const tip=card.locator('.point-explanation');
  await expect(tip).toBeVisible();
  await expect(tip).toHaveCSS('position','fixed');
  expect(await layout()).toEqual(initial);
  const bounds=await tip.boundingBox();
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x+bounds.width).toBeLessThanOrEqual(page.viewportSize().width);
  if(isMobile)await red.tap();else await page.keyboard.press('Escape');
  await expect(tip).toBeHidden();
  await expect(card.locator('.ranking-score').first()).toHaveText('325');
  await expect(card.locator('.member-avatar img')).toHaveCount(1);
  await expect(page.locator('.personal-counts strong').first()).toHaveText('456');
  const completion=page.locator('.joined-project .project-completion');
  const meter=completion.getByRole('progressbar',{name:'Total Project Completion'});
  await expect(completion.getByRole('heading')).toHaveText('Total Project Completion');
  await expect(completion.locator('strong')).toHaveText('2.191%');
  await expect(meter).toHaveJSProperty('value',2.191);
  await expect(meter).toHaveJSProperty('max',100);
  await expect(meter).toHaveJSProperty('tabIndex',-1);
  await expect(meter).toHaveCSS('background-color','rgb(91, 91, 91)');
  await expect(meter).toHaveCSS('color','rgb(245, 245, 245)');
  await expect(completion.locator('button,a,[tabindex],table,.stage-bar')).toHaveCount(0);
  await expect(completion).not.toContainText(/batch|tier|photos|left|unreleased/i);
  await meter.click();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  expect(await completion.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  const chip=card.locator('.pending-chip');
  await expect(chip).toHaveCount(1);
  await expect(card.locator('.chip-settings')).toHaveCount(0);
  await expect(chip).toContainText('+77');
  if (isMobile) {
    const original=page.viewportSize();
    await page.setViewportSize({width:350,height:800});
    await expect(card.locator('.ranking-self .member-avatar')).toBeVisible();
    await checkLayout(page);
    await page.setViewportSize(original);
  }
  if(!isMobile){
    await chip.hover();
    await expect(card.getByRole('tooltip')).toContainText('How do I get these');
  }
  await chip.click();
  const help=page.locator('dialog.point-help');
  await expect(help).toContainText('10 points per eligible photo');
  await expect(help).toContainText('Unsure and late votes');
  await help.getByRole('button',{name:'Invite a friend'}).click();
  await expect(page.getByLabel('Personal invite link')).toHaveValue('https://dermlab.ai/projects/derm1m-review/#invite/'+'X'.repeat(32));
  await page.locator('.invite-dialog[open]').getByRole('button',{name:'Close'}).click();
  const left=await page.locator('.screening-panel').boundingBox(),right=await card.boundingBox();
  if(isMobile){
    expect(right.y).toBeGreaterThan(left.y+left.height);
    const expand=card.getByRole('button',{name:'View top 25'});
    await expand.tap();
    const modal=page.getByRole('dialog',{name:'Top 25 reviewers'});
    await expect(modal.locator('.ranking-row:visible')).toHaveCount(25);
    await modal.getByRole('button',{name:'Prize disclaimer'}).tap();
    await expect(notice).toBeVisible();
    await notice.getByRole('button',{name:'Close'}).tap();
    await expect(notice).toBeHidden();
    await expect(modal).toBeVisible();
    await modal.getByRole('button',{name:'Close'}).tap();
    await expect(modal).toBeHidden();
    const prize=card.locator('.contest-prize');
    await prize.scrollIntoViewIfNeeded();
    const tap=await prize.boundingBox();
    await page.touchscreen.tap(tap.x+40,tap.y+tap.height/2);
    await expect(modal).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();
    await expand.tap();
  }else{
    expect(right.x).toBeGreaterThan(left.x+left.width);
    await expect(card.locator('.contest-expand')).toBeHidden();
  }
  await checkLayout(page);
  await page.evaluate(key=>{window.fakeFirebase.records[key].status='revoked';window.refreshAssignment()},path);
  await expect(page.locator('.contest')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('Reviewer0');
  await expect(completion).toHaveCount(0);
});

test('an admin can hide and restore a person for a single contest with explicit confirmation',async({page})=>{
  const records={'projects/signed/applications/sam':{...applicant,status:'accepted'}};
  const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,content-type'};
  const person={firstName:'Sam',lastName:'Patel',id:'sam',role:'medical'};
  const contest={task:'relevance',id:'period-1',excluded:false,revision:0,endDate:'2027-01-31',prize:'Example gift'};
  await page.route('https://dermlab-review-11533392174.us-central1.run.app/project-members',route=>{
    if (route.request().method()==='OPTIONS')return route.fulfill({status:204,headers});
    return route.fulfill({headers,json:route.request().postDataJSON().member?{...person,contests:[contest]}:{members:[person]}});
  });
  const changes=[];
  await page.route('https://dermlab-review-11533392174.us-central1.run.app/review',route=>{
    const req=route.request();
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    expect(req.headers().authorization).toBe('Bearer synthetic-test-only');
    const input=req.postDataJSON();
    expect(input).toEqual({action:'setLeaderboardExclusion',project:'signed',task:'relevance',admin:true,
      period:'period-1',member:'sam',excluded:changes.length===0,revision:changes.length});
    changes.push(input.excluded);
    return route.fulfill({headers,json:{excluded:input.excluded,revision:changes.length}});
  });
  await signIn(page,{profile,admin:true,projects:[signedStudy],records});
  await page.locator('#admin-view').click();
  await page.locator('#project-list summary').click();
  const click=name=>page.getByRole('button',{name,exact:true}).click();
  await click('View members');
  await click('View profile for Sam Patel');
  await click('Exclude from contest');
  await click('Cancel');
  expect(changes).toEqual([]);
  await click('Exclude from contest');
  await click('Confirm exclusion');
  await expect(page.locator('.contest-access')).toContainText('Hidden from the leaderboard');
  await click('Restore eligibility');
  await click('Confirm restore');
  await expect(page.locator('.contest-access')).toContainText('Eligible for the leaderboard');
  expect(changes).toEqual([true,false]);
  await checkLayout(page);
});

test('an approval email link lets signed-out members log in without applying again', async ({page}) => {
  const study = {...webStudy, id:'derm1m-review', name:'Derm1M Review', privacy:'unlisted', questions:[]};
  const path = 'projects/derm1m-review/applications/sample';
  await page.addInitScript(({study,profile,path})=>Object.assign(window.fakeFirebase,{
    projects:[study], profile, records:{[path]:{status:'accepted',qualification:profile.qualification}},
  }), {study,profile,path});
  await page.route('https://dermlab-review-11533392174.us-central1.run.app/review', route=>
    route.fulfill({headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,content-type'},
      json:{personal:{count:0},tutorialAvailable:true,leaderboard:null,completionPercent:0}}));
  const url = '/projects/derm1m-review/';
  await page.goto(url);
  const login = page.getByRole('button', {name:'Login to join project', exact:true});
  await expect(login).toBeInViewport({ratio:1});
  await expect(page.locator('.application-box')).toContainText('Use the Google account you applied with.');
  await expect(page.getByRole('link', {name:'Start Reviewing'})).toHaveCount(0);
  await expect(page.locator('.project-completion')).toHaveCount(0);
  await login.click();
  await expect(page.locator('.project-completion strong')).toHaveText('0%');
  await expect(page.getByRole('heading', {name:'Application approved'})).toBeVisible();
  await expect(page.getByRole('link', {name:'Start Reviewing'})).toHaveAttribute('href',url+'review/?task=relevance');
  await expect(page.getByRole('link', {name:'Watch tutorial'})).toBeVisible();
  await expect(login).toHaveCount(0);
  await expect(page.getByRole('button', {name:'Join Project',exact:true})).toHaveCount(0);
  await expect(page).toHaveURL(url);
  expect((await readState(page)).writes).toEqual([]);
  await checkLayout(page);
});

test('a friend invite opens the project and records the referral only when the attendee applies',async({page})=>{
  const study={...webStudy,id:'derm1m-review',name:'Derm1M Review',privacy:'unlisted',
    eligibleUserTypes:['attending'],applicationMethod:'apply',questions:[]};
  await page.addInitScript(({study,profile})=>Object.assign(window.fakeFirebase,{projects:[study],profile,admin:false}),{study,profile});
  const code='X'.repeat(32);
  let opens=0;
  await page.route('https://dermlab-review-11533392174.us-central1.run.app/project-invite',route=>{
    const req=route.request();
    const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'content-type'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    expect(req.postDataJSON()).toEqual({project:study.id,code});
    expect(req.headers().authorization).toBeUndefined();
    opens++;
    return route.fulfill({headers,json:{inviter:'Amina H.'}});
  });
  await page.goto('/account/#project/derm1m-review/invite/'+code);
  await expect(page).toHaveURL('/projects/derm1m-review/#invite/'+code);
  await expect(page.locator('.invite-welcome')).toContainText('Amina H. invited you');
  await page.getByRole('button',{name:'Login to join project'}).click();
  await expect(page.locator('.application-box')).toContainText('You haven’t applied yet');
  await page.getByRole('button',{name:'Join Project'}).click();
  await expect(page.locator('.referral-note')).toContainText('Amina H.');
  await page.getByRole('button',{name:'Submit application'}).click();
  await expect(page.locator('.application-receipt')).toContainText('Application received!');
  expect(opens).toBe(1);
  const {records}=await readState(page);
  expect(records['projects/derm1m-review/referrals/sample'].code).toBe(code);
  expect(records['projects/derm1m-review/applications/sample'].status).toBe('pending');
  await expect(page.getByRole('link',{name:'Start Reviewing'})).toHaveCount(0);
});

test('missing country requires an update, US state follows country and city stays optional',async({page})=>{
  const {country,state,...old}=profile;
  await signIn(page,{profile:old});
  const location=page.locator('#country'),region=page.locator('#state'),city=page.locator('#city');
  const save=page.locator('#save-profile');
  await expect(location).toHaveValue('');
  await expect(region).toBeHidden();
  await expect(page.locator('#country-error')).toHaveText('Choose your country.');
  await expect(page.locator('#consent')).toBeHidden();
  await save.click();
  await expect(location).toBeFocused();
  await location.selectOption('US');
  await expect(region).toBeVisible();
  await save.click();
  await expect(region).toBeFocused();
  await expect(page.locator('#state-error')).toContainText('Choose your state');
  expect((await readState(page)).writes).toHaveLength(0);
  await region.selectOption('DC');
  await checkLayout(page);
  await save.click();
  await expect(page.locator('#home')).toBeVisible();
  expect((await readState(page)).profile).toMatchObject({country:'US',state:'DC',agreement:profile.agreement,phone:profile.phone});
  expect((await readState(page)).profile.city).toBeUndefined();
  await openEditor(page);
  await expect(save).toBeDisabled();
  await location.selectOption('CA');
  await expect(region).toBeHidden();
  await expect(region).toHaveValue('');
  await expect(page.locator('#phoneCountry')).toHaveValue('US');
  await city.fill('  Montréal  ');
  await save.click();
  await expect(page.locator('#message')).toHaveText('Profile saved.');
  const edited=(await readState(page)).profile;
  expect(edited).toMatchObject({country:'CA',city:'Montréal',phone:profile.phone});
  expect(edited.state).toBeUndefined();
  await openEditor(page);
  await city.clear();
  await save.click();
  await expect(page.locator('#message')).toHaveText('Profile saved.');
  expect((await readState(page)).profile.city).toBeUndefined();
  await page.locator('#sign-out').click();
  await expect(location).toHaveValue('');
  await expect(region).toBeHidden();
});

test('approval badges carry a private count from the project switch through every admin action',async({page})=>{
  const root='projects/signed/applications/';
  const records={
    [root+'sample']:{...applicant,status:'accepted'},
    [root+'sam']:{...applicant},
    [root+'dan']:{...applicant,firstName:'Dan'},
    [root+'mary']:{...applicant,status:'rejected'},
    'projects/web/applications/other':applicant
  };
  await signIn(page,{profile,admin:true,projects:[signedStudy,webStudy],records});
  await page.locator('a[href="/projects/?project=signed"]').click();
  const badge=page.locator('#admin-view .approval-badge');
  await expect(badge).toHaveText('2');
  await expect(page.locator('#admin-view')).toHaveAttribute('aria-description','2 pending applications');
  await expect(page.locator('body')).not.toContainText('Sam Patel');
  await page.locator('#admin-view').click();
  const action=reviewButton(page);
  await expect(action.locator('.approval-badge')).toHaveText('2');
  await action.click();
  const queue=reviewDialog(page).locator('[value=pending] .approval-badge');
  await expect(queue).toHaveText('2');
  await reviewDialog(page).locator('summary').filter({hasText:'Sam Patel'}).click();
  await choose(page,'Accept');
  await choose(page,'Confirm acceptance');
  await expect(queue).toHaveText('1');
  await expect(badge).toHaveText('1');
  await choose(page,'Close');
  await page.locator('#project-return').click();
  const project=page.locator('#project-list details').filter({hasText:signedStudy.name});
  await expect(project.locator('summary .approval-badge')).toHaveText('1');
  await project.locator('summary').click();
  await project.getByRole('button',{name:'Review applications'}).click();
  await reviewDialog(page).locator('summary').click();
  await choose(page,'Reject');
  await choose(page,'Reject & email');
  await expect(queue).toHaveCount(0);
  await choose(page,'Close');
  await expect(project.locator('.approval-badge')).toHaveCount(0);
  await expect(page.locator('#project-list summary .approval-badge')).toHaveCount(1);
  await page.locator('#personal-view').click();
  await page.locator('a[href="/projects/?project=web"]').click();
  await expect(badge).toHaveText('1');
  await page.evaluate(()=>{window.fakeFirebase.admin=false;window.refreshRole()});
  await expect(page.locator('.approval-badge')).toHaveCount(0);
  await expect(page.locator('#admin-view')).toBeHidden();
  await checkLayout(page);
});

test('admin badge ignores unapprovable self-review and refreshes on return',async({page})=>{
  const root='projects/signed/applications/';
  await signIn(page,{profile,admin:true,projects:[signedStudy],records:{[root+'sample']:applicant}});
  await page.locator('a[href="/projects/?project=signed"]').click();
  await expect(page.locator('.application-receipt')).toBeVisible();
  await expect(page.locator('#admin-view .approval-badge')).toHaveCount(0);
  await page.evaluate(({root,applicant})=>{
    window.fakeFirebase.records[root+'second']=applicant;
    window.dispatchEvent(new Event('focus'));
  },{root,applicant});
  await expect(page.locator('#admin-view .approval-badge')).toHaveText('1');
  await page.locator('#sign-out').click();
  await expect(page.locator('.approval-badge')).toHaveCount(0);
});

test('admins manage competition dates, winner counts, scheduled eligibility and past standings',async({page})=>{
  const study={...webStudy,id:'derm1m-review',name:'Derm1M Review'};
  await page.addInitScript(({profile,study})=>Object.assign(window.fakeFirebase,{
    profile,projects:[study],signedIn:true,initialSession:true,admin:true,
  }),{profile,study});
  const prize='Dermatology Surprise Gift Box';
  const current={id:'winter',pointsPerPhoto:10,unsurePoints:10,sameTierPenalty:100,showOnline:false,startDate:'2026-12-01',endDate:'2027-01-31',winners:1,trophyRanks:[1,2],prize,appearanceRevision:0,status:'current'};
  const calendar={revision:0,today:'2027-01-05',periods:[current,{...current,id:'past',startDate:'2026-11-01',endDate:'2026-11-30',status:'past'}]};
  const member={id:'sam',name:'Sam Lee',excluded:false,revision:0};
  const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,content-type'};
  await page.route('https://dermlab-review-11533392174.us-central1.run.app/review',route=>{
    const req=route.request();
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    const send=json=>route.fulfill({headers,json});
    const input=req.postDataJSON();
    expect(input.admin).toBe(true);
    if(input.action==='progress')return send({personal:{count:0},resolved:3,released:{size:10,count:1},all:{size:20,count:2},live:{alerts:[]}});
    if(input.action==='leaderboard')return send({leaderboard:{...current,leaders:[{firstName:'Alex',lastName:'L.',rank:1,score:193,online:true}]}});
    if(input.action==='contestCalendar')return send(calendar);
    if(input.action==='competitionMembers')return send({members:[input.period===current.id ? {...member,pending:1490} : member],next:null});
    if(input.action==='setLeaderboardExclusion'){
      expect(input.period).toBe('spring');
      expect(input.revision).toBe(member.revision);
      member.excluded=input.excluded;member.revision++;
      return send(member);
    }
    expect(input.action).toBe('saveCompetition');
    expect(input.revision).toBe(calendar.revision++);
    if(input.period)Object.assign(current,input,{appearanceRevision:1});
    else calendar.periods.unshift({...input,id:'spring',status:'upcoming'});
    return send({period:input.period||'spring',revision:calendar.revision});
  });
  await page.goto('/account/?view=admin#project/derm1m-review');
  const dialog=page.getByRole('dialog',{name:'Manage leaderboard'});
  const click=label=>dialog.getByRole('button',{name:label,exact:true}).click();
  await page.getByRole('button',{name:'Manage leaderboard'}).click();
  await expect(page.locator('.ranking-online').first()).toHaveAttribute('aria-label','Online');
  await click('Eligibility');
  await expect(dialog.locator('.competition-member .pending-chip')).toHaveText('+1,490 pending');
  await click('← Competitions');
  await click('Edit settings');
  const presence=dialog.getByLabel('Show online status to project members');
  await expect(presence).not.toBeChecked();
  await presence.check();
  await expect(dialog.getByLabel('Start date')).toBeDisabled();
  await dialog.getByLabel('End date').fill('2027-02-01');
  await dialog.getByLabel('Number of winners').fill('2');
  await expect(dialog.getByLabel('Points per photo')).toHaveValue('10');
  await dialog.getByLabel('Points per photo').fill('12');
  const unsure=dialog.getByLabel('Points for Unsure');
  await expect(unsure).toHaveValue('12');
  await unsure.fill('-1');
  await click('Save settings');
  expect(calendar.revision).toBe(0);
  await unsure.fill('0');
  const penalty=dialog.getByLabel('Same-tier deduction');
  await expect(penalty).toHaveValue('100');
  await expect(dialog).toContainText('recalculate this entire competition');
  await penalty.fill('75');
  await click('Save settings');
  await expect(dialog).toContainText('2 winners · 12 points per photo · −75 per same-tier overturn · 0 for Unsure');
  expect(current.unsurePoints).toBe(0);
  expect(current.showOnline).toBe(true);
  await click('Edit settings');
  await expect(presence).toBeChecked();
  await expect(unsure).toHaveValue('0');
  await click('Cancel');
  await click('New competition');
  await expect(penalty).toHaveValue('0');
  await expect(unsure).toHaveValue('1');
  await dialog.getByLabel('Start date').fill('2027-02-01');
  await dialog.getByLabel('End date').fill('2027-02-28');
  await click('Schedule competition');
  await expect(dialog.getByRole('alert')).toContainText('overlap');
  await dialog.getByLabel('Start date').fill('2027-02-02');
  await click('Schedule competition');
  const next=dialog.locator('.competition-group').filter({hasText:'Upcoming'});
  await next.getByRole('button',{name:'Eligibility'}).click();
  await expect(dialog.locator('.competition-member .pending-chip')).toHaveCount(0);
  await click('Exclude');
  await click('Confirm exclusion');
  await expect(dialog.locator('.competition-member')).toContainText('Excluded');
  await click('Include');
  await click('Confirm inclusion');
  await expect(dialog.locator('.competition-member')).toContainText('Included');
  await click('← Competitions');
  await click('View results');
  await expect(dialog).toContainText('193 points');
  await expect(dialog.getByRole('button',{name:'Save settings'})).toHaveCount(0);
  await checkLayout(page);
  await click('Close');
  await expect(page.locator('.contest-prize')).toContainText('Top winners gets a Dermatology Surprise Gift Box');
  expect(current.endDate).toBe('2027-02-01');
});


test('a direct project visit resumes after an existing member completes their profile, even across reload',async({page})=>{
  const {country,state,...legacy}=profile;
  const study={...webStudy,id:'derm1m-review',name:'Derm1M Review',privacy:'unlisted'};
  await page.addInitScript(({legacy,study})=>Object.assign(window.fakeFirebase,{
    profile:legacy,projects:[study],signedIn:true,initialSession:true,admin:false,
  }),{legacy,study});
  const address='/projects/derm1m-review/';
  await page.goto(address);
  await expect(page).toHaveURL('/account/#update-profile');
  await page.reload();
  await expect(page.locator('#heading')).toHaveText('Confirm your details');
  await expect(page.locator('#firstName')).toHaveValue(profile.firstName);
  await page.locator('#update-fields').getByRole('button',{name:'Country'}).click();
  await expect(page.locator('#country')).toBeFocused();
  await page.locator('#country').selectOption('CA');
  await page.locator('#save-profile').click();
  await expect(page).toHaveURL(address);
  await expect(page.getByRole('button',{name:'Join Project'})).toBeVisible();
  expect((await readState(page)).writes.map(w=>w.path)).toEqual(['profiles/sample']);
});

test('all site members are sorted across pages and protected by a separate revocable grant', async ({page})=>{
  const people=[
    {id:'first',firstName:'Cara',lastName:'Anders',role:'resident',country:'US',state:'PA',city:'York',lastActive:1700000000000},
    {id:'second',firstName:'Zoe',lastName:'Baker',role:'other',other:'Resident coordinator',country:'CA',city:'Toronto',lastActive:1720000000000},
    {id:'third',firstName:'Anna',lastName:'Chen',lastActive:null},
  ];
  const requests=[];
  await page.route('https://dermlab-review-11533392174.us-central1.run.app/site-members',async route=>{
    const req=route.request();
    const headers={'access-control-allow-origin':'*','access-control-allow-headers':'authorization,content-type'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    expect(req.headers().authorization).toBe('Bearer synthetic-test-only');
    const data=req.postDataJSON();
    requests.push(data);
    const json=data.member?people.find(person=>person.id===data.member):data.after?
      {members:people.slice(1),next:null}:{members:people.slice(0,1),next:'first'};
    return route.fulfill({json,headers});
  });
  await signIn(page,{profile,admin:true,canApproveOwnApplications:true,projects:[]});
  await page.locator('#admin-view').click();
  const button=page.locator('#site-members');
  await expect(button).toBeHidden();
  expect(requests).toEqual([]);
  await update(page,{canBrowseSiteMembers:true});
  await page.evaluate(()=>window.refreshRole());
  await button.click();
  const dialog=page.getByRole('dialog',{name:'All site members'});
  await expect(dialog.locator('.member-email-open')).toBeHidden();
  const names=dialog.locator('.member-row strong');
  await expect(names).toHaveText(['Zoe Baker','Cara Anders','Anna Chen']);
  expect(requests).toEqual([{},{after:'first'}]);
  const type=dialog.getByLabel('Filter by user type');
  await type.selectOption('other');
  await expect(names).toHaveText(['Zoe Baker']);
  await type.selectOption('resident');
  await expect(names).toHaveText(['Cara Anders']);
  await type.selectOption('');
  expect(requests).toHaveLength(2);
  const sort=dialog.getByLabel('Sort site members');
  await sort.selectOption('name');
  await expect(names).toHaveText(['Anna Chen','Cara Anders','Zoe Baker']);
  await sort.selectOption('surname');
  await expect(names).toHaveText(['Cara Anders','Zoe Baker','Anna Chen']);
  await sort.selectOption('location');
  await expect(names).toHaveText(['Zoe Baker','Cara Anders','Anna Chen']);
  await dialog.getByRole('searchbox').fill('Pennsylvania');
  await expect(names).toHaveText(['Cara Anders']);
  await checkLayout(page);
  await names.first().click();
  await expect(dialog).toContainText('York');
  await expect(dialog.getByRole('heading',{name:'Cara Anders'})).toBeVisible();
  await expect(dialog.getByRole('button',{name:'Activity history'})).toBeVisible();
  expect(requests.at(-1)).toEqual({member:'first'});
  await update(page,{canBrowseSiteMembers:false});
  await page.evaluate(()=>window.refreshRole());
  await expect(page.locator('#members-dialog')).toBeEmpty();
  await expect(button).toBeHidden();
  await expect(page.locator('#admin-view')).toBeVisible();
});

test('Load more appends standings inside the list, retains the viewer once and stops at the final page',async({page,isMobile})=>{
  const study={...webStudy,id:'derm1m-review',name:'Derm1M Review'};
  const path='projects/'+study.id+'/applications/sample';
  await page.addInitScript(({profile,study,path})=>Object.assign(window.fakeFirebase,{
    signedIn:true,initialSession:true,profile,projects:[study],records:{[path]:{status:'accepted',qualification:profile.qualification}},
  }),{profile,study,path});
  const row=n=>({rank:n===26?25:n,firstName:'Sample'+n,lastName:'A.',score:900-(n===26?25:n)*10,you:n===42});
  const rows=Array.from({length:54},(_,i)=>row(i+1));
  const shared={pointsPerPhoto:10,personal:{score:480,pending:70},endDate:'2027-01-31',prize:'Dermatology Surprise Gift Box'};
  const pages={
    first:{...shared,leaders:rows.slice(0,25),nearby:rows.slice(39,44),next:'second'},
    second:{...shared,leaders:rows.slice(25,50),next:'last'},
    last:{...shared,leaders:rows.slice(50)},
  };
  const requests=[];
  let fail=true;
  await page.route('https://dermlab-review-11533392174.us-central1.run.app/review',route=>{
    const req=route.request();
    const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,content-type'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    const input=req.postDataJSON();
    if(input.action==='contributions')return route.fulfill({headers,json:{personal:{count:55},tutorialAvailable:true}});
    expect(input.action).toBe('leaderboard');
    expect(input.admin).toBeUndefined();
    expect(req.headers().authorization).toBe('Bearer synthetic-test-only');
    const key=input.after||'first';
    requests.push(key);
    if(key==='second' && fail){fail=false;return route.abort('connectionreset')}
    return route.fulfill({headers,json:{leaderboard:pages[key]}});
  });
  await page.goto('/account/#project/derm1m-review');
  const preview=page.locator('.contest>.contest-content');
  if(isMobile){
    await expect(preview.locator('.ranking-row:visible')).toHaveCount(3);
    await expect(preview.locator('.ranking-more')).toBeHidden();
    await preview.getByRole('button',{name:'View leaderboard'}).tap();
  }
  const board=isMobile?page.getByRole('dialog',{name:'Leaderboard',exact:true}):preview;
  const list=board.locator('.ranking-list');
  const more=list.getByRole('button',{name:'Load more'});
  await expect(more).toBeVisible();
  await expect(list.locator('.ranking-row:has(~ .ranking-more)')).toHaveCount(25);
  await expect(list.locator('.ranking-self')).toHaveCount(1);
  await expect(list.locator('.ranking-self .rank-number')).toHaveText('42');
  await list.scrollIntoViewIfNeeded();
  const height=await list.evaluate(el=>el.clientHeight);
  expect(await list.evaluate(el=>el.scrollHeight>el.clientHeight && getComputedStyle(el).overflowY==='auto')).toBe(true);
  const pageY=await page.evaluate(()=>window.scrollY);
  await list.evaluate(el=>el.scrollTop=el.scrollHeight);
  expect(await page.evaluate(()=>window.scrollY)).toBe(pageY);
  await more.click();
  await list.getByRole('button',{name:'Try again'}).click();
  await expect(list.locator('.ranking-row')).toHaveCount(50);
  await expect(list.locator('.ranking-row[data-rank="25"]')).toHaveCount(2);
  await expect(list.locator('.ranking-self')).toHaveCount(1);
  await expect(list.locator('.pending-chip')).toHaveText(/70/);
  await expect(list.locator('.ranking-row').nth(25)).toBeInViewport();
  expect(await list.evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
  await more.click();
  await expect(list.locator('.ranking-row')).toHaveCount(54);
  await expect(more).toHaveCount(0);
  await expect(list.locator('.ranking-row').last()).toContainText('Sample54');
  await expect(list.locator('.ranking-row .ranking-name > span:first-child')).toHaveText(rows.map(r=>r.firstName+' A.'));
  expect(await list.evaluate(el=>el.clientHeight)).toBe(height);
  expect(await list.evaluate(el=>el.scrollWidth===el.clientWidth)).toBe(true);
  expect(requests).toEqual(['first','second','second','last']);
  const lastScroll=await list.evaluate(el=>el.scrollTop);
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(()=>requests.length).toBe(7);
  await expect(list.locator('.ranking-row')).toHaveCount(54);
  expect(await list.evaluate(el=>el.scrollTop)).toBe(lastScroll);
  await checkLayout(page);
  await page.evaluate(key=>{window.fakeFirebase.records[key].status='revoked';window.refreshAssignment()},path);
  await expect(page.locator('.contest')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('Sample54');
});

test('a changing 27-person admin board refreshes stale pages and keeps the unnumbered comparison private',async({page,isMobile})=>{
  const study={...webStudy,id:'derm1m-review',name:'Derm1M Review'};
  await page.addInitScript(({profile,study})=>Object.assign(window.fakeFirebase,{
    profile,projects:[study],signedIn:true,initialSession:true,admin:true,
  }),{profile,study});
  const calls=[];
  const shared={id:'winter',endDate:'2027-01-31',prize:'Dermatology Surprise Gift Box',
    periods:[{id:'winter',endDate:'2027-01-31'},{id:'past',endDate:'2026-11-30'}]};
  const rows=Array.from({length:27},(_,i)=>({rank:i+1,member:'id-'+i,firstName:'Reviewer'+(i+1),lastName:'A.',score:1000-i*10,pending:i*10}));
  rows[0].accuracy={matches:39,total:40};
  rows[1].accuracy={matches:0,total:0};
  const comparison={firstName:'Me',lastName:'A.',score:735,you:true,member:'self',pending:1490};
  await page.route('https://dermlab-review-11533392174.us-central1.run.app/review',route=>{
    const req=route.request();
    const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,content-type'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    const send=json=>route.fulfill({headers,json});
    const input=req.postDataJSON();
    expect(input.admin).toBe(true);
    if(input.action==='progress')return send({personal:{count:0},resolved:3,released:{size:10,count:1},all:{size:20,count:2},live:{alerts:[]}});
    expect(input.action).toBe('leaderboard');
    calls.push(input);
    if(input.period==='past')return send({leaderboard:{...shared,id:'past',ended:true,leaders:rows.slice(0,4)}});
    if(!input.after)return send({leaderboard:{...shared,leaders:rows.slice(0,25),next:calls.length===1?'old':'new',
      nearby:rows.slice(25),comparison:{...comparison,offset:27}}});
    expect(input.period).toBe('winter');
    expect(input.after).toBe('new');
    return send({leaderboard:{...shared,leaders:rows.slice(25),comparison:{...comparison,offset:2}}});
  });
  await page.goto('/account/?view=admin#project/derm1m-review');
  const panel=page.locator('.contest>.contest-content');
  if(isMobile)await panel.getByRole('button',{name:'View leaderboard'}).tap();
  const board=isMobile?page.getByRole('dialog',{name:'Leaderboard',exact:true}):panel;
  const list=board.locator('.ranking-list');
  await expect(list.locator('.ranking-row:has(~ .ranking-more)')).toHaveCount(25);
  await expect(list.locator('.accuracy-chip')).toHaveText(['97.5% accuracy','— accuracy']);
  const accuracy=list.locator('.accuracy-chip').first();
  const height=()=>list.locator('.ranking-row').first().evaluate(el=>[el.offsetHeight,el.parentElement.scrollHeight]);
  await settleBoard(page);
  const baseHeight=await height();
  if(isMobile) await accuracy.tap(); else await accuracy.hover();
  await expect(list.locator('.point-explanation').first()).toContainText('39 of 40');
  expect(await height()).toEqual(baseHeight);
  await expect(list.locator('.point-explanation')).toBeVisible();
  if(isMobile) await accuracy.tap(); else await list.locator('.ranking-score').first().hover({force:true});
  await expect(list.locator('.point-explanation')).toBeHidden();
  // Open in the same frame that brought the chip to its new position.
  await accuracy.evaluate(el=>new Promise(resolve=>{
    const list=el.closest('.ranking-list');
    list.addEventListener('scroll',()=>resolve(),{once:true});
    list.scrollTop=list.scrollTop===12?16:12;
    el.click();
  }));
  await expect(list.locator('.point-explanation')).toBeVisible();
  await list.evaluate(el=>{el.scrollTop=0});
  await expect(list.locator('.point-explanation')).toBeHidden();
  expect(await height()).toEqual(baseHeight);
  await page.evaluate(()=>{
    const fetch=window.fetch.bind(window);
    window.fetch=(url,opts)=>String(url).endsWith('/review') && JSON.parse(opts.body).after==='old'
      ? Promise.resolve(new Response(JSON.stringify({error:'Standings changed.'}),{status:409}))
      : fetch(url,opts);
  });
  rows[0].score=1200;
  await board.getByRole('button',{name:'Load more'}).click();
  await expect(list.locator('.ranking-more')).toHaveCount(0);
  await expect(list.locator('.ranking-score').first()).toHaveText('1,200');
  await expect(list.locator('.ranking-row[data-rank]')).toHaveCount(27);
  await expect(list.locator('.ranking-self')).toHaveCount(1);
  await expect(list.locator('.ranking-self .rank-number')).toHaveCount(0);
  await expect(list.locator('.pending-chip')).toHaveCount(28);
  await expect(list.locator('.ranking-self .pending-chip')).toContainText('+1,490');
  await expect(list.locator('[data-rank="27"] .pending-chip')).toContainText('+260');
  await expect(list.getByRole('button',{name:'Open profile for Reviewer27 A.'})).toHaveCount(1);
  expect(calls).toHaveLength(3);
  if(isMobile)await board.getByRole('button',{name:'Close',exact:true}).tap();
  await panel.getByLabel('Leaderboard period').selectOption('past');
  await expect(panel.locator('.ranking-row')).toHaveCount(4);
  await expect(panel.locator('.ranking-self,.ranking-more,.pending-chip')).toHaveCount(0);
  expect(calls.at(-1).after).toBeUndefined();
  await checkLayout(page);
});

test('admin chip controls show pending estimates for everyone and stay local to the admin view',async({page,isMobile})=>{
  const study={...webStudy,id:'derm1m-review',name:'Derm1M Review'};
  await page.addInitScript(({profile,study})=>Object.assign(window.fakeFirebase,{
    profile,projects:[study],signedIn:true,initialSession:true,admin:true,
  }),{profile,study});
  const leaders=['Avery','Brooke','Cameron','Drew','Elena'].map((firstName,i)=>({
    firstName,lastName:['Richardson','Walker','Anderson-Brown','Foster','Martinez'][i],
    member:'id-'+i,you:i===1,rank:i+1,score:23450-i*1230,pending:[1490,0,13760,930,1510][i],
    accuracy:{matches:100-i,total:100},online:i<2,
  }));
  const leaderboard={id:'winter',leaders,endDate:'2027-01-31',pointsPerPhoto:10,prize:'Dermatology Surprise Gift Box',
    sameTierPenalty:100,breakdown:{earned:22420,lost:200}};
  const calls=[];
  await page.route('https://dermlab-review-11533392174.us-central1.run.app/review',route=>{
    const req=route.request();
    const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,content-type'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    const input=req.postDataJSON();
    expect(input.admin).toBe(true);
    if(input.action==='progress')return route.fulfill({headers,json:{personal:{count:0},resolved:3,released:{size:10,count:1},all:{size:20,count:2},live:{alerts:[]}}});
    calls.push(input.action);
    return route.fulfill({headers,json:{leaderboard}});
  });
  await page.goto('/account/?view=admin#project/derm1m-review');
  const panel=page.locator('.contest>.contest-content');
  const modal=page.locator('.contest-modal');
  const select=container=>container.locator('.chip-settings summary');
  await expect(panel.locator('.pending-chip:visible')).toHaveCount(isMobile?3:5);
  await expect(panel.locator('.ranking-name').first()).toContainText('Avery Richardson');
  await expect(panel.locator('.ranking-name').nth(2)).toContainText('Cameron Anderson-Brown');
  expect(await panel.locator('.admin-ranked').first().evaluate(row=>
    row.querySelector('.ranking-extras').getBoundingClientRect().top >= row.querySelector('.ranking-name').getBoundingClientRect().bottom)).toBe(true);
  const pending=panel.locator('.pending-chip').first();
  await expect(pending).toContainText('+1,490');
  await expect(panel.locator('.pending-chip').nth(1)).toContainText('+0');
  await settleBoard(page);
  if(isMobile)await pending.tap();else await pending.hover();
  await expect(panel.locator('.point-explanation')).toContainText('Only validated points count toward rank');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await select(panel).click();
  await expect(panel.locator('.chip-options')).toBeVisible();
  await panel.getByRole('button',{name:'Hide all'}).click();
  await expect(panel.locator('.pending-chip,.ranking-online,.accuracy-chip,.ranking-gift,.point-change,.you-chip,.leader-crown,.ranking-cup')).toHaveCount(0);
  await expect(panel.locator('.rank-number')).toHaveText(['1','2','3','4','5']);
  await expect(panel.locator('.ranking-score').first()).toHaveText('23,450');
  await panel.getByLabel('Pending points',{exact:true}).check();
  await expect(panel.locator('.pending-chip')).toHaveCount(5);
  await page.keyboard.press('Escape');
  await expect(panel.locator('.chip-options')).toBeHidden();
  if(isMobile)await panel.locator('.contest-expand').tap();
  const board=isMobile?modal:panel;
  await expect(board.locator('.pending-chip')).toHaveCount(5);
  await select(board).click();
  await expect(board.getByLabel('Accuracy',{exact:true})).not.toBeChecked();
  await expect(board.getByLabel('Pending points',{exact:true})).toBeChecked();
  await board.getByRole('button',{name:'Show all'}).click();
  await expect(board.locator('.ranking-online')).toHaveCount(2);
  await expect(board.locator('.you-chip')).toHaveCount(1);
  await expect(board.locator('.accuracy-chip')).toHaveCount(5);
  await board.getByLabel('My points earned').uncheck();
  await expect(board.locator('.earned')).toHaveCount(0);
  await expect(board.locator('.deducted')).toHaveCount(1);
  await board.getByLabel('Pending points',{exact:true}).uncheck();
  await page.keyboard.press('Escape');
  if(isMobile)await modal.getByRole('button',{name:'Close',exact:true}).tap();
  await expect(panel.locator('.pending-chip')).toHaveCount(0);
  await expect(panel.locator('.accuracy-chip')).toHaveCount(5);
  expect(calls).toEqual(['leaderboard']);
  await page.reload();
  await expect(panel.locator('.accuracy-chip')).toHaveCount(5);
  await expect(panel.locator('.pending-chip,.earned')).toHaveCount(0);
  await select(panel).click();
  await panel.getByRole('button',{name:'Show all'}).click();
  await select(panel).click();
  await expect(panel.locator('.pending-chip')).toHaveCount(5);
  await expect(panel.locator('.point-change')).toHaveCount(2);
  expect(await panel.locator('.ranking-list').evaluate(el=>el.scrollWidth===el.clientWidth)).toBe(true);
  await checkLayout(page);
  expect(calls).toEqual(['leaderboard','leaderboard']);
});

test('a viewer outside the first 25 sees the gap and only their local standings in the expanded list',async({page,isMobile})=>{
  const study={...webStudy,id:'derm1m-review',name:'Derm1M Review'};
  const path='projects/'+study.id+'/applications/sample';
  await page.addInitScript(({profile,study,path})=>Object.assign(window.fakeFirebase,{
    signedIn:true,initialSession:true,profile,projects:[study],records:{[path]:{status:'accepted',qualification:profile.qualification}},
  }),{profile,study,path});
  const row=rank=>({rank,firstName:'Sample'+rank,lastName:'A.',score:900-rank*10,you:rank===42});
  const leaderboard={leaders:Array.from({length:25},(_,i)=>row(i+1)),nearby:[40,41,42,43,44].map(row),
    pointsPerPhoto:10,personal:{score:480,pending:70},endDate:'2027-01-31',prize:'Dermatology Surprise Gift Box'};
  await page.route('https://dermlab-review-11533392174.us-central1.run.app/review',route=>{
    const req=route.request();
    const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,content-type'};
    if (req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    if (req.postDataJSON().action==='contributions')return route.fulfill({headers,json:{personal:{count:55},tutorialAvailable:true}});
    return route.fulfill({headers,json:{leaderboard}});
  });
  await page.goto('/account/#project/derm1m-review');
  const preview=page.locator('.contest>.contest-content');
  if(isMobile){
    await expect(preview.locator('.ranking-row:visible')).toHaveCount(3);
    await expect(preview.locator('.ranking-gap')).toBeHidden();
    await expect(preview.locator('.compact-own .you-chip')).toBeVisible();
    await preview.getByRole('button',{name:'View top 25'}).tap();
  }
  const board=isMobile?page.getByRole('dialog',{name:'Top 25 reviewers'}):preview;
  await expect(board.locator('.ranking-row:visible')).toHaveCount(30);
  await expect(board.locator('.ranking-row:nth-child(25) + .ranking-gap')).toHaveText('…');
  await expect(board.locator('.ranking-gap ~ .ranking-row .rank-number')).toHaveText(['40','41','42','43','44']);
  await expect(board.locator('.ranking-self')).toHaveCount(1);
  await expect(board.locator('.ranking-self .rank-number')).toHaveText('42');
  await expect(board.locator('.ranking-self .you-chip')).toBeVisible();
  await expect(board.locator('.ranking-self .pending-chip')).toHaveText(/\+70/);
  await expect(board.locator('.private-points:visible')).toHaveCount(0);
  await checkLayout(page);
});

test('admin progress handles empty, fully resolved and rolling deployments without presenting one batch as the total', async ({page})=>{
  const study={...webStudy,id:'derm1m-review',name:'Derm1M Review'};
  await page.addInitScript(({profile,study})=>Object.assign(window.fakeFirebase,{
    admin:true,initialSession:true,signedIn:true,profile,projects:[study],
  }),{profile,study});
  let data={batch:'01',size:1614,resolved:0};
  await page.route('https://dermlab-review-11533392174.us-central1.run.app/review',route=>{
    const req=route.request();
    const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,content-type'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    const input=req.postDataJSON();
    if(input.action==='leaderboard')return route.fulfill({headers,json:{leaderboard:null}});
    expect(input).toMatchObject({admin:true,action:'progress',allReleased:true});
    return route.fulfill({headers,json:{personal:{count:0},...data}});
  });
  await page.goto('/projects/derm1m-review/?view=admin');
  const summary=page.locator('.batch-progress');
  await expect(summary).toHaveText('Updating overall progress…');
  await expect(summary.locator('.stage-bar')).toHaveCount(0);
  data={released:{size:0,count:0},all:{size:3240,count:2},queues:[0,0,0,0,0],live:{alerts:[]}};
  await page.reload();
  await expect(summary).toContainText('No photos released yet');
  await expect(summary.locator('.stage-bar')).toHaveCount(1);
  await expect(summary).toContainText('0 of 3,240 resolved');
  await expect(summary.locator('.stage-bar .stage-unreleased')).toHaveAttribute('title','Unreleased · 3,240 (100%)');
  data={released:{size:3,count:1},all:{size:423016,count:256},queues:[1,1,0,0,1],live:{alerts:[]}};
  await page.reload();
  await expect(summary.locator('.stage-key td:nth-child(3)')).toHaveText(['33.34%','33.33%','0%','0%','33.33%','—']);
  await expect(summary.locator('.stage-key td:nth-child(4)')).toHaveText(['0.0003%','0.0002%','0%','0%','0.0002%','99.9993%']);
  await checkLayout(page);
  data={released:{size:3240,count:2},all:{size:3240,count:2},queues:[3240,0,0,0,0],live:{alerts:['ready']},canRelease:false};
  await page.reload();
  await expect(summary.locator('strong')).toHaveText(['100%','100%']);
  await expect(summary).toContainText('3,240 of 3,240 resolved');
  await expect(summary).toContainText('0 left');
  await expect(page.locator('.release-alerts')).toHaveText('All photos resolved');
  await checkLayout(page);
});

test('admins can filter the complete member roster by onboarding, reviews or a connecting flow', async ({page}) => {
  const people = ['Ada','Ben','Chen','Devi','Evan'].map((firstName,i) => ({
    id:'flow-'+i,firstName,lastName:'Example',role:['medical','resident','resident','attending','medical'][i],
    onboarded:i<3,reviewed:i===0||i===1||i===3,inUS:[true,false,true,null,false][i],
  }));
  const records = Object.fromEntries(people.map(p=>['projects/signed/applications/'+p.id,{...applicant,status:'accepted'}]));
  let firstPage = true;
  await page.route('https://dermlab-review-11533392174.us-central1.run.app/project-members',async route=>{
    const req=route.request();
    const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,content-type'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    expect(req.headers().authorization).toBe('Bearer synthetic-test-only');
    const input=req.postDataJSON();
    expect(input.project).toBe('signed');
    if(input.member) return route.fulfill({headers,json:people.find(p=>p.id===input.member)});
    if(input.after && firstPage) {
      firstPage=false;
      return route.abort('connectionreset');
    }
    return route.fulfill({headers,json:{tracking:true,members:input.after?people.slice(2):people.slice(0,2),next:input.after?null:'flow-1'}});
  });
  await signIn(page,{profile,projects:[signedStudy],admin:true,records});
  await page.locator('#admin-view').click();
  await page.locator('#project-list summary').click();
  await page.getByRole('button',{name:'View members',exact:true}).click();
  const dialog = page.locator('#members-dialog');
  const flow = dialog.getByRole('region',{name:'Onboarding and reviews'});
  const rows = dialog.locator('.member-row strong');
  await expect(dialog).toContainText('Could not load members.');
  await expect(flow).toBeHidden();
  await dialog.getByRole('button',{name:'Try again'}).click();
  await expect(flow).toBeVisible();
  await expect(rows).toHaveCount(5);
  await expect(dialog.locator('.member-email-open')).toBeHidden();
  const top = flow.locator('.flow-steps').first();
  const area = dialog.getByLabel('Filter by location');
  await area.selectOption({label:'US'});
  await expect(rows).toHaveText(['Ada Example','Chen Example']);
  await expect(top.locator('b')).toHaveText(['2','2','1']);
  await area.selectOption({label:'Non-US'});
  await expect(rows).toHaveText(['Ben Example','Evan Example']);
  await expect(top.locator('b')).toHaveText(['2','1','1']);
  await dialog.getByLabel('Filter by user type').selectOption('resident');
  await expect(rows).toHaveText(['Ben Example']);
  await expect(top.locator('b')).toHaveText(['1','1','1']);
  await dialog.getByRole('button',{name:'View profile for Ben Example'}).click();
  await expect(dialog.locator('#member-name')).toHaveText('Ben Example');
  await dialog.getByRole('button',{name:'← Members'}).click();
  await expect(area).toHaveValue('non-us');
  await dialog.getByLabel('Filter by user type').selectOption('');
  await area.selectOption({label:'Unknown'});
  await expect(rows).toHaveText(['Devi Example']);
  await area.selectOption('');
  await expect(top.locator('b')).toHaveText(['5','3','3']);
  await expect(flow.locator('svg path')).toHaveCount(6);
  const type = dialog.getByLabel('Filter by user type');
  await type.selectOption({label:'Resident physician'});
  await expect(top.locator('b')).toHaveText(['2','2','1']);
  await expect(rows).toHaveText(['Ben Example','Chen Example']);
  await expect(dialog.locator('.member-count')).toHaveText('2 of 5');
  await flow.getByRole('button',{name:'Onboarded · No reviews (1)'}).press('Enter');
  await expect(rows).toHaveText(['Chen Example']);
  await type.selectOption({label:'Attending physician'});
  await expect(top.locator('b')).toHaveText(['1','0','1']);
  await expect(rows).toHaveCount(0);
  await expect(flow.locator('.flow-selected')).toHaveText('Onboarded · No reviews · 0');
  await flow.getByRole('button',{name:'Show all'}).click();
  await expect(rows).toHaveText(['Devi Example']);
  await type.selectOption({label:'Medical student'});
  await expect(top.locator('b')).toHaveText(['2','1','1']);
  await dialog.getByRole('searchbox').fill('Evan');
  await expect(rows).toHaveText(['Evan Example']);
  await dialog.getByRole('searchbox').fill('');
  await type.selectOption('');
  await expect(top.locator('b')).toHaveText(['5','3','3']);
  await top.getByRole('button',{name:'Onboarding complete (3)'}).click();
  await expect(rows).toHaveText(['Ada Example','Ben Example','Chen Example']);
  await top.getByRole('button',{name:'Started reviewing (3)'}).click();
  await expect(rows).toHaveText(['Ada Example','Ben Example','Devi Example']);
  const trained = flow.getByRole('button',{name:'Onboarded · No reviews (1)'});
  await trained.press('Enter');
  await expect(rows).toHaveText(['Chen Example']);
  await dialog.getByRole('button',{name:'View profile for Chen Example'}).click();
  await expect(dialog.locator('#member-name')).toHaveText('Chen Example');
  await expect(dialog.getByRole('button',{name:'Activity history'})).toHaveCount(0);
  await dialog.getByRole('button',{name:'← Members'}).click();
  await expect(trained).toHaveAttribute('aria-pressed','true');
  await expect(rows).toHaveText(['Chen Example']);
  await flow.getByRole('button',{name:'Show all'}).click();
  await expect(rows).toHaveCount(5);
  await flow.getByRole('button',{name:'No reviews yet (2)'}).click();
  await expect(rows).toHaveText(['Chen Example','Evan Example']);
  await dialog.getByRole('searchbox').fill('Evan');
  await expect(rows).toHaveText(['Evan Example']);
  expect(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth)).toBe(true);
  await page.evaluate(()=>{window.fakeFirebase.admin=false;window.refreshRole()});
  await expect(dialog).toBeHidden();
  await expect(dialog).toBeEmpty();
  expect((await readState(page)).writes).toHaveLength(0);
});

test('email selected members from a Sankey group with a separate preview and confirmation', async ({page})=>{
  const people = ['Avery','Brooke','Cameron','Drew','Elena','Finn'].map((firstName,i)=>({
    id:'example-'+i, firstName, lastName:'Example', institution:i===4?'East':'West',
    role:i===2?'resident':'medical', onboarded:i!==1, reviewed:i===3, inUS:true,
  }));
  const requests=[];
  let drop=true;
  await page.route('https://dermlab-review-11533392174.us-central1.run.app/project-members',async route=>{
    const req=route.request();
    const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,content-type'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    const input=req.postDataJSON();
    expect(req.headers().authorization).toBe('Bearer synthetic-test-only');
    if(!input.action) return route.fulfill({headers,json:input.after?
      {tracking:true,members:people.slice(3)}:{tracking:true,canEmailMembers:true,members:people.slice(0,3),next:'example-2'}});
    requests.push(input);
    if(input.action==='sendMemberEmail' && drop) {
      drop=false;
      return route.abort('connectionreset');
    }
    const model={subject:input.subject,title:input.subject,intro:input.body,action:'Go to project',
      instructions:'Sign in with the account you used to join the project.',
      footer:'You received this update because you’re a member of this DermLab project.'};
    return route.fulfill({headers,json:{model,total:input.accounts.length,preview:'a'.repeat(64),available:1,
      queued:input.action==='sendMemberEmail'}});
  });
  await signIn(page,{profile,projects:[signedStudy],admin:true});
  await page.locator('#admin-view').click();
  await page.locator('#project-list summary').click();
  await page.getByRole('button',{name:'View members',exact:true}).click();
  const dialog=page.locator('#members-dialog');
  const button=name=>dialog.getByRole('button',{name,exact:true});
  const layout=async()=>expect(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth)).toBe(true);
  await expect(button('Email all members (6)')).toBeVisible();
  await button('Onboarded · No reviews (4)').press('Enter');
  await dialog.getByLabel('Filter by user type').selectOption('medical');
  await dialog.getByRole('searchbox').fill('West');
  const email=button('Email selected members (2)');
  await layout();
  await email.click();
  await dialog.locator('summary').click();
  await expect(dialog.locator('.member-email li')).toHaveText(['Avery Example','Finn Example']);
  await button('Cancel').click();
  await email.click();
  const subject=dialog.getByLabel('Subject',{exact:true});
  const body=dialog.getByLabel('Message',{exact:true});
  const preview=button('Preview email');
  await preview.click();
  await expect(subject).toBeFocused();
  await subject.fill('Ready for your first review?');
  await preview.click();
  await expect(body).toBeFocused();
  await body.fill('Hi everyone,\n\nYou’ve finished the tutorial. Try your first five photos this week.');
  await expect(dialog.locator('.member-email-status')).toBeEmpty();
  await layout();
  expect(requests).toEqual([]);
  await preview.click();
  const send=button('Send to 2 members');
  await expect(send).toBeVisible();
  await expect(dialog.locator('.member-email-proof')).toContainText('Go to project');
  await expect(dialog.locator('.member-email-status')).toContainText('1 may wait');
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({action:'previewMemberEmail',project:'signed',accounts:['example-0','example-5'],
    group:{onboarded:true,reviewed:false}});
  await layout();
  await button('Edit message').click();
  await body.fill('Revised message\n<img src=x>');
  await preview.click();
  await expect(dialog.locator('.member-email-proof')).toContainText('<img src=x>');
  await expect(dialog.locator('.member-email-proof img')).toHaveCount(0);
  expect(requests.map(r=>r.action)).toEqual(['previewMemberEmail','previewMemberEmail']);
  await page.evaluate(()=>{
    const fetch=window.fetch;
    window.fetch=(url,opts)=>{
      if(String(url).endsWith('/project-members') && JSON.parse(opts.body).action==='sendMemberEmail') {
        window.fetch=fetch;
        return Promise.resolve(Response.json({error:'This group has changed. Refresh the members list.'},{status:409}));
      }
      return fetch(url,opts);
    };
  });
  await send.click();
  await expect(dialog.locator('.member-email-status')).toContainText('This group has changed');
  await expect(body).toHaveValue('Revised message\n<img src=x>');
  await expect(send).toBeHidden();
  await preview.click();
  await send.click();
  await button('Retry confirmation').click();
  await expect(dialog.getByRole('heading',{name:'Email queued'})).toBeVisible();
  expect(requests.at(-1)).toEqual({...requests.at(-3),action:'sendMemberEmail',confirm:'a'.repeat(64)});
  expect(requests.at(-1)).toEqual(requests.at(-2));
  await button('Back to members').click();
  await expect(email).toBeVisible();
  await dialog.getByRole('searchbox').fill('nobody');
  await expect(dialog.locator('.member-email-open')).toBeHidden();
  await dialog.getByRole('searchbox').fill('');
  await button('Email selected members (3)').click();
  await page.evaluate(()=>{window.fakeFirebase.admin=false;window.refreshRole()});
  await expect(dialog).toBeEmpty();
  expect((await readState(page)).writes).toHaveLength(0);
});

test('excluded viewers see their own unnumbered comparison without displacing the top three or top 25', async ({page,isMobile})=>{
  const study = {...webStudy,id:'derm1m-review',name:'Derm1M Review'};
  const path = 'projects/'+study.id+'/applications/sample';
  await page.addInitScript(({profile,study,path})=>Object.assign(window.fakeFirebase,{
    signedIn:true,initialSession:true,profile,projects:[study],records:{[path]:{status:'accepted',qualification:profile.qualification}},
  }),{profile,study,path});
  const row = rank => ({rank,firstName:'Sample'+rank,lastName:'A.',score:900-rank*10});
  const leaderboard = {
    leaders:Array.from({length:25},(_,i)=>row(i+1)),
    comparison:{firstName:'Alex',lastName:'G.',score:885,offset:1,you:true},
    personal:{score:885,pending:70,excluded:true}, endDate:'2027-01-31',prize:'Dermatology Surprise Gift Box',
  };
  await page.route('https://dermlab-review-11533392174.us-central1.run.app/review',route=>{
    const req=route.request();
    const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,content-type'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    if(req.postDataJSON().action==='contributions')return route.fulfill({headers,json:{personal:{count:55},tutorialAvailable:true}});
    return route.fulfill({headers,json:{leaderboard}});
  });
  await page.goto('/account/#project/derm1m-review');
  const preview = page.locator('.contest>.contest-content');
  const self = preview.locator('.ranking-self');
  await expect(self.locator('.you-chip')).toBeVisible();
  await expect(self.locator('.you-chip')).toHaveText('You');
  await expect(preview.locator('.ranking-row:nth-child(2)')).toHaveClass(/ranking-comparison/);
  await expect(self.locator('.rank-number,.ranking-gift,.ranking-cup,.leader-crown')).toHaveCount(0);
  await expect(self).not.toHaveAttribute('data-rank',/.+/);
  await expect(self.locator('.ranking-score')).toHaveText('885');
  await expect(self.locator('.pending-chip')).toContainText('+70');
  await expect(preview.locator('.ranking-row[data-rank]:visible')).toHaveCount(isMobile ? 3 : 25);
  await expect(preview.locator('.ranking-row[data-rank="3"] .ranking-gift')).toBeVisible();
  await expect(preview.locator('.ranking-row[data-rank="2"] .ranking-cup')).toBeVisible();
  await expect(preview.locator('.you-chip:visible')).toHaveCount(1);
  leaderboard.nearby = [40,41,42,43].map(row);
  leaderboard.comparison.offset = 27;
  leaderboard.personal.score = leaderboard.comparison.score = 485;
  await page.reload();
  if(isMobile){
    await expect(preview.locator('.compact-own .you-chip')).toBeVisible();
    await preview.getByRole('button',{name:'View top 25'}).tap();
  }
  const board = isMobile ? page.getByRole('dialog',{name:'Top 25 reviewers'}) : preview;
  await expect(board.locator('.ranking-gap ~ .ranking-row .ranking-score')).toHaveText(['500','490','485','480','470']);
  await expect(board.locator('.ranking-self .you-chip')).toBeVisible();
  await expect(board.locator('.ranking-self .rank-number')).toHaveCount(0);
  await checkLayout(page);
});

test('the site directory opens one member’s activity on demand, filters days and actions, and clears revoked history',async({page})=>{
  const people=[
    {id:'alex',firstName:'Alex',lastName:'Lee',country:'US',state:'MD',lastActive:1720000000000},
    {id:'taylor',firstName:'Taylor',lastName:'Jones',country:'CA',lastActive:1710000000000},
  ];
  const queries=[];
  const vote={at:Date.parse('2026-12-28T18:14:08Z'),device:'iphone',source:'service',label:'Reviewed a photo',project:'derm1m-review',commented:true};
  const login={at:Date.parse('2026-12-26T02:30:01Z'),device:'computer',source:'firebase',label:'Signed in'};
  const older=[login,
    {at:login.at-60000,source:'browser',label:'Opened a project',device:'android'},
    {at:login.at-90000,source:'service',label:'Undid a review',device:'other'},
    {at:login.at-120000,source:'browser',label:'Opened the account dashboard'},
    {at:login.at-200000,source:'browser',label:'Opened a project',device:'private data'},
  ];
  await page.route('https://dermlab-review-11533392174.us-central1.run.app/site-members',async route=>{
    const req=route.request();
    const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,content-type'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    const input=req.postDataJSON();
    if(!input.activity)return route.fulfill({headers,json:input.member?people.find(p=>p.id===input.member):{members:people,next:null}});
    queries.push(input);
    const json=input.member==='taylor'||input.from ? {events:[],next:null} :
      input.after||input.activity==='signins' ? {events:input.after?older:[login],next:null} : {events:[vote],next:'next-cursor'};
    return route.fulfill({headers,json});
  });
  await signIn(page,{profile,admin:true,canBrowseSiteMembers:true,projects:[]});
  await page.locator('#admin-view').click();
  await page.locator('#site-members').click();
  const dialog=page.getByRole('dialog',{name:'All site members'});
  const button=name=>dialog.getByRole('button',{name,exact:true});
  await button('View profile for Alex Lee').click();
  await expect(button('Profile')).toHaveAttribute('aria-pressed','true');
  expect(queries).toEqual([]);
  await button('Activity history').click();
  const panel=dialog.getByRole('region',{name:'Member activity history'});
  await expect(panel).toContainText('Reviewed a photo');
  await expect(panel).toContainText('Derm1M Review · With comment · Server');
  const device=panel.locator('.history-device');
  await expect(device).toHaveText('iPhone');
  await expect(panel.locator('time')).toHaveAttribute('datetime','2026-12-28T18:14:08.000Z');
  expect(queries).toEqual([{member:'alex',activity:'all'}]);
  await button('Older →').click();
  await expect(panel).toContainText('Signed in');
  await expect(panel).not.toContainText('Reviewed a photo');
  await expect(device).toHaveText(['Computer','Android','Other','Unknown','Unknown']);
  await expect(device.first()).toHaveAttribute('title',/Laptop or desktop/);
  await expect(device.last()).toHaveAttribute('title','Device not recorded');
  await expect(panel).not.toContainText('private data');
  expect(await dialog.evaluate(n=>n.scrollWidth<=n.clientWidth)).toBe(true);
  expect(queries.at(-1)).toEqual({member:'alex',activity:'all',after:'next-cursor'});
  await button('← Newer').click();
  await expect(panel).toContainText('Reviewed a photo');
  const select=panel.getByLabel('Activity type');
  await select.selectOption('signins');
  await expect(panel).toContainText('Verified sign-in');
  await expect(device).toHaveText('Computer');
  expect(queries.at(-1)).toEqual({member:'alex',activity:'signins'});
  await panel.getByLabel('Date',{exact:true}).fill('2026-12-20');
  await expect(panel).toContainText('No matching activity.');
  const bounds=await page.evaluate(()=>({from:new Date(2026,11,20).getTime(),until:new Date(2026,11,21).getTime()}));
  expect(queries.at(-1)).toEqual({member:'alex',activity:'signins',...bounds});
  expect(await dialog.evaluate(n=>n.scrollWidth<=n.clientWidth)).toBe(true);
  await button('Clear filters').click();
  await expect(panel).toContainText('Reviewed a photo');
  await button('Profile').click();
  await expect(panel).toBeHidden();
  await expect(dialog.locator('.history-list')).toBeEmpty();
  await button('← Members').click();
  await button('View profile for Taylor Jones').click();
  await button('Activity history').click();
  await expect(panel).toContainText('No activity recorded yet.');
  expect(queries.at(-1)).toEqual({member:'taylor',activity:'all'});
  // Model a grant lost between pages before the role listener catches up.
  await page.evaluate(()=>{
    const fetch = window.fetch.bind(window);
    window.fetch = (url,opts) => String(url).endsWith('/site-members') && JSON.parse(opts.body).activity
      ? Promise.resolve(Response.json({error:'Access denied'},{status:403})) : fetch(url,opts);
  });
  await button('Refresh').click();
  await expect(page.locator('#members-dialog')).toBeEmpty();
  await checkLayout(page);
});

test('a late activity response cannot populate a different member’s profile', async({page})=>{
  const people=[{id:'first',firstName:'Alex'},{id:'second',firstName:'Casey'}];
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  let requested=false;
  await page.route('https://dermlab-review-11533392174.us-central1.run.app/site-members',async route=>{
    const req=route.request();
    const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,content-type'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    const input=req.postDataJSON();
    if(!input.activity)return route.fulfill({headers,json:input.member?people.find(p=>p.id===input.member):{members:people,next:null}});
    if(input.member==='first'){requested=true;await gate}
    return route.fulfill({headers,json:{events:[{at:123456,source:'browser',label:input.member==='first'?'Old entry':'New entry'}],next:null}});
  });
  await signIn(page,{profile,admin:true,canBrowseSiteMembers:true,projects:[]});
  await page.locator('#admin-view').click();
  await page.locator('#site-members').click();
  const dialog=page.getByRole('dialog',{name:'All site members'});
  const click=name=>dialog.getByRole('button',{name,exact:true}).click();
  await click('View profile for Alex');
  await click('Activity history');
  await expect.poll(()=>requested).toBe(true);
  await click('← Members');
  await click('View profile for Casey');
  await click('Activity history');
  await expect(dialog).toContainText('New entry');
  release();
  await expect(dialog).not.toContainText('Old entry');
  await update(page,{canBrowseSiteMembers:false});
  await page.evaluate(()=>window.refreshRole());
  await expect(page.locator('#members-dialog')).toBeEmpty();
});

test('project moderation previews changes, cancels safely, removes separately and invalidates only after confirmation',async({page})=>{
  let status='accepted', ticket;
  const calls=await mockDirectory(page, input=>{
    expect(input.member).toBe('sam');
    if(input.action==='memberPreview') return {status,preview:'snapshot',total:12};
    if(input.action==='advanceInvalidation') {
      expect(input.requestId).toBe(ticket);
      return {requestId:ticket,step:input.step+1,total:12,invalidated:input.step?12:10,reopened:4,detached:1,finished:!!input.step};
    }
    expect(input.reason).toBe('Synthetic test');
    expect(input.preview).toBe('snapshot');
    if(input.action==='removeMember') {
      status='revoked';
      return {removed:true};
    }
    expect(input.action).toBe('startInvalidation');
    ticket=input.requestId;
    return {requestId:ticket,step:0,total:12,invalidated:0,finished:false};
  });
  const records={'projects/signed/applications/sam':{...applicant,status:'accepted'}};
  await signIn(page,{profile,projects:[signedStudy],admin:true,canModerateMembers:true,canBrowseSiteMembers:true,records});
  await page.locator('#admin-view').click();
  await page.locator('#project-list summary').click();
  await page.getByRole('button',{name:'View members',exact:true}).click();
  const dialog=page.locator('#members-dialog');
  await dialog.getByRole('button',{name:'View profile for Sam Patel'}).click();
  const control=label=>dialog.getByRole('button',{name:label,exact:true});
  const reason=dialog.getByLabel('Reason for the audit log');
  await control('Activity history').click();
  await expect(dialog.locator('.member-actions')).toBeHidden();
  await control('Profile').click();
  await control('Invalidate votes').click();
  await expect(dialog).toContainText('Invalidate 12 votes by Sam Patel?');
  await expect(control('Invalidate 12 votes')).toBeDisabled();
  await reason.fill('  ');
  await expect(control('Invalidate 12 votes')).toBeDisabled();
  await expect(dialog).toContainText('Their access stays the same.');
  await expect(dialog.locator('.member-actions')).toBeVisible();
  await checkLayout(page);
  await control('Cancel').click();
  expect(calls.filter(c=>c.action)).toHaveLength(1);
  await control('Remove from project').click();
  await expect(dialog).toContainText('Remove Sam Patel?');
  await expect(dialog).toContainText('existing votes will stay intact');
  await expect(control('Confirm removal')).toBeDisabled();
  await reason.fill('Synthetic test');
  await control('Confirm removal').click();
  await expect(dialog).toContainText('Removed from Members study.');
  await expect(control('Remove from project')).toHaveCount(0);
  expect(calls.at(-1).action).toBe('removeMember');
  await control('Invalidate votes').click();
  await expect(dialog).toContainText('They’ll stay removed.');
  await reason.fill('Synthetic test');
  await control('Invalidate 12 votes').click();
  await expect(dialog).toContainText('12 votes invalidated. 4 photos reopened.');
  expect(calls.filter(c=>c.action==='advanceInvalidation').map(c=>c.step)).toEqual([0,1]);
  expect((await readState(page)).writes).toEqual([]);
  await update(page,{canModerateMembers:false});
  await page.evaluate(()=>window.refreshRole());
  await expect(dialog).toBeHidden();
  await expect(dialog).toBeEmpty();
});

test('project moderation can resume a confirmed correction from revoked applications and shows when no votes remain',async({page})=>{
  let finished=false;
  const calls=await mockDirectory(page,input=>{
    if (input.action==='memberPreview') return finished?{status:'revoked',total:0}:
      {status:'revoked',job:{requestId:'old',step:1,total:11,invalidated:10,finished:false}};
    expect(input).toEqual({project:'signed',member:'sam',action:'advanceInvalidation',requestId:'old',step:1});
    finished=true;
    return {requestId:'old',step:2,total:11,invalidated:11,reopened:1,detached:0,finished:true};
  });
  await adminQueue(page,{'projects/signed/applications/sam':{...applicant,status:'revoked'}},{canModerateMembers:true});
  await choose(page,'Revoked');
  await reviewDialog(page).locator('summary').click();
  await choose(page,'Manage votes');
  const dialog=page.locator('#members-dialog');
  await dialog.getByText('Invalidate votes',{exact:true}).click();
  await expect(dialog).toContainText('10 of 11 votes by Sam Patel');
  await dialog.getByText('Resume invalidation').click();
  await expect(dialog).toContainText('11 votes invalidated. 1 photo reopened.');
  await dialog.getByText('Invalidate votes',{exact:true}).click();
  await expect(dialog).toContainText('Sam Patel has no active votes');
  expect(calls.filter(c=>c.action==='startInvalidation')).toHaveLength(0);
  await checkLayout(page);
});

test('project admins set private review tiers, change visibility and return to defaults without moderation grants',async({page})=>{
  let saved={tiers:null,visible:false,revision:'original'};
  const calls=await mockDirectory(page,input=>{
    expect(input.action).toBe('setTierAccess');
    expect(input.member).toBe('sam');
    expect(input.revision).toBe(saved.revision);
    saved={tiers:input.tiers,visible:input.visible,revision:saved.revision+'-next'};
    return saved;
  },()=>({tierAccess:saved}));
  const records={'projects/signed/applications/sam':{...applicant,status:'accepted'}};
  await signIn(page,{profile,projects:[signedStudy],admin:true,records});
  await page.locator('#admin-view').click();
  await page.locator('#project-list summary').click();
  await page.getByRole('button',{name:'View members',exact:true}).click();
  const dialog=page.locator('#members-dialog');
  await dialog.getByRole('button',{name:'View profile for Sam Patel'}).click();
  const card=dialog.getByRole('region',{name:'Review tiers'});
  const click=name=>card.getByRole('button',{name,exact:true}).click();
  const save=card.getByRole('button',{name:'Save tiers'});
  const visible=card.getByRole('switch',{name:'Show tiers to member'});
  await expect(card).toContainText('Project defaults');
  await expect(dialog.locator('.member-actions')).toHaveCount(0);
  await click('Edit tiers');
  await expect(save).toBeDisabled();
  await expect(visible).not.toBeChecked();
  await click('Tier 1');
  await click('Tier 3');
  await expect(card.locator('[aria-pressed=true]')).toHaveText(['Tier 1','Tier 3']);
  await expect(card).not.toContainText('Tier 4');
  expect(await dialog.evaluate(n=>n.scrollWidth<=n.clientWidth)).toBe(true);
  await save.click();
  await expect(card).toContainText('Tier 1 + Tier 3 · Hidden from member');
  expect(calls.at(-1)).toEqual({project:'signed',member:'sam',action:'setTierAccess',
    revision:'original',tiers:[1,3],visible:false});
  await click('Edit tiers');
  await expect(visible).not.toBeChecked();
  await expect(save).toBeDisabled();
  await visible.click();
  await click('Tier 3');
  await save.click();
  await expect(card).toContainText('Tier 1 · Visible to member');
  expect(saved.visible).toBe(true);
  await click('Edit tiers');
  await click('Tier 2');
  await click('Cancel');
  await expect(card).toContainText('Tier 1 · Visible to member');
  await click('Edit tiers');
  await click('Restore defaults');
  await expect(card).toContainText('Project defaults restored');
  expect(saved).toMatchObject({tiers:null,visible:false});
  await click('Edit tiers');
  await expect(visible).not.toBeChecked();
  await page.evaluate(()=>{
    const fetch=window.fetch.bind(window);
    window.fetch=(url,opts)=>String(url).endsWith('/project-members') && JSON.parse(opts.body).action==='setTierAccess'
      ? Promise.resolve(Response.json({error:'Changed'},{status:409})) : fetch(url,opts);
  });
  await click('Tier 2');
  await save.click();
  await expect(card).toContainText('Settings changed');
  await click('Refresh profile');
  await expect(card).toContainText('Project defaults');
  await checkLayout(page);
});

test('a member sees assigned tiers only when published for them',async({page})=>{
  const study={...webStudy,id:'derm1m-review',name:'Derm1M Review'};
  const path='projects/'+study.id+'/applications/sample';
  await page.addInitScript(({profile,study,path})=>Object.assign(window.fakeFirebase,{
    signedIn:true,initialSession:true,profile,projects:[study],records:{[path]:{status:'accepted',qualification:profile.qualification}},
  }),{profile,study,path});
  let visible=false;
  await page.route('https://dermlab-review-11533392174.us-central1.run.app/review',route=>{
    const req=route.request();
    const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,content-type'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    if(req.postDataJSON().action==='contributions')return route.fulfill({headers,json:{
      personal:{count:9,yes:7,no:1,unsure:1},completionPercent:2.191,
      ...(visible?{assignedTiers:[1,3]}:{}),
    }});
    return route.fulfill({headers,json:{leaderboard:null}});
  });
  await page.goto('/account/#project/derm1m-review');
  const panel=page.locator('.joined-project.screening-panel');
  await expect(panel.locator('.personal-counts strong').first()).toHaveText('9');
  await expect(panel).not.toContainText(/tier|override|assigned/i);
  visible=true;
  await page.reload();
  await expect(panel).toContainText('Your review assignment · Tier 1 + Tier 3');
  await expect(page.locator('.member-tiers')).toHaveCount(0);
  await checkLayout(page);
  visible=false;
  await page.reload();
  await expect(panel.locator('.personal-counts strong').first()).toHaveText('9');
  await expect(panel).not.toContainText(/tier|override|assigned/i);
});

const feedbackURL='https://dermlab-review-11533392174.us-central1.run.app/review';
const privateHeaders={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,content-type'};
async function mockFeedback(page,shared,requests) {
  await page.route(feedbackURL,async route=>{
    const req=route.request(),headers=privateHeaders;
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    expect(req.headers().authorization).toBe('Bearer synthetic-test-only');
    const input=req.postDataJSON();
    const json=data=>route.fulfill({json:data,headers});
    if(input.action==='contributions')return json({personal:{count:108,yes:87,no:18,unsure:3},completionPercent:2.191,
      ...(shared()?{feedbackAvailable:true}:{})});
    if(!input.action.startsWith('feedback'))return json({leaderboard:null});
    requests.push(input);
    if(input.admin) expect(input.member).toBe('sam');
    else expect(input.member).toBeUndefined();
    expect(input.task).toBe('relevance');
    if(input.action==='feedbackImage')return route.fulfill({headers,contentType:'image/webp',body:Buffer.from(tinyImage,'base64')});
    if(input.action==='feedbackCheck')return json({current:shared()});
    expect(input.action).toBe('feedback');
    const row = {vote:'one',revision:'first',answer:'no',sameTier:'yes',higherTier:false,final:'yes',at:Date.UTC(2026,11,28,15)};
    if(!input.admin) {
      expect(input.filter).toBe('sameTier');
      // Include an old response where a later tier reversed the decision.
      if(!input.after)return json({rows:[{...row,final:'no',higherTier:true}],next:'one'});
      return json({rows:[{vote:'two',revision:'second',answer:'yes',final:'no',sameTier:'no',
        scope:'tier',at:Date.UTC(2026,11,25,18)}],next:null});
    }
    if(input.admin) row.path=['no','yes','yes','yes'].map((answer,i)=>({tier:1,answer,selected:i===0,
      ...(i===3?{final:'yes'}:{})}));
    if(input.filter==='all' && input.sort==='oldest') {
      const earlier={vote:'two',revision:'second',answer:'yes',final:'no',sameTier:null,higherTier:true,at:Date.UTC(2026,11,25,18)};
      return json(input.after==='two'?{rows:[row],next:null}:{rows:[earlier],next:'two'});
    }
    if(input.filter==='sameTier') {
      const offset=input.after==='same-11'?12:0;
      return json({rows:Array.from({length:offset?3:12},(_,i)=>({...row,vote:'same-'+(offset+i),
        at:row.at-60000*(offset+i)})),next:offset?null:'same-11'});
    }
    if(input.admin && ['photos','yes','no','unsure'].includes(input.filter)) {
      const result = (vote,answer,final,path)=>({vote,revision:vote+'-revision',answer,final,path,at:row.at});
      const rows=[
        result('waiting','no',null,[{tier:1,answer:'no',selected:true}]),
        result('agreement','yes','yes',[{tier:1,answer:'yes',selected:true},{tier:1,answer:'yes',final:'yes'}]),
        result('unsure','unsure','no',[{tier:1,answer:'unsure',selected:true},{tier:1,answer:'yes'},
          {tier:1,answer:'yes',final:'yes'},{tier:2,answer:'no'},{tier:3,answer:'no',final:'no'}]),
      ];
      return json({rows:rows.filter(r=>input.filter==='photos'||r.answer===input.filter),next:null});
    }
    if(input.filter==='higherTier')return json({rows:[],next:null});
    if(input.after==='one')return json({rows:[{vote:'two',revision:'second',answer:'yes',final:'no',sameTier:null,
      higherTier:true,at:Date.UTC(2026,11,25,18)}],next:null});
    return json({rows:[row],next:input.filter==='all'?'one':null});
  });
}

test('online filter refreshes across membership pages and the operator shares finalized feedback per member',async({page})=>{
  const requests=[];
  let settings={visible:false,revision:'original',tasks:[{id:'relevance',name:'Dermatology screening'}]};
  const updates=await mockDirectory(page,input=>{
    expect(input.action).toBe('setFeedbackAccess');
    expect(input.revision).toBe(settings.revision);
    settings={...settings,visible:input.visible,revision:settings.revision+'-next'};
    return settings;
  },()=>({feedbackAccess:settings,tierAccess:{tiers:null,visible:false,revision:'other'},online:true,lastActive:Date.now()}));
  await mockFeedback(page,()=>settings.visible,requests);
  let online='sam';
  await page.route('https://dermlab-review-11533392174.us-central1.run.app/site-members',route=>{
    const req=route.request(),headers=privateHeaders;
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    expect(req.postDataJSON()).toEqual({presence:true});
    return route.fulfill({headers,json:{online:[{id:online,lastActive:Date.now()}],next:null}});
  });
  const records=Object.fromEntries(['sam','mel'].map(id=>['projects/signed/applications/'+id,{...applicant,status:'accepted'}]));
  await signIn(page,{profile,projects:[signedStudy],admin:true,canBrowseSiteMembers:true,records});
  await page.locator('#admin-view').click();
  await page.locator('#project-list summary').click();
  await page.getByRole('button',{name:'View members',exact:true}).click();
  const dialog=page.locator('#members-dialog');
  const rows=dialog.locator('.member-row');
  await expect(rows).toHaveCount(2);
  const poll=()=>page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await poll();
  const count=dialog.getByRole('button',{name:'1 online'});
  await expect(count).toBeVisible();
  await expect(rows.first().locator('.online-badge')).toBeVisible();
  await count.click();
  await expect(rows).toHaveCount(1);
  online='mel';
  await poll();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Mélanie');
  await count.click();
  await expect(rows).toHaveCount(2);
  await dialog.getByRole('button',{name:'View profile for Sam Patel'}).click();
  const card=dialog.getByRole('region',{name:'Review feedback'});
  const toggle=card.getByRole('switch',{name:'Share with this member'});
  await expect(toggle).not.toBeChecked();
  await expect(dialog.locator('.member-heading .online-badge')).toBeVisible();
  expect(requests).toHaveLength(0);
  await card.getByRole('button',{name:'View photos'}).click();
  const view=page.getByRole('dialog',{name:'Review feedback'});
  await expect(view.locator('img')).toBeVisible();
  await expect(view.locator('.feedback-path .selected')).toHaveText('No');
  await expect(view.locator('.feedback-tier-final')).toHaveText('Final: Yes');
  await expect(view.locator('.feedback-decisions strong')).toHaveText(['No','Yes']);
  expect(requests[0]).toMatchObject({project:'signed',admin:true,member:'sam',filter:'all'});
  expect(await view.evaluate(n=>n.scrollWidth<=n.clientWidth)).toBe(true);
  await view.getByRole('button',{name:'Close'}).click();
  await expect(view).toHaveCount(0);
  await toggle.click();
  await expect(toggle).toBeChecked();
  expect(updates.at(-1)).toEqual({project:'signed',member:'sam',action:'setFeedbackAccess',revision:'original',visible:true});
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await card.getByRole('button',{name:'View photos'}).click();
  await expect(view.locator('img')).toBeVisible();
  await update(page,{canBrowseSiteMembers:false});
  await page.evaluate(()=>window.refreshRole());
  await expect(view).toHaveCount(0);
  await expect(dialog).toBeHidden();
  await checkLayout(page);
});

test('private review feedback opens only when shared, pages through photos and clears on access loss',async({page})=>{
  const study={...webStudy,id:'derm1m-review',name:'Derm1M Review'};
  const path='projects/'+study.id+'/applications/sample';
  await page.addInitScript(({profile,study,path})=>Object.assign(window.fakeFirebase,{
    signedIn:true,initialSession:true,profile,projects:[study],records:{[path]:{status:'accepted',qualification:profile.qualification}},
  }),{profile,study,path});
  const requests=[];
  let shared=false;
  await mockFeedback(page,()=>shared,requests);
  await page.goto('/account/#project/derm1m-review');
  const link=page.getByRole('button',{name:'View my feedback'});
  await expect(page.locator('.personal-counts strong').first()).toHaveText('108');
  await expect(link).toHaveCount(0);
  shared=true;
  await page.reload();
  await expect(link).toBeVisible();
  await link.click();
  const view=page.getByRole('dialog',{name:'Review feedback'});
  await expect(view.locator('img')).toBeVisible();
  await expect(view).toContainText('Three reviewers');
  await expect(view.locator('.feedback-path')).toHaveCount(0);
  await expect(view.getByRole('switch')).toHaveCount(0);
  await expect(view.getByLabel('Filter feedback')).toHaveCount(0);
  await expect(view.getByLabel('Sort by vote time')).toHaveCount(0);
  await expect(view.locator('.feedback-modes')).toHaveCount(0);
  await expect(view.locator('.feedback-decisions small')).toHaveText(['Your vote','Your tier']);
  await expect(view.locator('.feedback-decisions strong')).toHaveText(['No','Yes']);
  await expect(view).not.toContainText(/later|higher tier|final decision/i);
  expect(requests[0]).toEqual({action:'feedback',admin:false,project:study.id,task:'relevance',filter:'sameTier'});
  await view.getByRole('button',{name:'Next →'}).click();
  await expect(view.locator('.feedback-decisions strong')).toHaveText(['Yes','No']);
  await expect(view).not.toContainText(/later|higher tier|final decision/i);
  expect(requests.at(-1)).toMatchObject({action:'feedbackImage',vote:'two',revision:'second'});
  await expect(view.getByRole('button',{name:'Next →'})).toBeDisabled();
  await view.getByRole('button',{name:'← Previous'}).click();
  await expect(view).toContainText('Three reviewers');
  await page.evaluate(()=>{
    const original=window.fetch.bind(window);
    window.fetch=(url,opts)=>String(url).endsWith('/review') && JSON.parse(opts.body).action==='feedbackImage'
      ? Promise.resolve(Response.json({error:'Access denied'},{status:403})) : original(url,opts);
  });
  await view.getByRole('button',{name:'Next →'}).click();
  await expect(view).toHaveCount(0);
  await expect(link).toHaveCount(0);
  await checkLayout(page);
});

test('a zero Unsure rate appears in the earned points and pending explanations',async({page,isMobile})=>{
  const study={...webStudy,id:'derm1m-review',name:'Derm1M Review'};
  const path='projects/'+study.id+'/applications/sample';
  await page.addInitScript(({profile,study,path})=>Object.assign(window.fakeFirebase,{
    signedIn:true,initialSession:true,profile,projects:[study],records:{[path]:{status:'accepted',qualification:profile.qualification}},
  }),{profile,study,path});
  const leaderboard={leaders:[{firstName:'Alex',lastName:'L.',you:true,rank:1,score:320}],
    pointsPerPhoto:10,unsurePoints:0,sameTierPenalty:100,breakdown:{earned:420,lost:100,regular:42,unsure:8},
    personal:{score:320,pending:40,excluded:false},endDate:'2027-01-31',prize:'Dermatology Surprise Gift Box'};
  await page.route(feedbackURL,route=>{
    const req=route.request(),headers=privateHeaders;
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    if(req.postDataJSON().action==='contributions')return route.fulfill({headers,json:{personal:{count:55}}});
    return route.fulfill({headers,json:{leaderboard}});
  });
  await page.goto('/account/#project/derm1m-review');
  const card=page.locator('.contest>.contest-content');
  const chip=card.locator('.point-change.earned');
  await expect(chip).toContainText('+420');
  if(isMobile)await chip.tap();else await chip.hover();
  await expect(card.locator('.point-explanation')).toContainText('42 regular × 10 + 8 Unsure × 0 points');
  await page.keyboard.press('Escape');
  await card.locator('.pending-chip').click();
  const help=page.locator('dialog.point-help');
  await expect(help).toContainText('0 points per Unsure');
  await expect(help).toContainText('Late votes use the rate for their answer');
  await expect(help).not.toContainText('Unsure and late votes count too');
  await checkLayout(page);
});

test('selected overturns stay queued across pages and filters with a single deliberate private send',async({page})=>{
  const feedbackAccess={visible:false,revision:'original',tasks:[{id:'relevance',name:'Dermatology screening'}]};
  const changes=await mockDirectory(page,()=>{throw Error('Unexpected permission change');},()=>({feedbackAccess}));
  const requests=[],messages=[];
  await mockFeedback(page,()=>true,requests);
  await page.route('**/site-members',r=>r.fulfill({headers:privateHeaders,json:{online:[],next:null}}));
  await page.route('**/messages',async r=>{
    const req=r.request();
    if(req.method()==='OPTIONS')return r.fulfill({status:204,headers:privateHeaders});
    const input=req.postDataJSON();
    expect(input.action).toBe('sendFeedback');
    expect(req.headers().authorization).toBe('Bearer synthetic-test-only');
    messages.push(input);
    if(messages.length===1)return r.abort('failed');
    return r.fulfill({headers:privateHeaders,json:{entry:{id:'sent',mine:true,feedback:{count:2}}}});
  });
  const records=Object.fromEntries(['sam','mel'].map(id=>['projects/signed/applications/'+id,{...applicant,status:'accepted'}]));
  await signIn(page,{profile,projects:[signedStudy],admin:true,canBrowseSiteMembers:true,records});
  await page.locator('#admin-view').click();
  await page.locator('#project-list summary').click();
  await page.getByRole('button',{name:'View members',exact:true}).click();
  const dialog=page.locator('#members-dialog');
  await dialog.getByRole('button',{name:'View profile for Sam Patel'}).click();
  await dialog.getByRole('button',{name:'View photos'}).click();
  const view=page.locator('.feedback-selectable');
  const click=name=>view.getByRole('button',{name,exact:true}).click();
  await expect(view.getByRole('button',{name:'Message (0)'})).toBeDisabled();
  await click('+ Add to message');
  await click('Next →');
  await click('+ Add to message');
  await click('← Previous');
  await expect(view.getByRole('button',{name:'✓ Selected'})).toBeVisible();
  await view.getByLabel('Filter feedback').selectOption('higherTier');
  await expect(view).toContainText('No finalized overturns for this filter.');
  await click('Message (2)');
  await expect(view).toContainText('Message Sam Patel');
  const draft=view.getByLabel('Your message');
  await expect(draft).toHaveValue(/selected photos.*your tier’s decisions/);
  await draft.fill('');
  await expect(view.getByRole('button',{name:'Send 2 photos'})).toBeDisabled();
  const note='Can we compare these two examples?';
  await draft.fill(note);
  await click('Preview photo 2');
  const peek=page.locator('.feedback-dialog').last();
  await expect(peek).toContainText('2 of 2');
  await expect(peek.locator('.feedback-compose')).toHaveCount(0);
  await peek.getByRole('button',{name:'Close'}).click();
  await click('Remove photo 2');
  await expect(view.getByRole('button',{name:'Send 1 photo'})).toBeEnabled();
  await click('Keep selecting');
  await view.getByLabel('Filter feedback').selectOption('all');
  await expect(view.getByRole('button',{name:'✓ Selected'})).toBeVisible();
  await click('Next →');
  await click('+ Add to message');
  await click('Message (2)');
  await expect(draft).toHaveValue(note);
  expect(messages).toHaveLength(0);
  expect(await view.evaluate(n=>n.scrollWidth<=n.clientWidth)).toBe(true);
  await click('Send 2 photos');
  await expect(view).toContainText('Delivery unconfirmed');
  await click('Send 2 photos');
  await expect(view).toContainText('Sent 2 photos to Sam Patel');
  expect(messages).toHaveLength(2);
  expect(messages[1]).toEqual(messages[0]);
  expect(messages[0]).toEqual({action:'sendFeedback',project:'signed',peer:'sam',requestId:expect.any(String),
    text:note,feedback:{task:'relevance',items:[{vote:'one',revision:'first'},{vote:'two',revision:'second'}]}});
  await expect(view.getByRole('button',{name:'Message (0)'})).toBeDisabled();
  await click('Close');
  await expect(dialog.getByRole('switch',{name:'Share with this member'})).not.toBeChecked();
  expect(changes.some(x=>x.action)).toBe(false);
  await checkLayout(page);
});

async function openOperatorFeedback(page) {
  const feedbackAccess={visible:false,revision:'original',tasks:[{id:'relevance',name:'Dermatology screening'}]};
  await mockDirectory(page,()=>{throw Error('Unexpected permission change');},()=>({feedbackAccess}));
  const requests=[];
  await mockFeedback(page,()=>true,requests);
  await page.route('**/site-members',r=>r.fulfill({headers:privateHeaders,json:{online:[],next:null}}));
  const records=Object.fromEntries(['sam','mel'].map(id=>['projects/signed/applications/'+id,{...applicant,status:'accepted'}]));
  await signIn(page,{profile,projects:[signedStudy],admin:true,canBrowseSiteMembers:true,records});
  await page.locator('#admin-view').click();
  await page.locator('#project-list summary').click();
  await page.getByRole('button',{name:'View members',exact:true}).click();
  const dialog=page.locator('#members-dialog');
  await dialog.getByRole('button',{name:'View profile for Sam Patel'}).click();
  await dialog.getByRole('button',{name:'View photos'}).click();
  return {view:page.locator('.feedback-selectable'),requests};
}

test('operator feedback list sorts across pages and keeps filters and selections in photo view',async({page})=>{
  const {view,requests}=await openOperatorFeedback(page);
  const list=view.getByRole('button',{name:'List',exact:true});
  const sort=view.getByLabel('Sort by vote time');
  const filter=view.getByLabel('Filter feedback');
  const rows=view.locator('.feedback-open');
  await expect(view.locator('img')).toBeVisible();
  await expect(sort).toHaveValue('newest');
  await list.click();
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('Same-tier overturn');
  expect((await view.locator('.feedback-line label').first().boundingBox()).width).toBeLessThanOrEqual(48);
  await expect(view.locator('img')).toHaveCount(0);
  await sort.selectOption('oldest');
  await expect(rows.first()).toContainText('Higher-tier decision');
  await expect(rows.last()).toContainText('Same-tier overturn');
  expect(requests.filter(r=>r.action==='feedback'&&r.sort==='oldest').map(r=>r.after)).toEqual([undefined,'two']);
  expect(requests.filter(r=>r.action==='feedbackImage')).toHaveLength(1);
  await view.getByRole('checkbox').first().check();
  await expect(view.getByRole('button',{name:'Message (1)'})).toBeEnabled();
  await rows.last().click();
  await expect(view.locator('.feedback-tier-final')).toHaveText('Final: Yes');
  await expect(sort).toHaveValue('oldest');
  await expect(view.locator('.feedback-prev')).toBeEnabled();
  await list.click();
  await expect(rows.last()).toHaveAttribute('aria-current','true');
  await expect(view.getByRole('checkbox').first()).toBeChecked();
  await filter.selectOption('photos');
  await expect(rows).toHaveCount(3);
  await expect(view.getByRole('checkbox').first()).toBeDisabled();
  await expect(rows.first()).toContainText('Pending');
  expect(requests.at(-1)).toMatchObject({filter:'photos',sort:'oldest'});
  await view.getByRole('checkbox').last().check();
  await view.getByRole('button',{name:'Message (2)'}).click();
  await expect(view.locator('.feedback-picks')).toContainText('Unsure → No');
  await view.getByRole('button',{name:'Keep selecting'}).click();
  await expect(view.getByRole('checkbox').last()).toBeChecked();
  await expect(filter).toHaveValue('photos');
  await expect(list).toHaveAttribute('aria-pressed','true');
  await filter.selectOption('sameTier');
  await expect(rows).toHaveCount(12);
  await view.locator('.feedback-next').click();
  await expect(rows).toHaveCount(3);
  await expect(view.locator('.feedback-nav')).toContainText('13–15 of 15');
  await rows.nth(1).click();
  await expect(view.locator('img')).toBeVisible();
  expect(requests.at(-1)).toMatchObject({action:'feedbackImage',vote:'same-13'});
  await list.click();
  await expect(rows.nth(1)).toHaveAttribute('aria-current','true');
  await view.locator('.feedback-prev').click();
  await expect(rows).toHaveCount(12);
  expect(await view.evaluate(n=>n.scrollWidth<=n.clientWidth)).toBe(true);
  await checkLayout(page);
});

test('operator browses every decision by original answer, sees tier verdicts and drafts finalized examples',async({page})=>{
  const {view,requests}=await openOperatorFeedback(page);
  const filter=view.getByLabel('Filter feedback');
  await expect(filter.locator('option')).toHaveText(['All overturns','Same tier','Higher tier','All photos',
    'Marked Yes','Marked No','Marked Unsure']);
  const decisions=view.locator('.feedback-decisions strong');
  const add=view.locator('.feedback-add').first();
  const final=view.locator('.feedback-tier-final');
  await expect(final).toHaveText('Final: Yes');
  await filter.selectOption('photos');
  await expect(decisions).toHaveText(['No','Pending']);
  await expect(add).toBeDisabled();
  await expect(final).toHaveCount(0);
  await expect(view).toContainText('1 of 3');
  await view.locator('.feedback-next').click();
  await expect(decisions).toHaveText(['Yes','Yes']);
  await expect(view).toContainText('Matched final decision');
  await add.click();
  await filter.selectOption('no');
  await expect(decisions).toHaveText(['No','Pending']);
  await expect(add).toBeDisabled();
  await filter.selectOption('yes');
  await expect(add).toHaveText('✓ Selected');
  await expect(final).toHaveText('Final: Yes');
  await filter.selectOption('unsure');
  await expect(decisions).toHaveText(['Unsure','No']);
  await expect(view.locator('.feedback-path .selected')).toHaveText('Unsure');
  await expect(final).toHaveText(['Final: Yes','Final: No']);
  await expect(view.locator('.feedback-path>div').nth(1)).not.toContainText('Final:');
  await expect(view.locator('.feedback-body')).not.toContainText('overturn');
  expect(await view.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await add.click();
  await view.getByRole('button',{name:'Message (2)'}).click();
  await expect(view.locator('.feedback-picks')).toContainText('Yes → Yes');
  await expect(view.locator('.feedback-picks')).toContainText('Unsure → No');
  await expect(view.getByRole('button',{name:'Send 2 photos'})).toBeEnabled();
  expect(requests.filter(r=>r.action==='feedback').map(r=>r.filter)).toEqual(['all','photos','no','yes','unsure']);
  await checkLayout(page);
});

async function profileChat(page) {
  const state={projects:[{id:'signed',name:signedStudy.name}], requests:[], entries:[]};
  await page.route('https://dermlab-review-11533392174.us-central1.run.app/messages',route=>{
    const req=route.request();
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers:privateHeaders});
    const data=req.postDataJSON();
    const reply=json=>route.fulfill({headers:privateHeaders,json});
    state.requests.push(data);
    if(data.action==='online')return reply({online:[]});
    if(data.action==='inbox')return reply({threads:[],next:null,canAnnounce:true});
    expect(data.peer).toBe('sam');
    if(data.action==='projects')return reply({projects:state.projects,next:null});
    if(data.action==='thread')return reply({id:'thread',allowed:!state.blocked,blocked:!!state.blocked,
      firstName:'Sam',lastName:'Patel',fullName:true,projectName:signedStudy.name,
      exists:!!state.entries.length,entries:state.entries,before:null});
    expect(data.action).toBe('send');
    const entry={id:data.requestId,mine:true,text:data.text,seq:1,sentAt:Date.now()};
    state.entries.push(entry);
    return reply({entry});
  });
  return state;
}

test('message from a project profile opens the correct conversation and returns to that profile',async({page})=>{
  const state=await profileChat(page);
  await mockDirectory(page);
  await signIn(page,{profile,admin:true,projects:[signedStudy],
    records:{'projects/signed/applications/sam':{...applicant,status:'accepted'}}});
  await page.locator('#admin-view').click();
  await page.locator('#project-list summary').click();
  await page.getByRole('button',{name:'View members',exact:true}).click();
  const directory=page.locator('#members-dialog');
  await directory.getByRole('searchbox').fill('resident');
  await directory.getByRole('button',{name:'View profile for Sam Patel'}).click();
  const message=directory.getByRole('button',{name:'Message',exact:true});
  await expect(message).toBeVisible();
  expect(await directory.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await message.click();
  const dialog=page.locator('#messages');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('#dm-name')).toHaveText('Sam Patel');
  await expect(dialog.locator('#dm-study')).toHaveText(signedStudy.name);
  await expect(dialog.locator('#dm-text')).toBeFocused();
  await expect(dialog.locator('#dm-picker')).toBeHidden();
  expect(state.requests.filter(r=>!['inbox','online'].includes(r.action)))
    .toEqual([{action:'thread',peer:'sam',project:'signed'}]);
  await dialog.locator('#dm-text').fill('Welcome to the project!');
  await dialog.locator('#dm-send').click();
  await expect(dialog.locator('.dm-bubble')).toHaveText('Welcome to the project!');
  expect(state.requests.find(r=>r.action==='send')).toMatchObject({project:'signed',peer:'sam'});
  await dialog.locator('#dm-close').click();
  await expect(directory.locator('#member-name')).toHaveText('Sam Patel');
  await expect(message).toBeFocused();
  await message.click();
  await expect(dialog.locator('.dm-bubble')).toHaveText('Welcome to the project!');
  await expect(dialog.locator('#dm-text')).toHaveValue('');
  await page.keyboard.press('Escape');
  await directory.getByRole('button',{name:'← Members'}).click();
  await expect(directory.getByRole('searchbox')).toHaveValue('resident');
  await checkLayout(page);
});

test('message from a site profile resolves shared projects and respects unavailable conversations',async({page})=>{
  const state=await profileChat(page);
  const members=[{id:'sample',...profile},{id:'sam',firstName:'Sam',lastName:'Patel',role:'resident'}];
  await page.route('**/site-members',route=>{
    if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers:privateHeaders});
    const {member}=route.request().postDataJSON();
    return route.fulfill({headers:privateHeaders,json:member?members.find(p=>p.id===member):{members,next:null}});
  });
  await signIn(page,{profile,admin:true,canBrowseSiteMembers:true,projects:[]});
  await page.locator('#admin-view').click();
  await page.locator('#site-members').click();
  const directory=page.locator('#members-dialog');
  await directory.getByRole('button',{name:'View profile for Alex Lee'}).click();
  await expect(directory.locator('#member-name')).toHaveText('Alex Lee');
  await expect(directory.locator('.member-message')).toHaveCount(0);
  await directory.locator('.member-bar button').first().click();
  await directory.getByRole('button',{name:'View profile for Sam Patel'}).click();
  const start=directory.locator('.member-message');
  await start.click();
  await expect(page.locator('#dm-text')).toBeFocused();
  expect(state.requests.find(r=>r.action==='thread')).toEqual({action:'thread',project:'signed',peer:'sam'});
  await page.locator('#dm-close').click();
  state.projects.push({id:'second',name:'Second study'});
  await start.click();
  await expect(page.locator('#dm-compose')).toBeHidden();
  await page.locator('#messages').getByRole('button',{name:'Second study'}).click();
  await expect(page.locator('#dm-text')).toBeFocused();
  expect(state.requests.filter(r=>r.action==='thread').at(-1)).toMatchObject({project:'second',peer:'sam'});
  await page.locator('#dm-close').click();
  state.projects=[];
  await start.click();
  await expect(page.locator('#dm-entries')).toContainText('shared active project');
  await expect(page.locator('#dm-compose')).toBeHidden();
  await page.locator('#dm-close').click();
  state.projects=[{id:'signed',name:signedStudy.name}];
  state.blocked=true;
  await start.click();
  await expect(page.locator('#dm-status')).toContainText('blocked');
  await expect(page.locator('#dm-compose')).toBeHidden();
  expect(state.entries).toEqual([]);
  await checkLayout(page);
});
