// No Firebase CLI installation or long-lived credentials in the deployment job.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const project = 'projects/dermlab-223b5';
const release = project + '/releases/cloud.firestore';
const content = readFileSync('firestore.rules', 'utf8');
const file = { name: 'firestore.rules', content };
const token = process.env.RULES_TOKEN;
delete process.env.RULES_TOKEN;
if (!token || process.env.GITHUB_EVENT_NAME !== 'push' || process.env.GITHUB_REF !== 'refs/heads/main')
  throw Error('Requires a main branch release');

async function request(path, method = 'GET', body) {
  if (!path.startsWith(project + '/')) throw Error('Unexpected rules resource');
  const response = await fetch('https://firebaserules.googleapis.com/v1/' + path, {
    method, redirect: 'error',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw Error(method + ' ' + path + ' returned ' + response.status);
  return response.json();
}

async function live() {
  const { rulesetName } = await request(release);
  const { source } = await request(rulesetName);
  if (source.files.length !== 1 || source.files[0].name !== file.name)
    throw Error('Unexpected production rules layout');
  return { name: rulesetName, content: source.files[0].content };
}

const current = await live();
if (current.content !== content) {
  // A deployment-only fix can follow a failed release. Compare with the preceding
  // version on main, never with an intermediate commit from the feature branch.
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
  const changed = git('log', '-1', '--first-parent', '--format=%H', '--', 'firestore.rules').trim();
  const previous = git('show', changed + '^:firestore.rules');
  if (current.content !== previous) throw Error('Production differs from previous rules on main. Review before releasing.');
  const { name } = await request(project + '/rulesets', 'POST', { source: { files: [file] } });
  if ((await request(release)).rulesetName !== current.name) throw Error('Release changed during deployment');
  await request(release, 'PATCH', { release: { name: release, rulesetName: name } });
  for (let i = 0; i < 10; i++) {
    const check = await live();
    if (check.name === name && check.content === content) break;
    if (i === 9) throw Error('Release verification failed');
    await sleep(2000);
  }
}
console.log('Verified live Firestore rules for', process.env.GITHUB_SHA);
