const { test, expect, checkLayout } = require('./browser');
const { firebasePage } = require('./firebase-page');

test.beforeEach(firebasePage);

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Dermatology AI,');
  await checkLayout(page);
});

test('artwork stays decorative and all local images load', async ({ page }) => {
  const hero = page.locator('#home .scene img');
  await expect(hero).toHaveCount(1);
  await expect(hero).toBeVisible();
  await expect(hero).toHaveAttribute('alt', '');
  await expect(page.locator('#inspect, #atlas, .caption, .rail, #slides, #zoom, .viewer')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /illustration|image explorer|magnify/i })).toHaveCount(0);
  await expect(page.locator('#home')).not.toContainText(/keratinocytes|melanocyte|collagen fibers/i);
  await expect(page.locator('#index img')).toHaveCount(3);
  for (const image of await page.locator('main img, footer img').all()) {
    await image.scrollIntoViewIfNeeded();
    await expect.poll(() => image.evaluate(el => el.complete && el.naturalWidth > 0)).toBe(true);
  }
  await expect(hero).toHaveCSS('pointer-events', 'none');
  await expect(hero).toHaveCSS('transform', 'none');
  for (const image of await page.locator('.plate img, .row img').all()) {
    await image.hover();
    await expect(image).toHaveCSS('transform', 'none');
  }
});

test('section links, keyboard dismissal and account link', async ({ page, isMobile }) => {
  const menu = page.getByRole('button', { name: 'Navigation' });
  if (isMobile) {
    await menu.click();
    await expect(menu).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(menu).toBeFocused();
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
  }
  for (const id of ['projects', 'downloads', 'approach', 'about']) {
    if (isMobile) await menu.click();
    await page.locator('nav a[href="#' + id + '"]').click();
    await expect(page).toHaveURL('/#' + id);
    await expect(page.locator('#' + id)).toBeInViewport();
    if (isMobile) await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await page.locator('footer a[href="#home"]').last().click();
  }
  if (isMobile) await menu.click();
  await expect(page.locator('nav a[href="/account/"]')).toHaveText('Sign in / Profile');
});

test('DIVA has a public Mac download, original credit and installation guide',async({page})=>{
  const section=page.locator('#downloads');
  const repo='https://github.com/DermLab-AI/DIVA-app-macOS';
  await expect(section.getByRole('heading')).toHaveText('DIVA for Mac');
  await expect(section).toContainText('Daniel Martin');
  await expect(section).toContainText('Apple silicon · macOS 15 or later');
  await expect(section.getByRole('link',{name:'Download DIVA for Mac'})).toHaveAttribute('href',
    repo+'/releases/download/v1.2.0-macos.3/DIVA-1.2.0-arm64-Immix-notarized.dmg');
  await expect(section.getByRole('link',{name:'View on GitHub'})).toHaveAttribute('href',repo);
  await expect(section.getByRole('link',{name:'Install guide'})).toHaveAttribute('href',repo+'/blob/main/docs/macOS.md');
  await checkLayout(page);
});

test('visitors can explore current work, view a project directory or join', async ({ page }) => {
  await expect(page.getByText(/DermLab (Embed|Trace|Align)|Release guide/)).toHaveCount(0);
  await expect(page.locator('header a[href="/account/#signup"]')).toHaveText('Join DermLab');
  await page.getByRole('link', { name: 'Explore projects' }).click();
  await expect(page).toHaveURL('/#projects');
  await expect(page.locator('#projects a.directory')).toHaveAttribute('href','/projects/');
  const cards = page.locator('#index button');
  await expect(cards).toHaveCount(3);
  for (const [i, name] of ['Dataset curation', 'AI models', 'Research studies'].entries()) {
    const card = cards.nth(i);
    await expect(card).toContainText(name);
    await card.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toHaveAccessibleName(name);
    await expect(dialog.getByRole('button', { name: 'Close panel' })).toBeFocused();
    await expect(dialog.locator('img')).toHaveAttribute('src', 'assets/' + i + '.webp');
    await expect(dialog.getByRole('link')).toHaveAttribute('href','/projects/');
    if (i === 0) await page.keyboard.press('Escape');
    else await dialog.getByRole('button', { name: 'Close panel' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(card).toBeFocused();
  }
  await page.getByRole('button', { name:'How image review works' }).click();
  await expect(page.getByRole('dialog')).toContainText('independent votes');
  await page.keyboard.press('Escape');
});
test('collaboration controls and FAQs describe actual access and release status', async ({ page }) => {
  const links = page.getByRole('link', {name:/Propose a collaboration/});
  await expect(links).toHaveCount(2);
  for(const link of await links.all()) await expect(link).toHaveAttribute('href','/account/#propose');
  await expect(page.locator('#about')).toContainText('Anyone interested');
  await expect(page.locator('#about')).toContainText('privacy, permissions and licenses');
  await expect(page.locator('#about')).toContainText('haven’t released model weights');
  const questions = page.locator('details');
  expect(await questions.count()).toBeGreaterThanOrEqual(4);
  for (const item of await questions.all()) {
    await item.locator('summary').click();
    await expect(item.locator('p')).toBeVisible();
    await item.locator('summary').click();
    await expect(item.locator('p')).toBeHidden();
  }
});
