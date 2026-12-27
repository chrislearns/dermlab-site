// Only public Firebase configuration and SDK modules are fetched. Never submit a login.
const { test, expect } = require('@playwright/test');
test('hosted Firebase bootstrap works with the production SDK', async ({ page, baseURL }) => {
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === baseURL ||
        (url.origin === 'https://www.gstatic.com' && url.pathname.startsWith('/firebasejs/')) ||
        url.href === 'https://dermlab-223b5.firebaseapp.com/__/firebase/init.js') return route.continue();
    return route.abort();
  });
  await page.goto('/account/');
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible({ timeout: 15000 });
  await expect(page.locator('#profile')).toBeHidden();
});

test('the real SDK shows the signed-out boundary on direct review links', async ({page}) => {
  await page.goto('/account/review/');
  await expect(page.locator('#status')).toContainText('Sign in to your verified account', {timeout:15000});
  await expect(page.locator('#review')).toBeEmpty();
});
