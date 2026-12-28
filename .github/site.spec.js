const { test, expect, checkLayout } = require('./browser');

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
  for (const id of ['projects', 'approach', 'about']) {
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

test('visitors can explore current work, view a project directory or join', async ({ page }) => {
  await expect(page.getByText(/DermLab (Embed|Trace|Align)|Release guide/)).toHaveCount(0);
  await expect(page.locator('header a[href="/account/#signup"]')).toHaveText('Join DermLab');
  await page.getByRole('link', { name: 'Explore projects' }).click();
  await expect(page).toHaveURL('/#projects');
  await expect(page.locator('#projects a.directory')).toHaveAttribute('href','/account/#projects');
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
    await expect(dialog.getByRole('link')).toHaveAttribute('href','/account/');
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
  const buttons = page.getByRole('button', { name: /Propose a collaboration/ });
  await expect(buttons).toHaveCount(2);
  for (const button of await buttons.all()) {
    await button.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toHaveAccessibleName('Propose a collaboration');
    await expect(dialog).toContainText('leave out patient information');
    await expect(dialog.getByRole('link')).toHaveAttribute('href','https://www.drm.skin/');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  }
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
