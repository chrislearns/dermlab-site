const { readFile } = require('node:fs/promises');
const { test, expect, checkLayout } = require('./browser');

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Open-weight AI');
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
  for (const id of ['models', 'approach', 'about']) {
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

test('model cards open, download their own documentation and close', async ({ page }) => {
  await page.getByRole('link', { name: 'Explore models' }).click();
  await expect(page).toHaveURL('/#models');
  const cards = page.locator('#index button');
  await expect(cards).toHaveCount(3);
  for (const [i, name] of ['Embed', 'Trace', 'Align'].entries()) {
    const card = cards.nth(i);
    await expect(card).toContainText('DermLab ' + name);
    await card.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toHaveAccessibleName('DermLab ' + name);
    await expect(dialog.getByRole('button', { name: 'Close panel' })).toBeFocused();
    await expect(dialog.locator('img')).toHaveAttribute('src', 'assets/' + i + '.webp');
    const pending = page.waitForEvent('download');
    await dialog.getByRole('link', { name: /Download card/ }).click();
    const file = await pending;
    expect(file.suggestedFilename()).toBe('DermLab-' + name + '-preview.md');
    const contents = await readFile(await file.path(), 'utf8');
    expect(contents).toContain('# DermLab ' + name);
    expect(contents).toContain('Research only.');
    expect(contents).toContain('## Evaluation plan');
    if (i === 0) await page.keyboard.press('Escape');
    else await dialog.getByRole('button', { name: 'Close panel' }).click();
    await expect(dialog).toHaveCount(0);
  }
});

test('both release guides and every FAQ disclosure work', async ({ page }) => {
  const guides = page.getByRole('button', { name: /Release guide/ });
  await expect(guides).toHaveCount(2);
  for (const guide of await guides.all()) {
    await guide.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Check the license');
    await dialog.getByRole('link', { name: /Browse preview cards/ }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL('/#models');
  }
  const questions = page.locator('details');
  expect(await questions.count()).toBeGreaterThanOrEqual(4);
  for (const item of await questions.all()) {
    await item.locator('summary').click();
    await expect(item.locator('p')).toBeVisible();
    await item.locator('summary').click();
    await expect(item.locator('p')).toBeHidden();
  }
});
