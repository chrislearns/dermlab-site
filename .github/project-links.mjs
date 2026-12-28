import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';

// The public slugs stay fixed even if the project route or project ID changes.
const aliases = new Map([
  ['derm1m-review', 'derm1m-review'],
]);
const destination = project => '/account/#project/' + project;
const check = process.argv.includes('--check');

for (const [slug, project] of aliases) {
  for (const id of [slug, project]) assert.match(id, /^[a-z0-9][a-z0-9-]{0,79}$/);
  assert(!['account','assets','dist'].includes(slug));
  const path = slug + '/index.html';
  const url = destination(project);
  const page = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="robots" content="noindex,nofollow">
  <meta name="referrer" content="no-referrer">
  <title>Open project · DermLab</title>
  <link rel="icon" href="/assets/mark.svg">
  <style>body{margin:0;min-height:100svh;display:grid;place-items:center;background:#090909;color:#f6f4ef;font:18px system-ui}a{color:#ff9977;text-underline-offset:5px}</style>
  <script>location.replace('${url}')</script>
  <noscript><meta http-equiv="refresh" content="0;url=${url}"></noscript>
</head>
<body><main>DermLab · <a href="${url}">Open project</a></main></body>
</html>
`;
  if (check) assert.equal(readFileSync(path, 'utf8'), page, 'Regenerate links with node .github/project-links.mjs');
  const directory = check ? 'dist/client/' : '';
  mkdirSync(directory + slug, { recursive: true });
  writeFileSync(directory + path, page);
}
