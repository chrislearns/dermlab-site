// Render the public share card from the site's own wordmark, fonts and artwork.
import { chromium } from '@playwright/test';
import { pathToFileURL } from 'node:url';

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, offline: true });
  await page.goto(pathToFileURL(process.cwd() + '/account/agreement-v2.html').href);
  await page.setContent(`<!doctype html><meta charset="utf-8"><base href="../assets/">
    <style>
      @font-face{font-family:DM;src:url(sans.woff2);font-weight:100 900}
      @font-face{font-family:Display;src:url(display.woff2);font-style:italic;font-weight:500}
      *{margin:0}
      body{height:630px;color:#f9f7f2;font:450 43px/1.13 DM,sans-serif;letter-spacing:-.05em;
        background:linear-gradient(90deg,#070505 4%,#080505df 34%,#09060542 88%),
        linear-gradient(20deg,#0a0506aa,transparent 64%),#100e0d url(2.webp) right center/cover no-repeat}
      main{padding:68px 80px}
      header{display:flex;gap:14px;align-items:center;font-weight:540}
      h1{margin:112px 0 15px;font-size:136px;letter-spacing:-.068em;font-weight:455;line-height:1}
      em{margin-left:9px;font:italic 500 148px/1 Display;letter-spacing:-.06em;color:#ff9879}
      p{max-width:760px;font:430 44px/1.18 DM;letter-spacing:-.023em;text-wrap:balance;color:#f0e8e2}
    </style>
    <main><header><img alt="" src="mark.svg" width="52">DermLab</header>
    <h1>Derm1M <em>Review</em></h1>
    <p>Help decide which photos belong in a dermatology dataset.</p></main>`);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await document.querySelector('img').decode();
    const photo = new Image();
    photo.src = '2.webp';
    await photo.decode();
    if (!document.fonts.check('450 43px DM') || document.body.scrollHeight > 630)
      throw Error('Check share card layout');
  });
  await page.screenshot({ path: 'assets/derm1m-review-v1.jpg', quality: 94 });
} finally {
  await browser.close();
}
