# DermLab regression tests

For each user-facing change, add or update a test in the same pull request. For bug fixes, exercise the failing case. Keep the tests in sync with the routes as new pages ship.

- site.spec.js checks public navigation, static artwork, research summaries, sign-up and collaboration links, and FAQs.
- account.spec.js loads the actual account page with simulated Firebase responses. The separate bootstrap test loads the public SDK and the hosted configuration, then stops at the sign-in button. No Google popup, email delivery or production database is involved. Check real OAuth separately with a test account when provider settings change.
- firestore.test.cjs uses the Firestore emulator with a demo project to exercise the repository rules.
- application-mail/notify.test.mjs checks delivery eligibility, retries and stale decisions with a fake sender. No email credentials are needed.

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

All three checks run on pull requests targeting main and pushes to main. Review the results before merging. GitHub Pages publishes from main. The separate Firebase deployment stays conditional on its existing enable flag.

The same emulator suite covers [project intake, review and membership](PROJECTS.md).
The dedicated Firestore release job uses keyless authentication on main after all three checks pass.
It reads the active rules back and compares them to the merged file. Only the separate
Firebase Hosting job stays behind the hosting flag.

## Private review service

Install the emulator as above, then run from the repository root.

```sh
npm ci --prefix .github/review --ignore-scripts
npm ci --prefix .github/application-mail --ignore-scripts
npx firebase emulators:exec --only firestore --project demo-dermlab "GCLOUD_PROJECT=demo-dermlab node --test .github/review/*.test.mjs .github/application-mail/*.test.mjs"
```

The tests use isolated fixtures. Review service tests, Firestore rules and Website tests gate the keyless main release. The reviewed container starts with a version check. Publish definition changes under a new version. Batches pin the original definition, random seed, object generations and tier coverage.

In Manage photo reviews, open Review tiers. By default, medical students cover Tier 1, residents cover Tier 2 and attendings cover Tier 3. An admin can also add residents to Tier 1 and attendings to either earlier tier. Save changes before confirming a future batch. Staging locks those settings. Changes never modify a batch that has already started.

The service uses each accepted application’s role. For people covering more than one tier it prioritizes the highest eligible round. Once the service delivers a preview, the reviewer cannot see that photo in a different tier or in adjudication, even after expiry or undo. A reservation alone or a failed preview does not restrict tier eligibility. The database rechecks the tier before serving images and accepting votes.

Use **Copy review link** to send the [member task](https://dermlab.ai/account/review/?project=derm1m-review&task=relevance). The link identifies a project and task. It carries no photo, assignment, credential, prior answer or admin mode. The recipient must sign in, complete a profile, accept the current agreement and have an approved application. When no batch has been released the queue is empty.

An unreleased batch has no assignments. Release requires an explicit confirmed ID in the admin view. An interrupted release resumes against the same inventory. Pausing blocks image retrieval and voting. A 15-minute lease belongs to one reviewer. If a lease expires without a vote, the same reviewer can receive the photo again at that tier. There is no change to the decision, contribution totals or vote history. Undo intentionally reopens only the latest answer while its action is still the last change to that photo. Another served assignment arriving after its tier closed earns one credit, outside the decision path.

Each 64-photo queue page stores server-only availability hints. Staging, assignment, decisions and undo write those hints atomically with their photos. The service skips pages the reviewer has already answered and rechecks the chosen photo inside the transaction. Undo clears the answer for that photo. The full-batch test covers concurrent assignments, expiry and reassignment of the last unanswered photo, a fully answered batch, an empty higher tier and direct client isolation.

Audit the private source join locally with `python3 .github/review/audit_pairs.py /path/to/derm1m`. A final No activates a reversible exclusion keyed by the revision and photo digest. Match every filename through the pinned private index before applying exclusions. Never commit the source files or individual labels.

## Project access and onboarding

The browser suite uses a three-second solid-color MP4 to exercise the native player, forward seeks, interrupted loading, server confirmation and explicit start. The service suite checks old acknowledgments, stale sessions, cross-account isolation, playback speed, media changes and completion across batches. The rules tests cover private progress and receipts, guest links without anonymous listing, independent applicant checks and per-admin proposal notifications. Use demo accounts and synthetic fixtures for these checks.
