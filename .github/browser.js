const { test: base, expect } = require('@playwright/test');

// Serve the exact release files locally. Never contact live authentication or storage.
const test = base.extend({
  page: async ({ page, baseURL }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => {
      if (response.status() >= 400) errors.push(response.status() + ' ' + response.url());
    });
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === baseURL) return route.continue();
      errors.push('Unexpected external request to ' + url.origin);
      return route.abort();
    });
    await use(page);
    expect(errors).toEqual([]);
  },
});

async function checkLayout(page) {
  await page.evaluate(() => document.fonts.ready.then(() => true));
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

module.exports = { test, expect, checkLayout };
