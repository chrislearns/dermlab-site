import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
import { dirname } from 'node:path';
import { specialties } from './review/specialties.mjs';
import { projectPages, projectPath } from '../account/project-routes.mjs';

const check = process.argv.includes('--check');
const root = 'https://dermlab.ai';
const shell = readFileSync('account/index.html', 'utf8');
const review = readFileSync('account/review/index.html', 'utf8');
const seen = new Set();
const escape = (value) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
function save(path, contents) {
  assert(!seen.has(path));
  seen.add(path);
  if (check)
    assert.equal(readFileSync(path, 'utf8'), contents, 'Regenerate with node .github/project-links.mjs');
  const file = (check ? 'dist/client/' : '') + path;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents);
}

// Keep the applicant-facing copy and validation identical in the preview and the worker.
save('account/rejection-copy.mjs', readFileSync('.github/review/rejection-copy.mjs', 'utf8'));

// Keep physician options identical at the profile, API and database boundaries.
// The rules themselves are never copied into the static site.
save('account/specialties.mjs', readFileSync('.github/review/specialties.mjs', 'utf8'));
assert.deepEqual(specialties, [...new Set(specialties)].sort((a, b) => a.localeCompare(b, 'en')));
for (const name of specialties) assert.match(name, /^[a-zA-Z ,()/–-]+$/);
const rules = readFileSync('firestore.rules', 'utf8');
const marker = /\/\/ BEGIN SPECIALTIES[^]*?\/\/ END SPECIALTIES/;
assert.match(rules, marker);
const labels = specialties.map(value => value.replaceAll('(', '[(]').replaceAll(')', '[)]'));
// Firestore caps each pattern at 4096 characters. Keep generated lines short.
const expressions = [];
for (let i = 0; i < labels.length; i += 48)
  expressions.push("value.matches('^(" + labels.slice(i, i+48).join('|') + ")$')");
const allowed = "// BEGIN SPECIALTIES\n      return value is string && (\n        " +
  expressions.join(" ||\n        ") + ");\n      // END SPECIALTIES";
const nextRules = rules.replace(marker, () => allowed);
if (check) assert.equal(rules, nextRules, 'Refresh the specialty rules with node .github/project-links.mjs');
else if (rules !== nextRules) writeFileSync('firestore.rules', nextRules);

// Only approved public copy and site art belong in the static preview.
// Never copy project records, photos, participant names or invite data here.
function metadata(item, path) {
  const title = escape(item.title);
  const description = escape(item.description);
  const image = root + '/assets/' + item.image;
  return `<title>${title} · DermLab</title>
  <meta name="description" content="${description}">
  <link rel="canonical" href="${root + path}">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="DermLab">
  <meta property="og:title" content="${title}">
  <meta property="og:description" content="${description}">
  <meta property="og:url" content="${root + path}">
  <meta property="og:image" content="${image}">
  <meta property="og:image:type" content="image/jpeg">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="${title} at DermLab">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${title}">
  <meta name="twitter:description" content="${description}">
  <meta name="twitter:image" content="${image}">
  <meta name="twitter:image:alt" content="${title} at DermLab">`;
}

const withTitle = (html, head) => html.replace(/<title>[^<]+<\/title>/, () => head);
save(
  'messages/index.html',
  withTitle(shell, '<title>Messages · DermLab</title>'),
);
save(
  'projects/index.html',
  withTitle(
    shell,
    `<title>Research projects · DermLab</title>
  <meta name="description" content="Explore DermLab research projects and apply to contribute.">
  <meta property="og:title" content="DermLab research projects">
  <meta property="og:description" content="Explore current projects and apply to contribute to dermatology research.">`,
  ),
);

for (const page of projectPages) {
  for (const value of [page.id, page.slug, page.alias]) assert.match(value, /^[a-z0-9][a-z0-9-]{0,79}$/);
  assert(!['projects', 'messages', 'account', 'assets', 'dist'].includes(page.alias));
  assert.match(page.image, /^[a-z0-9-]+\.jpg$/);
  assert(readFileSync('assets/' + page.image).length > 0);
  const url = projectPath(page.id);
  assert.equal(url, '/projects/' + page.slug + '/');
  const head = metadata(page, url);
  save('projects/' + page.slug + '/index.html', withTitle(shell, head));
  if (page.id === 'derm1m-review')
    save('projects/' + page.slug + '/review/index.html', withTitle(review, head));
  save(
    page.alias + '/index.html',
    `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="robots" content="noindex,nofollow">
  <meta name="referrer" content="no-referrer">
  ${head}
  <link rel="icon" href="/assets/mark.svg">
  <style>body{margin:0;min-height:100svh;display:grid;place-items:center;background:#090909;color:#f6f4ef;font:18px system-ui}a{color:#ff9977;text-underline-offset:5px}</style>
  <script>location.replace('${url}')</script>
</head>
<body><main>DermLab · <a href="${url}">Open ${escape(page.title)}</a></main></body>
</html>
`,
  );
}
