import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { spec, status, metadata } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const { GITHUB_SHA: sha, RUNTIME: runtime, IMAGE: repo } = process.env;
assert.equal(spec.template.spec.serviceAccountName, runtime);
const container = spec.template.spec.containers[0];
assert.equal(container.image, repo + ':' + sha);
assert.equal(container.env.find(v => v.name === 'RELEASE_SHA').value, sha);
assert.equal(status.latestCreatedRevisionName, status.latestReadyRevisionName);
assert.ok(status.traffic.some(r => r.percent === 100 && r.revisionName === status.latestReadyRevisionName));
assert.equal(new URL(status.url).protocol, 'https:');
const health = await fetch(status.url + '/health', { redirect: 'error' });
if (health.status === 403 && metadata.annotations?.['run.googleapis.com/invoker-iam-disabled'] !== 'true') {
  console.log('Cloud Run IAM requires operator configuration before Firebase browser checks.');
} else {
  assert.equal(health.status, 200);
  assert.equal((await health.json()).sha, sha);
  const response = await fetch(status.url + '/review', { method: 'POST', headers: { Origin: 'https://dermlab.ai' } });
  assert.equal(response.status, 401);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'https://dermlab.ai');
  console.log('Health, Firebase authentication boundary and browser origin verified.');
}
console.log('Ready', sha, status.latestReadyRevisionName, status.url);
