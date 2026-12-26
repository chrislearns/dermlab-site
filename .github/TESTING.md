# DermLab regression tests

For each user-facing change, add or update a test in the same pull request. For bug fixes, exercise the failing case. Keep the tests in sync with the routes as new pages ship.

- site.spec.js checks public navigation, static artwork, cards, downloads, the release guide and FAQs.
- account.spec.js loads the actual account page with simulated Firebase responses. The separate bootstrap test loads the public SDK and the hosted configuration, then stops at the sign-in button. No Google popup, email delivery or production database is involved. Check real OAuth separately with a test account when provider settings change.
- firestore.test.cjs uses the Firestore emulator with a demo project to exercise the repository rules.

## Run from the repository root

Use Node 22, Python 3 and Java 21. On Linux, add --with-deps to the Chromium install if browser libraries are missing.

```sh
mkdir -p dist/client
cp -R index.html style.css lab.js assets account dist/client/
npm install --no-save --no-package-lock --ignore-scripts @playwright/test@1.58.2
npx playwright install chromium
npx playwright test --config .github/playwright.config.js
npm install --no-save --no-package-lock --ignore-scripts firebase@11.10.0 @firebase/rules-unit-testing@4.0.1 firebase-tools@14.12.1 eventsource-parser@3.1.1
npx firebase emulators:exec --only firestore --project demo-dermlab "node --test .github/firestore.test.cjs"
```

Both checks run on pull requests targeting main and pushes to main. Review the results before merging. GitHub Pages publishes from main. The separate Firebase deployment stays conditional on its existing enable flag.

The same emulator suite covers [project intake, review and membership](PROJECTS.md).
The dedicated Firestore release job uses keyless authentication on main after both checks pass.
It reads the active rules back and compares them to the merged file. Only the separate
Firebase Hosting job stays behind the hosting flag.
