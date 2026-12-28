const { test, expect } = require('./browser');
const { firebasePage } = require('./firebase-page');

test('the Derm1M short link opens the unlisted project directly with the usual application controls', async ({
  page,
}) => {
  await firebasePage({ page });
  await page.addInitScript(() => {
    window.fakeFirebase.projects = [
      {
        id: 'derm1m-review',
        name: 'Derm1M Review',
        description: 'Project details',
        privacy: 'unlisted',
        status: 'active',
        applicationMethod: 'apply',
        eligibleUserTypes: ['attending'],
        questions: [],
      },
    ];
  });
  for (const suffix of ['', '/', '/?next=https://example.test/#untrusted']) {
    await page.goto('/derm1m-review' + suffix, { waitUntil: 'commit' });
    await expect(page).toHaveURL('/projects/derm1m-review/');
    await expect(page.locator('#title')).toHaveText('Derm1M Review');
    await expect(page.getByRole('button', { name: 'Login to join project', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Start Reviewing' })).toHaveCount(0);
  }
});

test('share previews are available without scripts on the short, direct and review links', async ({
  request,
}) => {
  for (const link of [
    '/derm1m-review',
    '/projects/derm1m-review/',
    '/projects/derm1m-review/review/?task=relevance',
  ]) {
    const response = await request.get(link);
    expect(response.status()).toBe(200);
    const head = (await response.text()).split('</head>')[0];
    expect(head).toContain('<title>Derm1M Review · DermLab</title>');
    expect(head).toContain('property="og:title" content="Derm1M Review"');
    expect(head).toContain('property="og:description" content="Help improve the Derm1M dataset');
    expect(head).toContain('property="og:url" content="https://dermlab.ai/projects/derm1m-review/"');
    expect(head).toContain('name="twitter:card" content="summary_large_image"');
    expect(head).toContain('property="og:image" content="https://dermlab.ai/assets/derm1m-review-v1.jpg"');
    expect(head).not.toContain('#invite/');
    expect(head).not.toContain('Account · DermLab');
  }
  const art = await request.get('/assets/derm1m-review-v1.jpg');
  expect(art.headers()['content-type']).toBe('image/jpeg');
  expect((await art.body()).length).toBeGreaterThan(10000);
});

test('a clean project link can be refreshed, returned to and shared without access or referral leakage', async ({
  page,
}) => {
  await firebasePage({ page });
  await page.addInitScript(() => {
    window.fakeFirebase.projects = [
      {
        id: 'derm1m-review',
        name: 'Derm1M Review',
        description: 'Project details',
        privacy: 'unlisted',
        status: 'active',
        applicationMethod: 'apply',
        eligibleUserTypes: ['attending'],
        questions: [],
      },
    ];
  });
  const address = '/projects/derm1m-review/';
  await page.goto(address + '?next=https://example.test/#invite/short');
  await expect(page.locator('#title')).toHaveText('Derm1M Review');
  await expect(page).toHaveURL(address);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Login to join project', exact: true })).toBeVisible();
  await page.locator('#project-return').click();
  await expect(page).toHaveURL('/projects/');
  await expect(page.locator('.project-link')).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(address);
  await expect(page.getByRole('button', { name: 'Login to join project', exact: true })).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL('/projects/');
  await expect(page.getByRole('button', { name: 'Login to join project', exact: true })).toHaveCount(0);
});
