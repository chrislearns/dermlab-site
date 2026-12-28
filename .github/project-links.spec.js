const { test, expect } = require('./browser');
const { firebasePage } = require('./firebase-page');

test('the Derm1M short link opens the unlisted project directly with the usual application controls',async({page})=>{
  await firebasePage({page});
  await page.addInitScript(()=>{
    window.fakeFirebase.projects=[{id:'derm1m-review',name:'Derm1M Review',description:'Project details',
      privacy:'unlisted',status:'active',applicationMethod:'apply',eligibleUserTypes:['attending'],questions:[]}];
  });
  for (const suffix of ['', '/', '/?next=https://example.test/#untrusted']) {
    await page.goto('/derm1m-review'+suffix,{waitUntil:'commit'});
    await expect(page).toHaveURL('/account/#project/derm1m-review');
    await expect(page.locator('#title')).toHaveText('Derm1M Review');
    await expect(page.getByRole('button',{name:'Sign in to apply'})).toBeVisible();
    await expect(page.getByRole('link',{name:'Review photos'})).toHaveCount(0);
  }
});
