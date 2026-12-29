import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import {
  approvalMessage,
  approvalId,
  queueApproval,
  deliverApproval,
  submitApproval,
} from './approval-mail.mjs';
import { eventPath, mailWorker, taskDefinition, mailServices } from './mail-worker.mjs';

assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(localhost|127\.0\.0\.1):\d+$/);
const app = initializeApp({ projectId: 'demo-dermlab-mail' });
const db = getFirestore(app);
after(() => deleteApp(app));

async function fixture() {
  const project = randomUUID(),
    uid = randomUUID(),
    attempt = 2;
  const job = { project, uid, attempt };
  const key = approvalId(job);
  const log = db.doc('approvalMail/' + key);
  const settings = db.doc('approvalMail/settings');
  const quota = db.doc('approvalMail/quota');
  const root = db.doc('projects/' + project);
  const entry = root.collection('applications').doc(uid);
  const email = 'approved@example.test';
  const account = { uid, email, emailVerified: true, disabled: false };
  let time = Date.now();
  const batch = db.batch();
  batch
    .set(root, { status: 'active' })
    .set(settings, { enabled: true, since: new Date(time - 2000) })
    .set(quota, { reservations: [] })
    .set(entry, {
      email,
      attempt,
      status: 'accepted',
      decidedAt: new Date(time - 1000),
      decidedBy: 'admin',
      submittedAt: new Date(time - 3000),
      answers: ['never sent'],
      firstName: 'never sent',
    });
  await batch.commit();
  const jobs = new Map(),
    sent = [];
  const services = {
    now: () => time,
    lookup: async () => account,
    enqueue: async (id, payload) => jobs.set(id, payload),
    submit: async (...args) => {
      sent.push(args);
      return { status: 'submitted', providerId: randomUUID() };
    },
  };
  return {
    job,
    log,
    key,
    root,
    entry,
    settings,
    quota,
    account,
    jobs,
    sent,
    services,
    advance: (ms) => (time += ms),
    run: () => deliverApproval(db, job, services),
    queue: () => queueApproval(db, entry.path, services.enqueue),
  };
}

test('approval template has a fixed sender, no external resources, and safe HTML and text links', () => {
  const { from, subject, text, html } = approvalMessage('derm1m-review');
  assert.equal(from, 'DermLab <notifications@dermlab.ai>');
  assert.match(subject, /approved for Derm1M Review/);
  for (const format of [text, html]) {
    assert.match(format, /Go to project/);
    assert.match(format, /https:\/\/dermlab\.ai\/projects\/derm1m-review\/["\s]/);
    assert.match(format, /tutorial/);
    assert.doesNotMatch(format, /<img|<script|tracking|invite|token|unsubscribe/i);
  }
  const other = approvalMessage('private-study');
  assert.doesNotMatch(other.subject, /private-study|Derm1M/);
  assert.match(other.text, /https:\/\/dermlab.ai\/projects\/\?project=private-study/);
  assert.throws(() => approvalMessage('"/><script>'));
  assert.throws(() => approvalId({ project: 'ok', attempt: 1 }));
});

test('only new approvals can be queued, even when events are delayed', async () => {
  const { queue, jobs, settings, entry, services } = await fixture();
  for (const status of ['pending', 'rejected', 'revoked']) {
    await entry.update({ status });
    assert.equal(await queue(), 'ignored');
  }
  await entry.update({ status: 'accepted' });
  await settings.update({ enabled: false });
  assert.equal(await queue(), 'ignored');
  await settings.update({ enabled: true, since: new Date() });
  assert.equal(await queue(), 'ignored');
  for (const path of [
    'profiles/someone',
    'projects/study/applications/uid/history/1',
    'projects/study/applications/bad email',
  ])
    assert.equal(await queueApproval(db, path, services.enqueue), 'ignored');
  assert.equal(jobs.size, 0);
});

test('concurrent callbacks, retries and redelivery produce only one durable receipt per approval', async () => {
  const { queue, job, jobs, sent, log, key, run, account, quota } = await fixture();
  assert.equal(await run(), 'ignored');
  await Promise.all([queue(), queue()]);
  assert.deepEqual([...jobs], [[key, job]]);
  await Promise.all([run(), run(), run()]);
  assert.deepEqual(sent, [[key, account.email, job.project, approvalMessage(job.project)]]);
  assert.equal(await queue(), 'duplicate');
  assert.equal(await run(), 'ignored');
  assert.equal((await quota.get()).data().reservations.length, 1);
  const receipt = (await log.get()).data();
  assert.equal(receipt.status, 'submitted');
  assert.equal(receipt.attempts, 1);
  assert.equal(JSON.stringify(receipt).includes(account.email), false);
  assert.notEqual(approvalId({ ...job, attempt: 3 }), key);
});

test('account and approval are checked again immediately before sending', async () => {
  for (const change of [
    (f) => f.entry.update({ status: 'revoked' }),
    (f) => f.entry.update({ attempt: 3 }),
    (f) => f.entry.update({ decidedAt: new Date() }),
    (f) => f.entry.update({ email: 'somebody@example.test' }),
    (f) => f.root.update({ status: 'archived' }),
    (f) => f.settings.update({ enabled: false }),
    (f) => (f.account.emailVerified = false),
    (f) => (f.account.disabled = true),
    (f) => (f.account.uid = 'other'),
    (f) =>
      (f.services.lookup = async () => {
        throw { code: 'auth/user-not-found' };
      }),
  ]) {
    const f = await fixture();
    await f.queue();
    await change(f);
    assert.equal(await f.run(), 'suppressed');
    assert.equal(f.sent.length, 0);
  }
});

test('free daily and monthly capacity defer excess approvals until a slot is available', async () => {
  for (const [count, age] of [
    [100, 0],
    [3000, 10 * 86_400_000],
  ]) {
    const f = await fixture();
    await f.queue();
    await f.quota.set({ reservations: Array(count).fill(f.services.now() - age) });
    assert.equal(await f.run(), 'limited');
    assert.equal(f.sent.length, 0);
    assert.equal((await f.log.get()).data().firstTry, undefined);
    f.advance(32 * 86_400_000);
    assert.equal(await f.run(), 'submitted');
  }
});

test('a definite rate limit can wait for more than one day without losing the approval', async () => {
  const f = await fixture();
  await f.queue();
  const submit = f.services.submit;
  f.services.submit = async () => ({ status: 'limited' });
  assert.equal(await f.run(), 'limited');
  assert.equal(await f.run(), 'limited');
  f.advance(25 * 3600_000);
  f.services.submit = submit;
  assert.equal(await f.run(), 'submitted');
});

test('ambiguous responses use one idempotency key and are never replayed after the safe window', async () => {
  const f = await fixture();
  await f.queue();
  const keys = [];
  f.services.submit = async (key) => {
    keys.push(key);
    throw Error('timeout');
  };
  await assert.rejects(f.run());
  assert.equal(await f.run(), 'retry');
  f.advance(65_000);
  await assert.rejects(f.run());
  assert.deepEqual(keys, [f.key, f.key]);
  f.advance(23 * 3600_000);
  assert.equal(await f.run(), 'check-receipt');
  assert.equal(await f.run(), 'ignored');
  assert.equal(keys.length, 2);
});

test('Cloud Tasks carries only identifiers and pins the authenticated target and queue', async () => {
  const f = await fixture();
  const task = taskDefinition(f.key, { ...f.job, email: 'sensitive', answers: ['sensitive'] });
  assert.deepEqual(JSON.parse(Buffer.from(task.httpRequest.body, 'base64')), f.job);
  assert.equal(task.httpRequest.url, task.httpRequest.oidcToken.audience + '/send');
  assert.match(
    task.httpRequest.url,
    /^https:\/\/dermlab-approval-mail-11533392174\.us-central1\.run\.app\/send$/,
  );
  assert.equal(task.name.split('/').pop(), f.key);
  const services = mailServices(
    { getAccessToken: async () => ({ access_token: 'fake' }) },
    {},
    async (url, opts) => {
      assert.equal(
        url,
        'https://cloudtasks.googleapis.com/v2/projects/dermlab-223b5/locations/us-central1/queues/dermlab-approvals/tasks',
      );
      assert.deepEqual(JSON.parse(opts.body), { task });
      return { status: 409, ok: false };
    },
  );
  await services.enqueue(f.key, f.job);
});

test('provider is called with one verified recipient, redirects off, and a stable deduplication key', async () => {
  const f = await fixture();
  const receipt = randomUUID();
  const call = (status) =>
    submitApproval('test', f.key, f.account.email, f.job.project, async (url, options) => {
      assert.equal(url, 'https://api.resend.com/emails');
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers['Idempotency-Key'], 'approval/' + f.key);
      const body = JSON.parse(options.body);
      assert.deepEqual(body.to, [f.account.email]);
      assert.deepEqual(body.tags, [{ name: 'dermlab_id', value: f.key }]);
      assert.equal(body.cc, undefined);
      assert.equal(body.bcc, undefined);
      assert.doesNotMatch(body.html, /never sent/);
      return new Response(JSON.stringify({ id: receipt }), { status });
    });
  assert.deepEqual(await call(200), { status: 'submitted', providerId: receipt });
  assert.equal((await call(429)).status, 'limited');
  assert.equal((await call(422)).status, 'failed');
  await assert.rejects(call(503));
});

test('the private HTTP worker accepts only the expected event and the corresponding named task', async (t) => {
  const f = await fixture();
  const headers = {
    'ce-project': 'dermlab-223b5',
    'ce-database': '(default)',
    'ce-type': 'google.cloud.firestore.document.v1.updated',
    'ce-document': f.entry.path,
  };
  assert.equal(eventPath({ ...headers, 'ce-type': 'google.cloud.firestore.document.v1.created' }), null);
  assert.equal(eventPath({ ...headers, 'ce-project': 'other' }), null);
  assert.equal(
    eventPath({
      ...headers,
      'ce-project': undefined,
      'ce-source': '//firestore.googleapis.com/projects/dermlab-223b5/databases/(default)',
    }),
    f.entry.path,
  );
  assert.equal(eventPath({ ...headers, 'ce-project': undefined }), null);
  const server = mailWorker(db, f.services);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port;
  const post = async (path, h = {}, body = '') =>
    (await fetch(url + path, { method: 'POST', headers: h, body })).status;
  assert.equal(await post('/event'), 400);
  assert.equal(await post('/send'), 403);
  assert.equal(await post('/event', headers, 'not used'), 204);
  const taskHeaders = { 'x-cloudtasks-queuename': 'dermlab-approvals', 'x-cloudtasks-taskname': f.key };
  assert.equal(await post('/send', taskHeaders, JSON.stringify({ ...f.job, attempt: 3 })), 400);
  assert.equal(await post('/send', taskHeaders, JSON.stringify(f.job)), 204);
  assert.equal(f.sent.length, 1);
});
test('project fields are safe, logged before sending and frozen across retries', async () => {
  const f = await fixture();
  const config = {
    name: 'A & B',
    approvalEmail: { templateId: 1, welcome: 'Hello <team>', instructions: 'Finish the introduction.' },
  };
  await f.root.update(config);
  const msg = approvalMessage(f.job.project, config);
  assert.match(msg.html, /A &amp; B/);
  assert.match(msg.html, /Hello &lt;team&gt;/);
  assert.match(msg.text, /Finish the introduction/);
  assert.doesNotMatch(approvalMessage(f.job.project, { ...config, privacy: 'private' }).subject, /A & B/);
  assert.doesNotMatch(
    approvalMessage(f.job.project, { approvalEmail: { templateId: 1, welcome: 'https://example.org' } }).text,
    /example.org/,
  );
  await f.queue();
  const log = db.doc('emailLog/' + f.key);
  const submit = f.services.submit;
  f.services.submit = async () => {
    assert.equal((await log.get()).data().html, msg.html);
    throw Error('lost receipt');
  };
  await assert.rejects(f.run());
  await f.root.update({ name: 'Changed' });
  f.advance(65000);
  f.services.submit = submit;
  assert.equal(await f.run(), 'submitted');
  assert.deepEqual(f.sent[0][3], msg);
  const audit = (await log.get()).data();
  assert.equal(audit.attempts, 2);
  assert.equal(audit.providerId, (await f.log.get()).data().providerId);
  assert.equal(audit.recipient, f.account.email);
  assert.doesNotMatch(JSON.stringify(audit), /never sent/);
});

test('historical approvals require an operator receipt, a current approval and verified address', async () => {
  for (const change of ['valid', 'revoked', 'disabled', 'request-flag']) {
    const f = await fixture();
    await f.settings.update({ since: new Date() });
    assert.equal(await f.queue(), 'ignored');
    await f.log.create({
      decidedAt: (await f.entry.get()).data().decidedAt,
      status: 'queued',
      catchUp: change !== 'request-flag',
    });
    if (change === 'revoked') await f.entry.update({ revokedAt: new Date() });
    if (change === 'disabled') f.account.disabled = true;
    assert.equal(
      await deliverApproval(db, { ...f.job, catchUp: true }, f.services),
      change === 'valid' ? 'submitted' : 'suppressed',
    );
    assert.equal(await f.run(), 'ignored');
    assert.equal(f.sent.length, Number(change === 'valid'));
  }
});

async function rejected(reason = 'Update your role & dates.\nUse <current> training details.') {
  const f = await fixture();
  const rejectionEmail = { templateId: 3, projectName: 'Study & Research', reason };
  await f.settings.update({ rejectionSince: new Date(f.services.now() - 1500) });
  await f.entry.update({ status: 'rejected', rejectionEmail });
  const job = { ...f.job, decision: 'rejected' };
  const id = approvalId(job);
  return { ...f, job, id, rejectionEmail, deliver: () => deliverApproval(db, job, f.services) };
}

test('only confirmed new rejections queue a single template 3 message for the verified applicant', async () => {
  const f = await rejected();
  assert.notEqual(f.key, f.id);
  await Promise.all([f.queue(), f.queue()]);
  assert.deepEqual([...f.jobs], [[f.id, f.job]]);
  const task = taskDefinition(f.id, { ...f.job, reason: 'never sent', to: 'other@example.test' });
  assert.deepEqual(JSON.parse(Buffer.from(task.httpRequest.body, 'base64')), f.job);
  assert.throws(() => taskDefinition(f.key, f.job));
  assert.throws(() => approvalId({ ...f.job, decision: 'pending' }));
  assert.equal(await f.run(), 'ignored');
  await Promise.all([f.deliver(), f.deliver()]);
  assert.equal(f.sent.length, 1);
  const [id, to, project, msg] = f.sent[0];
  assert.deepEqual([id, to, project], [f.id, f.account.email, f.job.project]);
  assert.equal(msg.subject, 'An update on your DermLab application');
  assert.match(msg.html, /Study &amp; Research/);
  assert.match(msg.html, /role &amp; dates\.<br>Use &lt;current&gt;/);
  assert.ok(msg.text.includes(f.rejectionEmail.reason));
  assert.doesNotMatch(msg.html, /never sent|<current>|approved for|Welcome to/);
  assert.equal(await f.queue(), 'duplicate');
  const audit = (await db.doc('emailLog/' + id).get()).data();
  assert.equal(audit.kind, 'rejection');
  assert.equal(audit.templateId, 3);
  assert.equal(audit.attempt, 2);
  assert.equal(audit.html, msg.html);
  assert.equal(audit.status, 'submitted');
  assert.equal((await f.quota.get()).get('reservations').length, 1);
});

test('a blank reason omits the note and quota delays use the normal retry path', async () => {
  const f = await rejected('');
  await f.queue();
  await f.quota.set({ reservations: Array(100).fill(f.services.now()) });
  assert.equal(await f.deliver(), 'limited');
  assert.equal(f.sent.length, 0);
  f.advance(86400001);
  assert.equal(await f.deliver(), 'submitted');
  const msg = f.sent[0][3];
  assert.match(msg.text, /unable to accept/);
  assert.doesNotMatch(msg.html + msg.text, /Reason|undefined|🎉/);
});

test('no historical, disabled, unsigned, or unsafe rejection is enqueued', async () => {
  const f = await rejected();
  await f.settings.set({ enabled: true, since: new Date(1) });
  assert.equal(await f.queue(), 'ignored');
  await f.settings.update({ rejectionSince: new Date(f.services.now()) });
  assert.equal(await f.queue(), 'ignored');
  await f.settings.update({ rejectionSince: new Date(1), enabled: false });
  assert.equal(await f.queue(), 'ignored');
  await f.settings.update({ enabled: true });
  for (const reason of ['https://example.test', 'me@example.test', 'x'.repeat(601), '\u202e', false]) {
    await f.entry.update({ 'rejectionEmail.reason': reason });
    assert.equal(await f.queue(), 'ignored');
  }
  await f.entry.update({ rejectionEmail: null });
  assert.equal(await f.queue(), 'ignored');
  assert.equal(f.jobs.size, 0);
});

test('a reapplication or changed decision, account, address or project suppresses delayed rejection mail', async () => {
  for (const change of [
    f => f.entry.update({ attempt: 3, status: 'pending' }),
    f => f.entry.update({ attempt: 3, status: 'rejected' }),
    f => f.entry.update({ status: 'accepted' }),
    f => f.entry.update({ decidedAt: new Date() }),
    f => f.settings.update({ rejectionSince: new Date() }),
    f => f.root.update({ status: 'archived' }),
    f => (f.account.disabled = true),
    f => (f.account.emailVerified = false),
    f => (f.account.email = 'different@example.test'),
  ]) {
    const f = await rejected();
    assert.equal(await f.queue(), 'queued');
    await change(f);
    assert.equal(await f.deliver(), 'suppressed');
    assert.equal(f.sent.length, 0);
  }
});
