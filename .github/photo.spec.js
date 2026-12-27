const { test, expect, checkLayout } = require('./browser');
const { firebasePage } = require('./firebase-page');
const path = require('node:path');

test.beforeEach(firebasePage);

async function visit(page, mode = '', status = 'open') {
  const { task, defaults } = await import('./review/policy.mjs');
  const state = {
    status,
    votes: [],
    events: [],
    acknowledged: false,
    admin: mode === 'admin',
    extraTiers: [],
  };
  await page.addInitScript((admin) => {
    Object.assign(window.fakeFirebase, {
      initialSession: true,
      admin,
      profile: {
        firstName: 'Alex',
        lastName: 'Lee',
        institution: 'Lab',
        qualification: { type: 'attending', email: 'a@hospital.org' },
        agreement: { version: 2, acceptedAt: 'server-time' },
      },
      records: { 'projects/derm1m-review/applications/sample': { status: 'accepted' } },
    });
  }, !!mode);
  await page.route('https://dermlab-review-11533392174.us-central1.run.app/review', async (route) => {
    const request = route.request();
    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'authorization,content-type',
      'Cache-Control': 'private, no-store',
    };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    expect(request.headers().authorization).toBe('Bearer synthetic-test-only');
    const input = request.postDataJSON();
    expect(input.project).toBe('derm1m-review');
    expect(input.task).toBe('relevance');
    const json = (value) => route.fulfill({ headers, json: value });
    const lease = { token: 'abc', until: Date.now() + 900000 };
    state.events.push(input);
    switch (input.action) {
      case 'acknowledge':
        state.acknowledged = true;
        return json({});
      case 'info':
        return json({
          ...task,
          ...defaults,
          acknowledged: state.acknowledged,
          status: state.status,
          batch: '00',
          totals: { count: state.votes.length },
          lastVote: state.votes.at(-1)?.requestId,
        });
      case 'next':
        return json(state.votes.length === 3 ? { cursor: null } : lease);
      case 'image':
        return route.fulfill({
          headers,
          contentType: 'image/webp',
          path: path.join(__dirname, '../assets/0.webp'),
        });
      case 'vote':
        state.votes.push(input);
        if (state.votes.length === 3) state.status = 'complete';
        return json({ vote: input.requestId });
      case 'undo':
        expect(input.vote).toBe(state.votes.pop().requestId);
        state.status = 'open';
        return json(lease);
      case 'report':
        return json({
          rows: [
            {
              id: 'event1',
              uid: 'test-reviewer',
              name: 'Test reviewer',
              active: true,
              at: 1,
              batch: '00',
              tier: 1,
              photo: 'fixture',
              answer: 'no',
              outcome: 'overturned',
              sameTier: true,
              overturns: [
                {
                  kind: 'same-tier',
                  tier: 1,
                  by: 'event4',
                  actionIds: ['event1', 'event2', 'event3', 'event4'],
                  decision: 'yes',
                },
              ],
            },
          ],
          totals: { count: 1, sameTier: 1 },
        });
      case 'history':
        return json({
          verified: true,
          version: 1,
          actions: [1, 2, 3, 4].map((i) => ({
            sequence: i,
            uid: 'reviewer' + i,
            id: 'event' + i,
            at: i,
            tier: 1,
            answer: i === 1 ? 'no' : 'yes',
            before: { tier: 1, route: 'initial' },
            after: i === 4 ? { final: 'yes' } : { tier: 1, route: 'initial' },
          })),
        });
      case 'reconcile':
        return json({ matches: true });
      case 'configure':
      case 'pause':
      case 'resume':
      case 'release':
      case 'dashboard':
        if (input.action === 'configure') {
          if (input.extraTiers) state.extraTiers = input.extraTiers;
        }
        if (input.action === 'pause') state.status = 'paused';
        if (['resume', 'release'].includes(input.action)) state.status = 'open';
        return json({
          batches: [{ id: '00', status: state.status, size: 1626 }],
          activeVersion: 1,
          current: state.status === 'unreleased' ? null : '00',
          queues: [1, 1619, 2, 3, 1],
          extraTiers: state.extraTiers,
        });
      default:
        throw Error('Unexpected request');
    }
  });
  await page.goto('/account/review/' + (mode ? '?mode=' + mode : ''));
  return state;
}

test('a member sees the unreleased message without asking for a photo', async ({ page }) => {
  const state = await visit(page, '', 'unreleased');
  await expect(page.locator('#finishedTitle')).toHaveText('No batch released');
  await expect(page).toHaveURL('/account/review/?project=derm1m-review&task=relevance');
  expect(state.events.map((x) => x.action)).toEqual(['info']);
  await checkLayout(page);
});

test('instructions, independent answers, visible flashes, pause, last-photo undo and revocation', async ({
  page,
  isMobile,
}) => {
  const state = await visit(page);
  await expect(page.locator('#introBody')).toContainText('Work independently');
  await checkLayout(page);
  await page.locator('#begin').click();
  const answer = page.locator('#yes');
  await expect(answer).toBeEnabled();
  await expect(page.locator('#question')).toHaveText('Is this a dermatology photo?');
  await expect(page.locator('#photo')).toHaveCSS('object-fit', 'contain');
  await checkLayout(page);
  await page.reload();
  await expect(answer).toBeEnabled();
  await expect(page.locator('#onboard')).toBeHidden();
  await page.locator('#help').click();
  await page.locator('#reopen').click();
  await page.locator('#begin').click();
  await expect(answer).toBeEnabled();
  expect(state.events.filter((x) => x.action === 'acknowledge')).toHaveLength(1);
  await page.locator('#pause').click();
  await expect(page.locator('#photo')).toBeHidden();
  await page.locator('#resume').click();
  const swipe = async (direction) => {
    const stage = page.locator('#stage');
    const props = { pointerId: 1, pointerType: 'touch', isPrimary: true, clientX: 180, clientY: 150 };
    await stage.dispatchEvent('pointerdown', props);
    await stage.dispatchEvent('pointerup', { ...props, clientX: 180 + direction * 120 });
  };
  for (const [key, choice, dir] of [
    ['ArrowRight', 'yes', 1],
    ['ArrowLeft', 'no', -1],
    ['u', 'unsure', 0],
  ]) {
    await expect(answer).toBeEnabled();
    if (isMobile && dir) await swipe(dir);
    else if (isMobile) await page.locator('#unsure').click();
    else await page.keyboard.press(key);
    await expect(page.locator('#review')).toHaveAttribute('data-answer', choice);
    await expect(page.locator('.confirmation')).toHaveText(new RegExp(choice, 'i'));
    await page.keyboard.press('y');
  }
  await expect(page.locator('#finishedTitle')).toHaveText('Batch complete');
  await expect(page.locator('#undoFinal')).toBeVisible();
  expect(state.votes.map((v) => v.answer)).toEqual(['yes', 'no', 'unsure']);
  if (isMobile) await page.locator('#undoFinal').click();
  else await page.keyboard.press('Control+z');
  await expect(answer).toBeEnabled();
  expect(state.votes).toHaveLength(2);
  await page.evaluate(() => {
    window.fakeFirebase.records = {};
    window.refreshAssignment();
  });
  await expect(page.locator('#review')).toBeEmpty();
});

test('batch release requires confirmation, controls work and admins can verify overturn references', async ({
  page,
}) => {
  const state = await visit(page, 'admin', 'unreleased');
  await expect(page.locator('#batchTitle')).toHaveText('No batch released');
  await expect(page.locator('#prevent')).toHaveCount(0);
  await expect(page.locator('#admin')).not.toContainText(/prevent repeat|repeat prevention/i);
  await checkLayout(page);
  await page.locator('#release').click();
  await expect(page.locator('#releaseDetails')).not.toContainText(/repeat prevention/i);
  await expect(page.locator('#confirm')).toBeDisabled();
  await page.locator('#cancel').click();
  expect(state.events.some((x) => x.action === 'release')).toBe(false);
  await page.locator('#release').click();
  await page.locator('#confirmId').fill('00');
  await page.locator('#confirm').click();
  await page.getByRole('button', { name: 'Pause batch' }).click();
  expect(state.events.find((event) => event.action === 'release')).not.toHaveProperty('preventRepeats');
  await page.getByRole('button', { name: 'Resume batch' }).click();
  await expect(page.getByRole('link', { name: 'Resolve cases' })).toBeVisible();
  await page.locator('[name=outcome]').selectOption('sameTier');
  await page.getByRole('button', { name: 'Filter' }).click();
  await page.getByRole('button', { name: 'test-reviewer' }).click();
  await page.getByRole('button', { name: 'Verify totals' }).click();
  await expect(page.locator('#personal')).toContainText('Totals verified');
  await page.getByRole('button', { name: 'View history' }).click();
  await expect(page.locator('#timeline article')).toHaveCount(4);
  await expect(page.locator('#timeline')).toContainText('Deciding action event4');
  await checkLayout(page);
});

const memberPath = '/account/review/?project=derm1m-review&task=relevance';
test('admins can copy a safe member link and confirm overlapping tiers', async ({ page, baseURL }) => {
  const state = await visit(page, 'admin', 'unreleased');
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value) => {
          window.copied = value;
        },
      },
    }),
  );
  await page.locator('#copyReview').click();
  await expect(page.locator('#adminMessage')).toContainText('Review link copied');
  expect(await page.evaluate(() => window.copied)).toBe(baseURL + memberPath);
  await page.locator('#tierPanel summary').click();
  await page.getByLabel('Residents in Tier 1').check();
  await expect(page.locator('#release')).toBeDisabled();
  await page.getByLabel('Attendings in Tier 2').check();
  await page.locator('#saveTiers').click();
  await expect(page.locator('#tierStatus')).toContainText('Saved');
  expect(state.extraTiers).toEqual(['resident/1', 'attending/2']);
  expect(state.events.find((event) => event.action === 'configure')).not.toHaveProperty('preventRepeats');
  await checkLayout(page);
  await page.locator('#release').click();
  await expect(page.locator('#releaseDetails')).toContainText('medical students and residents');
  await expect(page.locator('#releaseDetails')).toContainText('residents and attendings');
  await page.locator('#cancel').click();
  expect(state.events.some((e) => e.action === 'release')).toBe(false);
});

test('the shared link carries only the task through sign-in and profile completion', async ({ page }) => {
  await page.goto(memberPath + '&token=ignore&return=https://example.org');
  await expect(page).toHaveURL(memberPath);
  const login = page.getByRole('link', { name: 'Sign in to DermLab' });
  await expect(login).toHaveAttribute(
    'href',
    '/account/?review=1&project=derm1m-review&task=relevance#signin',
  );
  await checkLayout(page);
  await login.click();
  await expect(page.locator('#sign-in')).toBeVisible();
  const old = {
    firstName: 'Test',
    lastName: 'User',
    institution: 'Hospital',
    qualification: { type: 'resident', email: 'test@hospital.org', year: 2090 },
    agreement: { version: 1, acceptedAt: 'earlier' },
  };
  await page.evaluate((profile) => {
    window.fakeFirebase.profile = profile;
  }, old);
  await page.locator('#sign-in').click();
  await expect(page).toHaveURL(/#update-profile$/);
  await page.locator('#graduationMonth').selectOption('5');
  await page.locator('#agree').check();
  await page.locator('#save-profile').click();
  await expect(page).toHaveURL(memberPath);
});

test('unknown projects and duplicate task parameters fail closed', async ({ page }) => {
  for (const link of [
    '/account/review/?project=unlisted&task=relevance',
    memberPath + '&task=other',
    memberPath + '&mode=promote',
  ]) {
    await page.goto(link);
    await expect(page.locator('#gateNote')).toContainText('invalid');
    await expect(page.locator('#review')).toBeEmpty();
  }
});
