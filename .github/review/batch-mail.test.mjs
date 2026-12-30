import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createService } from './review.mjs';
import { projectMembers } from './members.mjs';
import { batchMailId, deliverBatchMail, queueBatchPage } from './batch-mail.mjs';
import { taskDefinition, mailWorker } from './mail-worker.mjs';
import { batchNotice, day } from './mail-template.mjs';

assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(localhost|127\.0\.0\.1):\d+$/);
const app = initializeApp({ projectId: 'demo-dermlab-batch-mail' });
const db = getFirestore(app);
after(() => deleteApp(app));
const deny = (promise, status = 403) => assert.rejects(promise, (e) => e.status === status);

async function fixture() {
  const project = randomUUID(),
    task = 'relevance',
    batch = '01';
  const root = db.doc('projects/' + project),
    ref = root.collection('tasks').doc(task);
  const release = ref.collection('batches').doc(batch);
  const campaign = ref.collection('batchAnnouncements').doc(batch);
  const page = campaign.collection('pages').doc('0');
  const settings = db.doc('approvalMail/settings'),
    quota = db.doc('approvalMail/quota');
  const application = (uid) => root.collection('applications').doc(uid);
  const reviewer = (uid) => root.collection('reviewers').doc(uid);
  let time = Date.now();
  const now = () => time;
  const data = db.batch();
  const accepted = { status: 'accepted', decidedAt: new Date(), email: 'stale@example.test' };
  const user = { uid: 'releaseAdmin', email: 'admin@example.test', email_verified: true };
  const profile = {
    agreement: { version: 2, acceptedAt: new Date() },
    country: 'US',
    state: 'MD',
    phone: '+12125550123',
  };
  data.set(root, { status: 'active', name: 'Example & Research', privacy: 'public' });
  data.set(ref, { openBatches: ['01'], current: '01', activeVersion: 1 });
  data.set(release, { status: 'open', openedAt: new Date(), size: 1614, staged: 1614 });
  data.set(settings, { enabled: true, batchAnnouncementsEnabled: true });
  data.set(quota, { reservations: [] });
  for (const uid of ['releaseAdmin', 'staff', 'member']) data.set(db.doc('profiles/' + uid), profile);
  data.set(db.doc('projectAdmins/releaseAdmin'), {});
  data.set(reviewer('staff'), {});
  data.set(reviewer('overlap'), {});
  for (const uid of ['member', 'overlap', 'releaseAdmin']) data.set(application(uid), accepted);
  for (const status of ['pending', 'rejected', 'revoked'])
    data.set(application(status), { ...accepted, status });
  data.set(application('removed'), { ...accepted, revokedAt: new Date() });
  data.set(root.collection('invitations').doc('guest'), {});
  await data.commit();
  const run = createService({
    db,
    projects: { [project]: [{ id: task, name: 'screening' }] },
    store: { counts: { '00': 2, '01': 1614 } },
    clock: now,
  });
  const call = (action, extra = {}, actor = {}) =>
    run({ ...user, ...actor }, { project, task, batch, admin: true, action, ...extra });
  const preview = (extra, actor) => call('previewBatchEmail', extra, actor);
  const send = (confirm, extra, actor) => call('sendBatchEmail', { confirm, ...extra }, actor);
  const account = (uid) => ({ uid, email: uid + '@example.test', emailVerified: true });
  const sent = [],
    jobs = new Map();
  const services = {
    now,
    lookup: async (uid) => account(uid),
    enqueue: async (id, job, at) => jobs.set(id, { job, at }),
    submit: async (...args) => {
      sent.push(args);
      return { status: 'submitted', providerId: randomUUID() };
    },
  };
  const job = (uid) => ({ uid, batch, project, task, page: '0' });
  return {
    project,
    user,
    task,
    batch,
    root,
    campaign,
    page,
    ref,
    release,
    settings,
    quota,
    application,
    reviewer,
    accepted,
    account,
    preview,
    send,
    services,
    job,
    jobs,
    sent,
    now,
    advance: (ms) => (time += ms),
    confirm: async () => send((await preview()).preview),
    queue: () => queueBatchPage(db, page.path, services.enqueue, now),
    deliver: (uid) => deliverBatchMail(db, job(uid), services),
  };
}

async function groupFixture() {
  const f = await fixture();
  const { project, task, ref, user } = f;
  const members = projectMembers(db, { [project]: [{ id: task }] }, {}, f.now);
  const mediaHash = 'b'.repeat(64);
  await ref.update({ tutorialUrl: 'gs://dermlab-223b5-derm1m-archive/tutorials/' + project + '/' + task + '/' + mediaHash + '.mp4' });
  await f.settings.update({ memberEmailsEnabled: true });
  const draft = {
    project, draft: randomUUID(), accounts: ['overlap', 'member'], group: { onboarded: false, reviewed: false },
    subject: 'Getting started & next steps', body: 'Hi everyone,\n\nTry <five> photos today.',
  };
  const campaigns = ref.collection('batchAnnouncements');
  const preview = (fields = {}, actor = {}) =>
    members({ ...user, ...actor }, { ...draft, action: 'previewMemberEmail', ...fields });
  const send = (confirm, fields = {}, actor = {}) =>
    members({ ...user, ...actor }, { ...draft, action: 'sendMemberEmail', confirm, ...fields });
  const queued = async () => {
    const plan = await preview();
    const result = await send(plan.preview);
    const [campaign] = (await campaigns.get()).docs;
    const [page] = (await campaign.ref.collection('pages').get()).docs;
    assert.equal(await queueBatchPage(db, page.ref.path, f.services.enqueue, f.now), 'queued');
    return { result, campaign, page, plan };
  };
  return { ...f, draft, preview, send, campaigns, queued, list: () => members(user, {project}),
    start: uid => ref.collection('totals').doc(uid).set({count: 1}),
    finish: uid => ref.collection('acknowledgements').doc(uid).set({
      requirements: { watchTutorial: { mediaHash, revision: 1, durationMs: 500, watchedMs: 500, completedAt: new Date() } },
    }),
    deliver: uid => deliverBatchMail(db, [...f.jobs.values()].find(v => v.job.uid === uid).job, f.services),
  };
}

test('member email requires an authorized preview of the exact selected accounts and text', async () => {
  const f = await groupFixture();
  assert.equal((await f.list()).canEmailMembers, true);
  await f.settings.update({ memberEmailsEnabled: false });
  assert.equal((await f.list()).canEmailMembers, undefined);
  await deny(f.preview(), 409);
  await f.settings.update({ memberEmailsEnabled: true });
  await deny(f.preview({}, {uid:'member'}));
  await deny(f.preview({}, {uid:'staff'}));
  await deny(f.preview({}, {email_verified:false}));
  for (const edit of [
    {to: 'other@example.test'}, {html:'<div>'}, {subject:'a\nbcc: person'}, {subject:' '}, {body:'  '},
    {body:'visit https://example.test'}, {body:'x'.repeat(3001)}, {group:{unknown:true}}, {group:{reviewed:'false'}},
    {accounts:[]}, {accounts:['member','member']}, {accounts:['other@example.test']}, {project:'other'},
  ]) await deny(f.preview(edit), 400);
  for (const uid of ['staff', 'guest', 'removed', 'rejected', 'pending', 'revoked'])
    await deny(f.preview({accounts:[uid]}), 409);
  const plan = await f.preview();
  assert.equal(plan.queued, false);
  assert.equal(plan.total, 2);
  assert.equal(plan.model.intro, f.draft.body);
  assert.doesNotMatch(JSON.stringify(plan), /example\.test/);
  await deny(f.send(undefined), 400);
  for (const edit of [{subject:'Revised'}, {body:'Changed'}, {group:{}}, {accounts:['releaseAdmin','member']}, {draft:randomUUID()}])
    await deny(f.send(plan.preview, edit), 409);
  await deny(f.send(plan.preview, {}, {uid:'staff'}));
  await f.application('member').update({decidedAt:new Date(f.now() + 3000)});
  await deny(f.send(plan.preview), 409);
  const fresh = await f.preview();
  await f.start('member');
  await deny(f.send(fresh.preview), 409);
  assert.equal((await f.campaigns.get()).size, 0);
  assert.equal(f.sent.length, 0);
});

test('a confirmed group email queues once, uses verified individual addresses and skips obsolete reminders', async () => {
  const f = await groupFixture();
  const {result, plan, campaign, page} = await f.queued();
  assert.match(campaign.id, /^members-[a-f0-9]{64}$/);
  assert.deepEqual(page.get('accounts'), ['member','overlap']);
  assert.equal((await f.release.get()).get('announcementQueued'), undefined);
  assert.equal(f.jobs.size, 2);
  assert.equal(f.sent.length, 0);
  await f.start('overlap');
  assert.deepEqual(await f.send(plan.preview), result);
  await deny(f.send(plan.preview, {body:'New text'}), 409);
  assert.equal((await f.ref.collection('operations').get()).size, 1);
  assert.equal(await f.deliver('overlap'), 'suppressed');
  const [id, {job}] = [...f.jobs.entries()].find(([,v])=>v.job.uid === 'member');
  assert.deepEqual(JSON.parse(Buffer.from(taskDefinition(id,job).httpRequest.body, 'base64')), job);
  assert.equal(await f.deliver('member'), 'submitted');
  assert.equal(await f.deliver('member'), 'ignored');
  assert.equal(await deliverBatchMail(db, {...job,uid:'releaseAdmin'}, f.services), 'ignored');
  assert.equal(f.sent.length, 1);
  const audit = (await db.doc('emailLog/' + id).get()).data();
  assert.equal(audit.recipient, 'member@example.test');
  assert.equal(audit.templateId, 5);
  assert.equal(audit.kind, 'member-email');
  assert.equal(audit.subject, f.draft.subject);
  assert.ok(audit.text.includes(f.draft.body));
  assert.match(audit.html, /Hi everyone,<br><br>Try &lt;five&gt;/);
  assert.doesNotMatch(audit.html, /<five>|overlap|example\.test/);
});

test('member mail rechecks consent, status, milestones and sender authorization at dispatch', async () => {
  for (const change of [
    f => f.finish('member'),
    f => f.application('member').update({revokedAt:new Date()}),
    f => f.application('member').update({decidedAt:new Date(f.now()+5000)}),
    f => f.settings.update({memberEmailsEnabled:false}),
    f => db.doc('projectAdmins/' + f.user.uid).delete(),
  ]) {
    const f = await groupFixture();
    await f.queued();
    await change(f);
    assert.equal(await f.deliver('member'), 'suppressed');
    assert.equal(f.sent.length, 0);
  }
});

test('large selections use private roster pages and retain precisely the chosen milestone', async () => {
  const f = await groupFixture();
  const accounts = Array.from({length:205}, (_, i) => 'person-' + i);
  const batch = db.batch();
  for (const id of accounts) batch.set(f.application(id), f.accepted);
  await batch.commit();
  const input = { accounts, group: {reviewed:false} };
  const plan = await f.preview(input);
  const results = await Promise.all([f.send(plan.preview, input), f.send(plan.preview, input)]);
  assert.deepEqual(results[0], results[1]);
  const [campaign] = (await f.campaigns.get()).docs;
  const pages = await campaign.ref.collection('pages').get();
  assert.equal(pages.size, 6);
  assert.deepEqual(pages.docs.flatMap(page => page.get('accounts')), accounts.sort());
  assert.equal((await f.ref.collection('operations').get()).size, 1);
  assert.ok(pages.docs.at(-1).get('schedule')[0] > f.now());
  assert.equal(f.sent.length, 0);
});

test('batch email requires release authority and a current preview. It never sends on release or preview', async () => {
  const f = await fixture();
  await deny(f.preview({ admin: false }));
  await deny(f.preview({}, { uid: 'member' }));
  await deny(f.preview({}, { uid: 'staff' }));
  await deny(f.preview({}, { email_verified: false }));
  await deny(f.preview({ batch: '00' }), 409);
  await deny(f.preview({ to: ['recipient@example.test'] }), 400);
  for (const status of ['paused', 'complete', 'staging']) {
    await f.release.update({ status });
    await deny(f.preview(), 409);
  }
  await f.release.update({ status: 'open' });
  await f.settings.update({ batchAnnouncementsEnabled: false });
  await deny(f.preview(), 409);
  await f.settings.update({ batchAnnouncementsEnabled: true });
  const plan = await f.preview();
  assert.equal(plan.total, 4);
  assert.equal(plan.available, 100);
  assert.ok(!plan.queued);
  assert.match(plan.model.intro, /1,614 new photos/);
  assert.doesNotMatch(JSON.stringify(plan), /stale@example|releaseAdmin|overlap|pending|staff|emailVerified/);
  assert.equal((await f.campaign.get()).exists, false);
  assert.equal((await f.page.get()).exists, false);
  await deny(f.send(undefined), 400);
  await deny(f.send('0'.repeat(64)), 409);
  await deny(f.send(plan.preview, { html: 'inject' }), 400);
  await deny(f.send(plan.preview, {}, { uid: 'staff' }));
  await f.application('member').update({ status: 'revoked' });
  await f.application('replacement').set(f.accepted);
  await deny(f.send(plan.preview), 409);
  const refreshed = await f.preview();
  await f.root.update({ name: 'New name' });
  await deny(f.send(refreshed.preview), 409);
  const next = await f.preview();
  await f.release.update({ status: 'paused' });
  await deny(f.send(next.preview), 409);
  assert.equal((await f.campaign.get()).exists, false);
  assert.equal(f.sent.length, 0);
});

test('batch email has one fixed audience and one launch across admin retries, double clicks and event retries', async () => {
  const f = await fixture();
  const { preview } = await f.preview();
  const responses = await Promise.all([f.send(preview), f.send(preview)]);
  assert.deepEqual(responses[0], responses[1]);
  assert.equal(responses[0].queued, true);
  assert.equal((await f.ref.collection('operations').get()).size, 1);
  assert.ok((await f.release.get()).get('announcementQueued'));
  assert.equal(f.sent.length, 0);
  assert.deepEqual((await f.page.get()).get('accounts'), ['member', 'overlap', 'releaseAdmin', 'staff']);
  await f.application('afterSend').set(f.accepted);
  assert.equal(await f.queue(), 'queued');
  assert.equal(await f.queue(), 'ignored');
  assert.equal(f.jobs.size, 4);
  assert.equal(await f.deliver('afterSend'), 'ignored');
  assert.equal(await f.deliver('guest'), 'ignored');
  await f.root.update({ name: 'An edited project name' });
  for (const [id, { job }] of f.jobs) {
    const task = taskDefinition(id, { ...job, email: 'never@example.test' });
    assert.equal(task.httpRequest.url, task.httpRequest.oidcToken.audience + '/batch-send');
    assert.deepEqual(JSON.parse(Buffer.from(task.httpRequest.body, 'base64')), job);
    assert.equal(await f.deliver(job.uid), 'submitted');
    assert.equal(await f.deliver(job.uid), 'ignored');
    const email = (await db.doc('emailLog/' + id).get()).data();
    assert.equal(email.kind, 'batch-announcement');
    assert.equal(email.templateId, 2);
    assert.equal(email.recipient, f.account(job.uid).email);
    assert.equal(email.subject, responses[0].model.subject);
    assert.ok(email.text.includes(responses[0].model.intro));
    assert.match(email.html, /Example &amp; Research/);
    assert.doesNotMatch(email.html, /edited project|stale@example|unrelated|<script/);
    assert.equal(email.announcedBy, 'releaseAdmin');
  }
  assert.equal((await f.preview()).submitted, 4);
  assert.deepEqual(
    f.sent.map((row) => row[1]).sort(),
    ['member', 'overlap', 'releaseAdmin', 'staff'].map((uid) => f.account(uid).email),
  );
  const derm = batchNotice('derm1m-review', { privacy: 'private', name: 'Sensitive project' }, 1);
  assert.equal(derm.model.url, 'https://dermlab.ai/projects/derm1m-review/');
  assert.doesNotMatch(derm.model.subject, /Sensitive/);
  assert.match(derm.message.text, /1 new photo to/);
});

test('batch emails recheck active verified accounts, distinct addresses, project roles and open releases at dispatch', async () => {
  const f = await fixture();
  await f.confirm();
  await f.reviewer('staff').delete();
  await f.application('member').update({ status: 'revoked' });
  assert.equal(await f.deliver('staff'), 'suppressed');
  assert.equal(await f.deliver('member'), 'suppressed');
  f.services.lookup = async (uid) => ({ ...f.account(uid), email: 'One@Example.test' });
  assert.equal(await f.deliver('overlap'), 'submitted');
  f.services.lookup = async (uid) => ({ ...f.account(uid), email: 'one@example.test' });
  assert.equal(await f.deliver('releaseAdmin'), 'suppressed');
  assert.equal(f.sent.length, 1);
  assert.equal((await f.preview()).suppressed, 3);
  for (const update of [
    (f) => f.release.update({ status: 'complete' }),
    (f) => f.release.update({ status: 'paused' }),
    (f) => f.root.update({ status: 'archived' }),
    (f) => f.settings.update({ batchAnnouncementsEnabled: false }),
    (f) => f.settings.update({ enabled: false }),
    (f) => {
      f.services.lookup = async (uid) => ({ ...f.account(uid), emailVerified: false });
    },
    (f) => {
      f.services.lookup = async (uid) => ({ ...f.account(uid), disabled: true });
    },
    (f) => {
      f.services.lookup = async () => {
        throw { code: 'auth/user-not-found' };
      };
    },
  ]) {
    const g = await fixture();
    await g.confirm();
    await update(g);
    assert.equal(await g.deliver('member'), 'suppressed');
    assert.equal(g.sent.length, 0);
  }
});

test('batch mail pages cover larger rosters, schedule overflow and enforce the actual shared limit on each try', async () => {
  const f = await fixture();
  const batch = db.batch();
  for (let i = 0; i < 80; i++) batch.set(f.application('other' + i), f.accepted);
  await batch.commit();
  await f.quota.set({ reservations: Array(98).fill(f.now() - day / 2) });
  const preview = await f.preview();
  assert.equal(preview.available, 2);
  assert.equal(preview.total, 84);
  await f.send(preview.preview);
  const pages = await f.campaign.collection('pages').get();
  assert.equal(pages.size, 3);
  for (const page of pages.docs) await queueBatchPage(db, page.ref.path, f.services.enqueue, f.now);
  assert.equal(f.jobs.size, 84);
  const waiting = [...f.jobs.values()].filter((j) => j.at);
  assert.equal(waiting.length, 82);
  const { job, at } = waiting[0];
  assert.ok(at > f.now() && at < f.now() + day);
  assert.equal(taskDefinition(batchMailId(job), job, at).scheduleTime, new Date(at).toISOString());
  await f.quota.set({ reservations: Array(100).fill(f.now()) });
  assert.equal(await f.deliver('member'), 'limited');
  assert.equal(f.sent.length, 0);
  f.advance(day + 2);
  assert.equal(await f.deliver('member'), 'submitted');
  assert.equal(f.sent.length, 1);
});

test('batch mail uses one quota slot and one receipt across lost responses, retries and failures', async () => {
  const f = await fixture();
  await f.confirm();
  const id = batchMailId(f.job('member'));
  const mail = db.doc('emailLog/' + id);
  const sent = [];
  f.services.submit = async (key) => {
    sent.push(key);
    throw Error('Connection interrupted');
  };
  await assert.rejects(f.deliver('member'));
  assert.equal(await f.deliver('member'), 'retry');
  assert.equal((await mail.get()).get('kind'), 'batch-announcement');
  await mail.update({ providerId: randomUUID(), deliveryStatus: 'delivered' });
  assert.equal(await f.deliver('member'), 'submitted');
  assert.equal(await f.deliver('member'), 'ignored');
  assert.deepEqual(sent, [id]);
  assert.equal((await f.preview()).submitted, 1);
  assert.equal((await f.quota.get()).get('reservations').length, 1);
  await assert.rejects(f.deliver('overlap'));
  f.advance(23 * 3600000);
  assert.equal(await f.deliver('overlap'), 'check-receipt');
  assert.equal((await f.preview()).uncertain, 1);
  f.services.submit = async () => ({ status: 'failed' });
  assert.equal(await f.deliver('staff'), 'failed');
  assert.equal(await f.deliver('staff'), 'ignored');
  assert.equal((await f.preview()).failed, 1);
});

test('batch mail routes require the exact creation path, queue and task identity', async (t) => {
  const f = await fixture();
  await f.confirm();
  const server = mailWorker(db, f.services);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const post = async (path, headers, body = '') =>
    (await fetch('http://127.0.0.1:' + server.address().port + path, { method: 'POST', headers, body })).status;
  const event = {
    'ce-type': 'google.cloud.firestore.document.v1.created',
    'ce-project': 'dermlab-223b5',
    'ce-database': '(default)',
    'ce-document': f.page.path,
  };
  assert.equal(
    await post('/batch-event', { ...event, 'ce-type': 'google.cloud.firestore.document.v1.updated' }),
    400,
  );
  assert.equal(await post('/batch-event', { ...event, 'ce-document': f.application('member').path }), 204);
  assert.equal(f.jobs.size, 0);
  assert.equal(await post('/batch-event', event, 'ignored'), 204);
  assert.equal(f.jobs.size, 4);
  const job = f.job('member');
  const headers = { 'x-cloudtasks-queuename': 'dermlab-approvals', 'x-cloudtasks-taskname': batchMailId(job) };
  assert.equal(await post('/batch-send', {}, JSON.stringify(job)), 403);
  assert.equal(await post('/batch-send', headers, JSON.stringify({ ...job, uid: 'staff' })), 400);
  assert.equal(await post('/batch-send', headers, JSON.stringify(job)), 204);
  assert.equal(f.sent.length, 1);
});
