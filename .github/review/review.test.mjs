import sharp from 'sharp';
import { periods, contests, memberContests, leaderboardPreview } from './leaderboards.mjs';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { provision } from './batches.mjs';
import { messaging } from './messages.mjs';
import { projectMembers } from './members.mjs';
import { createService } from './review.mjs';
import { hash, task, screeningQuestion } from './policy.mjs';

assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(localhost|127\.0\.0\.1):\d+$/);
const app = initializeApp({ projectId: 'demo-dermlab' });
const db = getFirestore(app);
after(() => deleteApp(app));

const rejects = (promise, status = 403) => assert.rejects(promise, (e) => e.status === status);
async function fixture(samplePercent = [0, 0], size = 1, bucket) {
  const project = randomUUID();
  const projects = { [project]: [{ ...task, samplePercent }] };
  const root = db.collection('projects').doc(project);
  const ref = root.collection('tasks').doc('relevance');
  let now = Date.now();
  const store = {
    counts: { '00': size, '01': 1 },
    inventory: async (_, id) =>
      Array.from({ length: id === '00' ? size : 1 }, (_, i) => ({
        id: hash(id + '-' + i),
        generation: '1',
        key: 'fixture.jpg',
      })),
    preview: async () => Buffer.from('fixture'),
  };
  const schedule = periods([{project, task:'relevance', startsAt:'2000-01-01T00:00:00Z',
    endsBefore:'2100-01-01T00:00:00Z', prize:'Example gift'}]);
  const run = createService({ db, projects, store, bucket, schedule, clock: () => now });
  const uid = (name) => project + '-' + name;
  const application = (name) => root.collection('applications').doc(uid(name));
  const profile = (name) => db.collection('profiles').doc(uid(name));
  const call = (name, action, data = {}, override = {}) =>
    run(
      { uid: uid(name), email: 'fixture@example.org', email_verified: true, ...override },
      { project, task: 'relevance', action, admin: name === 'admin', ...data },
    );
  const admin = (action, data = {}) => call('admin', action, data);
  await root.set({ status: 'active', eligibleUserTypes: ['medical', 'resident', 'attending'] });
  await provision(db, projects);
  await db.collection('projectAdmins').doc(uid('admin')).set({ createdAt: new Date() });
  for (const name of ['a', 'b', 'c', 'd', 'e', 'resident', 'attending', 'admin']) {
    await profile(name).set({
      firstName: 'Test',
      qualification: name.length === 1 ? { type: 'medical' } :
        { type: name === 'resident' ? 'resident' : 'attending', specialty: 'Dermatology' },
      country: 'US', state: 'MD', phone: '+12025550123',
      lastName: name,
      agreement: { version: 2, acceptedAt: new Date() },
    });
    if (name !== 'admin')
      await application(name).set({
        status: 'accepted',
        decidedAt: new Date(),
        qualification: { type: name.length === 1 ? 'medical' : name },
      });
  }
  const release = (batch = '00') => admin('release', { batch, confirm: batch });
  const submit = (name, action, fields) => call(name, action, { batch: '00', version: 1, ...fields });
  const ack = (name) => submit(name, 'acknowledge', { revision: 1 });
  const lease = async (name) => {
    await ack(name);
    const result = await submit(name, 'next');
    if (result.token) assert.equal((await submit(name, 'image', result)).toString(), 'fixture');
    return result;
  };
  const vote = async (name, answer, assignment, requestId = randomUUID()) => {
    const { token } = assignment || (await lease(name));
    assert.ok(token, 'Expected assignment for ' + name);
    return submit(name, 'vote', { answer, token, requestId });
  };
  const undo = (name, vote, requestId = randomUUID()) => submit(name, 'undo', { vote, requestId });
  return {
    call,
    schedule,
    clock:()=>now,
    admin,
    submit,
    ack,
    lease,
    vote,
    undo,
    release,
    application,
    profile,
    uid,
    projects,
    ref,
    project,
    advance: (ms) => {
      now += ms;
    },
    store,
  };
}

test('private pre-release, immutable definitions, batch pinning, permissions and stale leases', async () => {
  const f = await fixture();
  assert.equal((await f.call('a', 'info')).status, 'unreleased');
  await rejects(f.call('a', 'dashboard'));
  await rejects(f.call('a', 'report'));
  await rejects(f.call('a', 'info', { admin: true }));
  await rejects(f.call('a', 'info', {}, { email_verified: false }));
  await rejects(f.call('stranger', 'info'));
  await f.profile('a').update({ country: '' });
  await rejects(f.call('a', 'info'));
  await f.profile('a').update({ country: 'US', state: '' });
  await rejects(f.call('a', 'info'));
  await f.profile('a').update({ state: 'NY', phone: '' });
  await rejects(f.call('a', 'info'));
  await f.profile('a').update({ phone: '+442079460123' });
  await rejects(f.admin('release', { batch: '00' }), 400);
  await rejects(f.call('a', 'release', { batch: '00', confirm: '00' }));
  await f.release();
  await rejects(f.release('01'), 409);
  await rejects(f.submit('a', 'next'), 409);
  await f.ack('a');
  assert.equal((await f.call('a', 'info')).acknowledged, true);
  const lease = await f.submit('a', 'next');
  assert.equal((await f.submit('a', 'next')).token, lease.token);
  await rejects(f.vote('a', 'yes', lease), 409);
  await rejects(f.submit('b', 'image', lease), 409);
  await f.application('a').update({ status: 'revoked' });
  await rejects(f.submit('a', 'image', lease));
  await f.application('a').update({ status: 'accepted' });
  await f.profile('a').update({ qualification: { type: 'attending' } });
  await rejects(f.call('a','info'));
  await f.profile('a').update({ 'qualification.specialty': 'Dermatology' });
  assert.equal((await f.call('a', 'info')).tier, 1);
  await f.admin('pause', { batch: '00' });
  await rejects(f.submit('a', 'image', lease), 409);
  await f.admin('resume', { batch: '00' });
  assert.ok(await f.submit('a', 'image', lease));
  await f.profile('a').update({ 'agreement.version': 1 });
  await rejects(f.vote('a', 'yes', lease));
  await f.profile('a').update({ 'agreement.version': 2 });
  f.advance(901000);
  await rejects(f.vote('a', 'yes', lease), 409);
  const retry = await f.lease('a');
  assert.ok(retry.token && retry.token !== lease.token);
  const definitions = f.projects[f.project];
  await assert.rejects(
    provision(db, { [f.project]: [{ ...definitions[0], name: 'changed' }] }),
    /new task version/,
  );
  f.projects[f.project] = [
    { ...definitions[0], version: 2 },
    { ...task, id: 'second' },
  ];
  await provision(db, f.projects);
  const pinned = await f.call('a', 'info');
  assert.equal(pinned.version, 1);
  assert.deepEqual(
    pinned.tasks.map((t) => t.id),
    ['relevance', 'second'],
  );
  assert.equal((await f.call('a', 'info', { task: 'second' })).acknowledged, false);
  assert.equal((await f.admin('dashboard')).activeVersion, 2);
});

test('two simultaneous votes after the first Yes give two credits, one decision, no second vote on retry', async () => {
  const f = await fixture();
  await f.release();
  const first = await f.vote('a', 'yes');
  const [b, c] = await Promise.all([f.lease('b'), f.lease('c')]);
  const rid = randomUUID();
  const results = await Promise.all([f.vote('b', 'yes', b, rid), f.vote('c', 'yes', c)]);
  assert.equal(results.filter((v) => !!v.vote).length, 1);
  assert.deepEqual(await f.vote('b', 'yes', b, rid), results[0]);
  await rejects(f.vote('b', 'no', b, rid), 409);
  await rejects(f.vote('b', 'yes', b), 409);
  await rejects(f.undo('a', first.vote), 409);
  const rows = (await f.admin('report')).rows;
  assert.equal(rows.length, 3);
  assert.equal(rows.filter((v) => v.counted).length, 2);
  const late = rows.find((v) => !v.counted);
  assert.equal(late.outcome, 'credit-only');
  const submitted = async () => (await f.admin('dashboard', { allReleased: true })).allTimeReviews;
  assert.equal(await submitted(), 3);
  const board = (await f.call('a','leaderboard')).leaderboard;
  assert.deepEqual(board.leaders.map(row=>row.score),[1,1,1]);
  assert.ok((await f.admin('history', { vote: late.id })).verified);
  const totals = await f.admin('reconcile', { uid: late.uid });
  assert.equal(totals.counts.creditOnly, 1);
  assert.ok(totals.matches);
  assert.equal((await f.admin('dashboard')).batches[0].status, 'complete');
  const winner = results[0].vote ? 'b' : 'c';
  assert.deepEqual(await f.submit(winner, 'next'), { cursor: null });
  const final = results.find((r) => r.vote).vote;
  const op = randomUUID();
  const correction = await f.undo(winner, final, op);
  assert.deepEqual(await f.undo(winner, final, op), correction);
  assert.equal(await submitted(), 3);
  assert.deepEqual(await f.submit(winner === 'b' ? 'c' : 'b', 'next'), { cursor: null });
  await f.submit(winner, 'image', correction);
  await f.vote(winner, 'no', correction);
  assert.equal(await submitted(), 4);
  assert.equal((await f.call(winner, 'info')).totals.count, 1);
  assert.equal((await f.admin('report', { outcome: 'reversed' })).rows[0].reversedBy.length, 64);
});

test('escalation credits a late student and permanently locks earlier votes after higher-tier review', async () => {
  const f = await fixture([100, 100]);
  await f.release();
  await f.vote('a', 'unsure');
  const late = await f.lease('c');
  const second = await f.vote('b', 'unsure');
  const res = await f.vote('resident', 'yes');
  await rejects(f.undo('b', second.vote), 409);
  assert.equal((await f.vote('c', 'no', late)).vote, null);
  assert.equal((await f.call('c', 'info')).totals.creditOnly, 1);
  await f.undo('resident', res.vote);
  await rejects(f.undo('b', second.vote), 409);
});

test('same-tier overturns link all four actions and undo reverses totals and exclusions', async () => {
  const f = await fixture();
  await f.release();
  const first = await f.vote('a', 'yes');
  assert.equal((await f.lease('a')).token, undefined);
  await f.vote('b', 'no');
  await f.vote('c', 'no');
  const listed = async () => (await f.call('a','leaderboard')).leaderboard.leaders.some(r=>r.you);
  assert.equal(await listed(),false);
  assert.equal((await f.call('a','leaderboard')).leaderboard.personal.pending,1);
  const last = await f.vote('d', 'no');
  assert.equal(await listed(),false);
  assert.equal((await f.call('a','leaderboard')).leaderboard.personal.pending,0);
  const [row] = (await f.admin('report', { uid: f.uid('a'), outcome: 'sameTier', batch: '00', from: 1 }))
    .rows;
  const history = await f.admin('history', { vote: row.id });
  assert.ok(history.verified);
  assert.deepEqual(
    row.overturns[0].actionIds,
    history.actions.map((v) => v.id),
  );
  assert.equal(row.overturns[0].by, last.vote);
  assert.equal((await f.admin('reconcile', { uid: f.uid('a') })).counts.sameTier, 1);
  const exclusion = f.ref.collection('exclusions').doc(row.photo);
  assert.equal((await exclusion.get()).data().active, true);
  await rejects(f.undo('a', first.vote), 409);
  await f.undo('d', last.vote);
  assert.equal((await exclusion.get()).data().active, false);
  assert.equal((await f.call('a', 'info')).totals.overturned, 0);
  assert.equal(await listed(), false);
  assert.equal((await f.call('a','leaderboard')).leaderboard.personal.pending,1);
  assert.equal((await f.call('d','leaderboard')).leaderboard.leaders.some(row=>row.you),false);
  assert.ok((await f.admin('reconcile', { uid: f.uid('d') })).matches);
});

test('a sampled decision locks when a resident responds, even if it remains unsettled', async () => {
  const f = await fixture([100, 100]);
  await f.release();
  await f.vote('a', 'yes');
  const photo = await f.lease('b');
  const b = await f.vote('b', 'yes', photo);
  await f.vote('resident', 'no');
  await rejects(f.undo('b', b.vote), 409);
  await rejects(f.submit('b', 'undo', { token: photo.token, vote: b.vote, requestId: randomUUID() }), 409);
  await f.vote('attending', 'unsure');
  assert.deepEqual((await f.admin('dashboard')).queues, [0, 0, 0, 0, 1]);
  assert.equal((await f.admin('progress', { allReleased:true })).openAdmin, 1);
  await f.admin('pause', {batch:'00'});
  const paused = await f.admin('progress', { allReleased:true });
  assert.equal(paused.queues[4], 1);
  assert.equal(paused.openAdmin, 0);
  await f.admin('resume', {batch:'00'});
  assert.equal((await f.call('b','leaderboard')).leaderboard.personal.pending,1);
  await f.vote('admin', 'no');
  assert.equal((await f.admin('dashboard', { allReleased: true })).allTimeReviews, 5);
  assert.equal((await f.call('b','leaderboard')).leaderboard.leaders.some(r=>r.you),true);
  assert.equal((await f.admin('report', { outcome: 'higherTier' })).rows.length, 2);
  const audit = await f.admin('history', { vote: b.vote });
  assert.equal(audit.actions.length, 5);
  const ledger = (await f.ref.collection('votes').doc(b.vote).get()).data();
  const actions = f.ref
    .collection('batches')
    .doc('00')
    .collection('items')
    .doc(ledger.photo)
    .collection('actions');
  await actions.doc(b.vote).update({ answer: 'no' });
  assert.equal((await f.admin('history', { vote: b.vote })).verified, false);
  assert.ok(audit.verified);
  assert.equal((await f.admin('report', { to: 2 })).rows.length, 0);
  assert.equal((await f.admin('dashboard')).batches[0].status, 'complete');
  await f.release('01');
});

test('retiring the old setting preserves version history, tier coverage and previously staged batches', async () => {
  const f = await fixture();
  const version = f.ref.collection('versions').doc('1');
  const before = (await version.get()).data();
  const extraTiers = ['resident/1'];
  await f.ref.update({ preventRepeats: true, extraTiers });
  await provision(db, f.projects);
  await provision(db, f.projects);
  assert.deepEqual((await version.get()).data(), before);
  assert.deepEqual((await f.ref.get()).data(), {
    activeVersion: 1,
    current: null,
    staging: null,
    extraTiers,
  });
  for (const preventRepeats of [true, false]) {
    await rejects(f.admin('configure', { preventRepeats }), 400);
    await rejects(f.admin('release', { batch: '00', confirm: '00', extraTiers, preventRepeats }), 400);
  }
  const dashboard = await f.admin('dashboard');
  assert.equal(dashboard.current, null);
  assert.ok(!Object.hasOwn(dashboard, 'preventRepeats'));
  const released = await f.admin('release', { batch: '00', confirm: '00', extraTiers });
  assert.ok(!Object.hasOwn(released.batches[0], 'preventRepeats'));
  const batch = f.ref.collection('batches').doc('00');
  await batch.update({ preventRepeats: true });
  const old = await f.lease('a');
  await batch
    .collection('participants')
    .doc(f.uid('a'))
    .update({ seen: Buffer.from([1]), seenCount: 1 });
  f.advance(901000);
  const next = await f.lease('a');
  assert.ok(next.token && next.token !== old.token);
  assert.equal((await batch.get()).data().preventRepeats, true);
  assert.ok(!Object.hasOwn((await f.admin('dashboard')).batches[0], 'preventRepeats'));
});

test('unanswered photos return after expiry with no vote, credit, or change to the decision', async () => {
  const f = await fixture();
  await f.release();
  const old = await f.lease('a');
  f.advance(901000);
  const current = await f.lease('a');
  assert.ok(current.token && current.token !== old.token);
  await rejects(f.vote('a', 'yes', old), 409);
  assert.deepEqual((await f.call('a', 'info')).totals, {});
  assert.deepEqual((await f.admin('report')).rows, []);
  const batch = f.ref.collection('batches').doc('00');
  const [item] = (await batch.collection('items').get()).docs;
  assert.deepEqual(item.data().votes, []);
  assert.equal(item.data().sequence, 0);
  assert.equal(item.data().tier, 1);
  assert.equal((await item.ref.collection('actions').get()).size, 0);
  assert.equal((await batch.collection('participants').doc(f.uid('a')).get()).data().answered, undefined);
  const answer = await f.vote('a', 'yes', current);
  assert.equal((await f.lease('a')).token, undefined);
  const correction = await f.undo('a', answer.vote);
  await f.submit('a', 'image', correction);
  f.advance(901000);
  const retry = await f.lease('a');
  assert.ok(retry.token);
  await f.vote('a', 'no', retry);
  assert.equal((await f.lease('a')).token, undefined);
});

test('concurrent requests from two devices share one lease, and undo restores the following photo', async () => {
  const f = await fixture([0, 0], 2);
  await f.release();
  await f.ack('a');
  const [one, two] = await Promise.all([f.submit('a', 'next'), f.submit('a', 'next')]);
  assert.equal(one.token, two.token);
  await f.submit('a', 'image', one);
  const v = await f.vote('a', 'no', one);
  const another = await f.lease('a');
  const corrected = await f.undo('a', v.vote);
  await rejects(f.submit('a', 'image', another), 409);
  await f.submit('a', 'image', corrected);
  await f.vote('a', 'yes', corrected);
  assert.equal((await f.lease('a')).token, another.token);
});

test('ten undos survive reload, preserve replacement links and resume the untouched photo', async () => {
  const f = await fixture([0, 0], 12);
  await f.release();
  const ids = [];
  for (let n = 0; n < 11; n++) ids.push((await f.vote('a', 'no')).vote);
  const waiting = await f.lease('a');
  assert(!Object.hasOwn(waiting, 'reviewTier'));
  const report = await f.admin('report', { uid: f.uid('a') });
  assert(!Object.hasOwn(report.totals, 'reviewLast'));
  await rejects(f.undo('a', ids[9]), 409);
  await f.ack('b');
  await rejects(f.undo('b', ids[10]), 409);
  const corrections = [];
  for (let n = 10; n >= 1; n--) {
    const info = await f.call('a', 'info');
    assert.equal(info.lastVote, ids[n]);
    assert(!Object.hasOwn(info.totals, 'reviewLast'));
    const requestId = randomUUID();
    const corrected = await f.undo('a', ids[n], requestId);
    assert.deepEqual(await f.undo('a', ids[n], requestId), corrected);
    assert.equal(corrected.lastVote, n === 1 ? undefined : ids[n - 1]);
    assert.equal((await f.submit('a', 'next')).token, corrected.token);
    await f.submit('a', 'image', corrected);
    corrections.unshift(corrected);
  }
  assert.equal((await f.call('a', 'info')).lastVote, null);
  await rejects(f.undo('a', ids[0]), 409);
  assert.equal((await f.call('a', 'contributions')).personal.count, 1);
  assert.deepEqual(await f.submit('a', 'prefetch', corrections[0]), { previews: [] });
  for (const [i, lease] of corrections.entries()) {
    assert.equal((await f.submit('a', 'next')).token, lease.token);
    const result = await f.vote('a', 'yes', lease);
    const doc = await f.ref.collection('votes').doc(result.vote).get();
    assert.equal(doc.get('replaces'), ids[i+1]);
    assert.equal(doc.get('photo'), (await f.ref.collection('votes').doc(ids[i+1]).get()).get('photo'));
  }
  assert.equal((await f.lease('a')).token, waiting.token);
  const totals = await f.admin('reconcile', { uid: f.uid('a') });
  assert(totals.matches);
  assert.equal(totals.counts.count, 11);
  assert.equal(totals.counts.yes, 10);
});

test('legacy history skips a locked consensus and rejects a stale undo without undoing another photo', async () => {
  const f = await fixture([0, 0], 3);
  await f.release();
  const ids = [];
  for (let n = 0; n < 3; n++) ids.push((await f.vote('a', 'yes')).vote);
  await f.ref.collection('totals').doc(f.uid('a')).update({reviewLast: {batch:'00', vote:ids[2]}});
  assert.equal((await f.call('a','info')).lastVote, ids[2]);
  const locked = await f.vote('b', 'yes');
  const photo = (await f.ref.collection('votes').doc(locked.vote).get()).get('photo');
  const prior = (await f.ref.collection('votes').where('uid','==',f.uid('a')).get())
    .docs.find(doc=>doc.get('photo') === photo).id;
  await rejects(f.undo('a', prior),409);
  const remaining = ids.filter(id => id !== prior);
  for (const id of remaining.reverse()) {
    assert.equal((await f.call('a','info')).lastVote, id);
    await f.undo('a',id);
  }
  assert.equal((await f.call('a','info')).lastVote, null);
  assert.equal((await f.call('a','contributions')).personal.count,1);
  await f.undo('b', locked.vote);
  await rejects(f.undo('a', prior),409);
});

test('a full batch resumes, isolates assignments and finds the last unanswered photo in one request', async (t) => {
  const f = await fixture([0, 0], 1626);
  const inventory = f.store.inventory;
  f.store.inventory = async () => {
    throw Error('Transient error');
  };
  await assert.rejects(f.release(), /Transient/);
  assert.equal((await f.admin('dashboard')).batches[0].status, 'staging');
  assert.equal((await f.call('a', 'info')).status, 'unreleased');
  f.store.inventory = inventory;
  const dashboard = await f.release();
  assert.equal(dashboard.queues[1], 1626);
  assert.equal((await f.release()).queues[1], 1626);
  const leases = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((name) => f.lease(name)));
  assert.equal(new Set(leases.map((l) => l.token)).size, 5);
  const people = await f.ref.collection('batches').doc('00').collection('participants').get();
  assert.equal(people.size, 5);
  assert.ok(people.docs.every((d) => !d.data().seen && !d.data().answered));

  const batch = f.ref.collection('batches').doc('00');
  const pages = await batch.collection('queue').get();
  assert.equal(pages.size, 26);
  const items = await batch.collection('items').select('slot', 'ready').get();
  for (const item of items.docs) {
    const slot = item.data().slot;
    const hint = pages.docs.find((page) => Number(page.id) === Math.floor(slot / 64));
    assert.equal(hint.data()['p' + (slot % 64)], item.data().ready);
  }
  const person = batch.collection('participants').doc(f.uid('a'));
  const remaining = items.docs.find((d) => d.data().ready.startsWith('1/0000000000000/'));
  const slot = remaining.data().slot;
  const answered = Buffer.alloc(204, 255);
  answered[slot >> 3] &= ~(1 << slot % 8);
  await person.set({ answered });
  const reads = [];
  const getAll = db.getAll.bind(db);
  t.mock.method(db, 'getAll', (...refs) => {
    reads.push(...refs.filter((r) => r.parent?.id === 'queue'));
    return getAll(...refs);
  });
  const last = await f.submit('a', 'next');
  assert.ok(last.token);
  assert.equal((await person.get()).data().review.current.photo, remaining.id);
  assert.equal(reads.length, 1);
  f.advance(901000);
  const retry = await f.lease('a');
  assert.ok(retry.token && retry.token !== last.token);
  assert.equal((await person.get()).data().review.current.photo, remaining.id);
  await f.vote('a', 'yes', retry);
  assert.deepEqual(await f.submit('a', 'next'), { cursor: null });
  assert.equal(reads.length, 2);
  await f.ack('resident');
  assert.deepEqual(await f.submit('resident', 'next'), { cursor: null });
  assert.equal(reads.length, 28);
});

test('stale queue hints cannot bypass capacity or a tier change', async () => {
  const f = await fixture();
  await f.release();
  const batch = f.ref.collection('batches').doc('00');
  const page = batch.collection('queue').doc('0');
  const stale = (await page.get()).data();
  const a = await f.lease('a');
  const b = await f.lease('b');
  await page.set(stale);
  assert.equal((await f.lease('c')).token, undefined);
  await f.vote('a', 'unsure', a);
  await f.vote('b', 'unsure', b);
  const active = (await page.get()).data();
  assert.ok(active.p0.startsWith('2/'));
  await page.set(stale);
  assert.equal((await f.lease('c')).token, undefined);
  await page.set(active);
  const resident = await f.lease('resident');
  assert.ok(resident.token);
  await f.vote('resident', 'yes', resident);
  assert.equal((await page.get()).data().p0, null);
});

test('a closed transaction retries once without duplicating a lease or credit and other errors propagate', async (t) => {
  const f = await fixture();
  await f.release();
  await f.ack('a');
  const transaction = db.runTransaction.bind(db);
  const closed = Object.assign(new Error('Closed'), {
    code: 3,
    details: 'Transaction is invalid or closed.',
  });
  let attempts = 0,
    failure = closed,
    committed;
  t.mock.method(db, 'runTransaction', async (...args) => {
    const result = await transaction(...args);
    attempts++;
    if (failure) {
      committed = result;
      const error = failure;
      failure = null;
      throw error;
    }
    return result;
  });
  const lease = await f.submit('a', 'next');
  assert.equal(attempts, 2);
  assert.equal(lease.token, committed.token);
  await f.submit('a', 'image', lease);
  failure = closed;
  const answer = await f.vote('a', 'yes', lease);
  assert.equal(answer.vote, committed.vote);
  assert.equal((await f.call('a', 'info')).totals.count, 1);
  failure = Object.assign(new Error('Bad request'), { code: 3, details: 'Invalid input' });
  const before = attempts;
  await assert.rejects(f.submit('a', 'next'), /Bad request/);
  assert.equal(attempts, before + 1);
});

test('simultaneous requests on separate service instances converge on one assignment', async () => {
  const f = await fixture([0, 0], 3);
  await f.release();
  await f.ack('a');
  const worker = createService({ db, projects: f.projects, store: f.store });
  const user = { uid: f.uid('a'), email: 'fixture@example.org', email_verified: true };
  const args = { project: f.project, task: 'relevance', action: 'next', batch: '00', version: 1 };
  const [local, other] = await Promise.all([f.submit('a', 'next'), worker(user, args)]);
  assert.equal(local.token, other.token);
  const items = await f.ref.collection('batches').doc('00').collection('items').get();
  assert.equal(items.docs.flatMap((x) => x.data().leases).length, 1);
});

async function overlap(f, extraTiers) {
  const configured = await f.admin('configure', { previousTiers: [], extraTiers });
  assert.deepEqual(configured.extraTiers, extraTiers);
  await f.admin('release', { batch: '00', confirm: '00', extraTiers });
}

test('personal tier totals include the displayed photo, honor release coverage, pause, undo and previous answers', async () => {
  const f=await fixture([0,0],66);
  const extraTiers=['resident/1'];
  await overlap(f,extraTiers);
  await f.admin('release',{batch:'01',confirm:'01',alongside:'00',extraTiers});
  const total=(token,name='resident',other={})=>f.submit(name,'tierRemaining',{token,...other});
  const first=await f.lease('resident');
  const single=await f.lease('a');
  await rejects(total(single.token,'a'));
  await rejects(total(first.token,'admin'));
  await f.ack('attending');
  await rejects(total(first.token,'attending'));
  await rejects(total('incorrect'),409);
  assert.deepEqual(await total(first.token),{tier:1,remaining:67});
  await f.admin('pause',{batch:'01'});
  assert.deepEqual(await total(first.token),{tier:1,remaining:66});
  await f.admin('resume',{batch:'01'});
  const receipt=await f.vote('resident','yes',first);
  await rejects(total(first.token),409);
  const next=await f.lease('resident');
  assert.deepEqual(await total(next.token),{tier:1,remaining:66});
  const back=await f.undo('resident',receipt.vote);
  await f.submit('resident','image',back);
  assert.deepEqual(await total(back.token),{tier:1,remaining:67});
  await f.application('resident').update({status:'revoked'});
  await rejects(total(back.token));
});

test('personal tier totals exclude another reader’s full slot and refresh changed pages and expired leases',async()=>{
  const f=await fixture([100,0],4);
  await overlap(f,['resident/1','attending/1','attending/2']);
  for (const member of ['a','b']) for (let i=0;i<4;i++) await f.vote(member,'yes');
  const held=await f.lease('attending');
  assert.equal(held.reviewTier,2);
  f.advance(30000);
  const current=await f.lease('resident');
  const count=() => f.submit('resident','tierRemaining',{token:current.token});
  assert.deepEqual(await count(),{tier:2,remaining:3});
  await f.vote('attending','yes',held);
  await f.lease('attending');
  assert.deepEqual(await count(),{tier:2,remaining:2});
  f.advance(901000);
  await rejects(count(),409);
  const resumed=await f.lease('resident');
  assert.deepEqual(await f.submit('resident','tierRemaining',resumed),{tier:2,remaining:3});
});

test('personal tier totals honor a previous served tier even when the photo received no vote from this reviewer', async()=>{
  const f=await fixture([100,0],3);
  await overlap(f,['resident/1']);
  const viewed=await f.lease('resident');
  assert.equal(viewed.reviewTier,1);
  f.advance(901000);
  for (const member of ['a','b']) for (let i=0;i<3;i++) await f.vote(member,'yes');
  const next=await f.lease('resident');
  assert.equal(next.reviewTier,2);
  assert.deepEqual(await f.submit('resident','tierRemaining',next),{tier:2,remaining:2});
  const vote=await f.vote('resident','yes',next);
  const last=await f.lease('resident');
  assert.deepEqual(await f.submit('resident','tierRemaining',last),{tier:2,remaining:1});
  const correction=await f.undo('resident',vote.vote);
  await f.submit('resident','image',correction);
  assert.deepEqual(await f.submit('resident','tierRemaining',correction),{tier:2,remaining:2});
});

test('admin queue selection releases skipped leases, hides decisions and respects eligibility and revocation', async () => {
  const f = await fixture([0,0], 4);
  await overlap(f, ['resident/1']);
  await f.ack('resident');
  const next = queue => f.submit('resident', 'next', { queue, acrossBatches: true });
  assert(!Object.hasOwn(await f.call('resident', 'info'), 'adminQueues'));
  await rejects(next('fresh'));
  const grant = db.collection('projectAdmins').doc(f.uid('resident'));
  await grant.set({ createdAt:new Date() });
  assert.deepEqual((await f.call('resident','info')).adminQueues, ['tier1','fresh','confirmation','tier2']);
  await rejects(next('admin'));
  await rejects(next('toString'));
  assert.deepEqual(await next('tier3'), {cursor:null});
  assert.deepEqual(await next('confirmation'), {cursor:null});
  const voted = await f.vote('a', 'no');
  const answered = (await f.ref.collection('votes').doc(voted.vote).get()).get('photo');
  const batch = f.ref.collection('batches').doc('00');
  const person = batch.collection('participants').doc(f.uid('resident'));
  const fresh = await next('fresh');
  assert.equal(fresh.reviewTier,1);
  await f.submit('resident','image',fresh);
  const first = (await person.get()).get('review.current.photo');
  assert.notEqual(first,answered);
  const freshPreviews=await f.submit('resident','prefetch',{token:fresh.token,queue:'fresh'});
  assert.equal(freshPreviews.previews.length,2);
  const confirm = await next('confirmation');
  assert.equal((await person.get()).get('review.current.photo'),answered);
  assert(!Object.hasOwn(confirm,'answer'));
  assert.equal((await batch.collection('items').doc(first).get()).get('leases').length,0);
  await rejects(f.submit('resident','image',fresh),409);
  await f.submit('resident','image',confirm);
  assert.equal((await next('tier1')).token,confirm.token);
  assert.equal((await f.call('resident','contributions')).personal.count,0);
  await grant.delete();
  await rejects(next('tier1'));
  await rejects(f.submit('resident','prefetch',{token:confirm.token,queue:'fresh'}));
  await rejects(f.submit('resident','vote',{token:confirm.token,queue:'fresh',answer:'yes',requestId:randomUUID()}));
  assert.equal((await f.submit('resident','next')).token,confirm.token);
});

test('an admin can find a single unreviewed slot across multiple pages of fresh candidates',async()=>{
  const f=await fixture([0,0],70);
  await f.release();
  await f.ack('a');
  await db.collection('projectAdmins').doc(f.uid('a')).set({createdAt:new Date()});
  const person=f.ref.collection('batches').doc('00').collection('participants').doc(f.uid('a'));
  const answered=Buffer.alloc(9,255);
  answered[8]=255 ^ (1 << 5);
  await person.set({answered});
  const current=await f.submit('a','next',{queue:'fresh'});
  assert(current.token);
  assert.equal((await person.get()).get('review.current.photo'),hash('00-69'));
  assert.equal((await f.submit('a','next',{queue:'fresh'})).token,current.token);
});

test('filtered reviews stay in their queue and allow corrections across tiers without revealing other decisions', async () => {
  const f=await fixture([100,0], 2);
  await overlap(f,['resident/1']);
  await db.collection('projectAdmins').doc(f.uid('resident')).set({createdAt:new Date()});
  await f.ack('resident');
  for(let i=0;i<2;i++) await f.vote('a','yes');
  await f.vote('b','yes');
  const select = queue => f.submit('resident','next',{queue,acrossBatches:true});
  const first=await select('tier2');
  assert.equal(first.reviewTier,2);
  await f.submit('resident','image',first);
  const second=await select('confirmation');
  assert.equal(second.reviewTier,1);
  await f.submit('resident','image',second);
  const vote=await f.submit('resident','vote',{token:second.token,queue:'confirmation',answer:'yes',
    requestId:randomUUID(),ready:[],acrossBatches:true});
  assert.deepEqual(vote.next,{cursor:null});
  const higher=await select('tier2');
  assert.equal(higher.reviewTier,2);
  await f.submit('resident','image',higher);
  const correction=await f.undo('resident',vote.vote);
  assert.equal(correction.reviewTier,1);
  const switched=await select('tier2');
  assert.equal(switched.token,higher.token);
  const again=await select('confirmation');
  assert.equal(again.token,correction.token);
  await f.submit('resident','image',again);
  const corrected=await f.vote('resident','no',again);
  assert.equal((await f.ref.collection('votes').doc(corrected.vote).get()).get('replaces'),vote.vote);
});

test('overlap is admin-only, pinned at release and cannot promote a role or override adjudication', async () => {
  const f = await fixture([100, 0]);
  const extraTiers = ['resident/1'];
  await rejects(f.call('a', 'configure', { extraTiers, previousTiers: [] }));
  for (const invalid of [
    ['medical/2'],
    ['resident/3'],
    ['attending/4'],
    ['admin/1'],
    ['resident/1', 'resident/1'],
    'resident/1',
  ])
    await rejects(f.admin('configure', { extraTiers: invalid, previousTiers: [] }), 400);
  await f.admin('configure', { extraTiers, previousTiers: [] });
  await rejects(f.admin('configure', { extraTiers: [], previousTiers: [] }), 409);
  await rejects(f.release(), 409);
  await f.admin('release', { batch: '00', confirm: '00', extraTiers });
  const updated = await f.admin('configure', { extraTiers: [], previousTiers: extraTiers });
  assert.deepEqual(updated.batches[0].extraTiers, extraTiers);
  assert.deepEqual(updated.extraTiers, []);
  await f.application('b').update({ 'qualification.type': 'resident' });
  await f.profile('b').update({ qualification:{type:'resident',specialty:'Dermatology'} });
  const vote = await f.vote('resident', 'yes');
  const correction = await f.undo('resident', vote.vote);
  await f.submit('resident', 'image', correction);
  await f.vote('resident', 'yes', correction);
  await f.vote('a', 'yes');
  assert.equal((await f.lease('resident')).token, undefined);
  assert.equal((await f.lease('c')).token, undefined);
  await f.vote('b', 'yes');
  const rows = (await f.admin('report')).rows.filter((row) => row.role === 'resident');
  assert.deepEqual(rows.map((r) => r.tier).sort(), [1, 2]);
  assert.ok((await f.admin('history', { vote: rows[0].id })).verified);
  await f.release('01');
  await f.ack('resident');
  assert.equal((await f.submit('resident', 'next', { batch: '01', tier: 1, extraTiers })).token, undefined);
});

test('a failed preview never commits a tier or records work', async () => {
  const f = await fixture();
  await overlap(f, ['resident/1']);
  await f.ack('resident');
  const previous = await f.submit('resident', 'next');
  const preview = f.store.preview;
  f.store.preview = async () => {
    throw Error('Preview failed');
  };
  await assert.rejects(f.submit('resident', 'image', previous), /Preview failed/);
  f.store.preview = preview;
  await rejects(f.vote('resident', 'yes', previous), 409);
  f.advance(901000);
  await f.vote('a', 'unsure');
  await f.vote('b', 'unsure');
  const next = await f.lease('resident');
  assert.ok(next.token);
  assert.deepEqual((await f.call('resident', 'info')).totals, {});
  await f.vote('resident', 'yes', next);
  assert.equal((await f.admin('dashboard')).batches[0].status, 'complete');
});

test('a resident who saw an expired Tier 1 assignment never gets it in Tier 2', async () => {
  const f = await fixture([0, 0]);
  await overlap(f, ['resident/1']);
  const prior = await f.lease('resident');
  f.advance(901000);
  await f.vote('a', 'unsure');
  await f.vote('b', 'unsure');
  await f.application('c').update({ 'qualification.type': 'resident' });
  await f.profile('c').update({ qualification:{type:'resident',specialty:'Dermatology'} });
  const next = await f.submit('resident', 'next', { tier: 2 });
  assert.deepEqual(next, { cursor: null });
  await rejects(f.submit('resident', 'image', prior), 409);
  const fresh = await f.lease('c');
  await rejects(f.submit('resident', 'image', fresh), 409);
  await f.vote('c', 'yes', fresh);
  assert.equal((await f.admin('dashboard')).batches[0].status, 'complete');
});

test('each review and undo keeps its own device even if the request is replayed elsewhere',async()=>{
  const f=await fixture();
  await f.release();
  const {token}=await f.lease('a');
  const data={batch:'00',version:1,token,answer:'yes',requestId:randomUUID()};
  const {vote}=await f.call('a','vote',data,{activityDevice:'iphone'});
  await f.call('a','vote',data,{activityDevice:'computer'});
  await f.call('a','undo',{batch:'00',version:1,vote,requestId:randomUUID()},{activityDevice:'android'});
  const log=await db.collection('activityLog').where('uid','==',f.uid('a')).get();
  assert.deepEqual(log.docs.map(doc=>[doc.get('action'),doc.get('device')]).sort(),
    [['undo','android'],['vote','iphone']]);
});

test('late credit at a lower tier cannot unlock the same photo for the next tier', async () => {
  const f = await fixture([100, 0]);
  await overlap(f, ['resident/1']);
  await f.vote('a', 'yes');
  const seen = await f.lease('resident');
  await f.vote('b', 'yes');
  const late={batch:'00',version:1,token:seen.token,answer:'yes',requestId:randomUUID()};
  assert.equal((await f.call('resident','vote',late,{activityDevice:'computer'})).vote, null);
  const events=await db.collection('activityLog').where('uid','==',f.uid('resident')).get();
  assert.deepEqual(events.docs.map(doc=>[doc.get('action'),doc.get('device')]),[['lateVote','computer']]);
  assert.equal((await f.call('resident', 'info')).totals.creditOnly, 1);
  assert.deepEqual(await f.submit('resident', 'next'), { cursor: null });
  await f.application('c').update({ 'qualification.type': 'resident' });
  await f.profile('c').update({ qualification:{type:'resident',specialty:'Dermatology'} });
  await f.vote('c', 'yes');
});

test('an attending cannot repeat at Tier 3 or as an admin after viewing Tier 2 on another device', async () => {
  const f = await fixture([0, 0]);
  await overlap(f, ['attending/2']);
  await f.vote('a', 'unsure');
  await f.vote('b', 'unsure');
  const held = await f.lease('attending');
  assert.ok(held.token);
  f.advance(901000);
  await f.vote('resident', 'unsure');
  assert.deepEqual(await f.submit('attending', 'next'), { cursor: null });
  await f.application('c').update({ 'qualification.type': 'attending' });
  await f.profile('c').update({ qualification:{type:'attending',specialty:'Dermatology'} });
  await f.vote('c', 'unsure');
  await db.collection('projectAdmins').doc(f.uid('attending')).set({ createdAt: new Date() });
  await f.submit('attending', 'acknowledge', { admin: true, revision: 1 });
  assert.deepEqual(await f.submit('attending', 'next', { admin: true }), { cursor: null });
  await f.vote('admin', 'no');
});

test('the same resident can resolve a different photo at Tier 2 and work at Tier 1', async () => {
  const f = await fixture([100, 0], 2);
  await overlap(f, ['resident/1']);
  await f.vote('a', 'yes');
  await f.vote('a', 'yes');
  await f.vote('b', 'yes');
  await f.vote('resident', 'yes');
  await f.vote('resident', 'no');
  const person = await f.ref
    .collection('batches')
    .doc('00')
    .collection('participants')
    .doc(f.uid('resident'))
    .get();
  assert.deepEqual(Array.from(person.data().firstTier).sort(), [1, 2]);
  const rows = (await f.admin('report', { uid: f.uid('resident') })).rows;
  assert.deepEqual(rows.map((r) => r.tier).sort(), [1, 2]);
  assert.equal(rows.find((r) => r.tier === 2).final, 'yes');
});

const participantData = async (f, name) =>
  (await f.ref.collection('batches').doc('00').collection('participants').doc(f.uid(name)).get()).data();
const receipt = (body) => body.subarray(-36).toString();

test('five queued downloads lease nothing, unlock once and refill without repeating work', async (t) => {
  const f = await fixture([0, 0], 9);
  await f.release();
  assert.equal((await f.ack('a')).bufferSize, 5);
  const first = await f.submit('a', 'next');
  await rejects(f.submit('a', 'prefetch', first), 409);
  await f.submit('a', 'image', first);
  const { previews } = await f.submit('a', 'prefetch', first);
  assert.equal(previews.length, 5);
  assert.deepEqual((await f.submit('a', 'prefetch', first)).previews, previews);
  for (const ticket of previews) assert.deepEqual(Object.keys(ticket).sort(), ['id', 'until']);
  const bodies = await Promise.all(previews.map((p) => f.submit('a', 'preview', p)));
  const ready = bodies.map(receipt);
  assert.equal(new Set(ready).size, 5);
  const person = await participantData(f, 'a');
  assert.equal(person.firstTier.filter(Boolean).length, 1);
  assert.equal(new Set(person.reviewBuffer.map((p) => p.photo)).size, 5);
  const items = await f.ref.collection('batches').doc('00').collection('items').get();
  assert.equal(items.docs.flatMap((x) => x.data().leases).length, 1);
  assert.deepEqual((await f.call('a', 'info')).totals, {});
  await rejects(f.submit('a', 'image', { token: previews[0].id }), 409);
  await rejects(f.vote('a', 'no', { token: ready[0] }), 409);
  assert.deepEqual(await f.submit('a', 'next', { ready }), first);
  await f.lease('b');
  await rejects(f.submit('b', 'preview', previews[0]), 409);

  const args = { token: first.token, requestId: randomUUID(), answer: 'yes', ready };
  const transactions = t.mock.method(db, 'runTransaction');
  const { vote, next } = await f.submit('a', 'vote', args);
  assert.equal(transactions.mock.callCount(), 1, 'a warm vote should also assign the next photo');
  transactions.mock.restore();
  assert.equal(next.preview.id, previews[0].id);
  const bytes = bodies[0];
  const key = await crypto.subtle.importKey(
    'raw',
    Buffer.from(next.preview.key, 'base64'),
    'AES-GCM',
    false,
    ['decrypt'],
  );
  const plain = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: bytes.subarray(0, 12),
      additionalData: Buffer.from(next.preview.id),
    },
    key,
    bytes.subarray(12, -36),
  );
  assert.equal(Buffer.from(plain).toString(), 'fixture');
  assert.equal((await participantData(f, 'a')).firstTier.filter(Boolean).length, 2);
  await rejects(f.submit('a', 'preview', previews[0]), 409);
  const again = await f.submit('a', 'vote', args);
  assert.equal(again.vote, vote);
  assert.equal(again.next.token, next.token);
  assert.equal(again.next.preview, undefined);
  const snapshot = await f.ref.collection('requests').doc(vote).get();
  assert.ok(!JSON.stringify(snapshot.data()).includes(next.preview.key));
  const refill = await f.submit('a', 'prefetch', next);
  assert.deepEqual(refill.previews.slice(0, 4), previews.slice(1));
  assert.equal(refill.previews.length, 5);
  const undo = { token: first.token, requestId: randomUUID(), vote };
  const correction = await f.submit('a', 'undo', undo);
  assert.equal(correction.reuse, true);
  assert.equal((await f.submit('a', 'prefetch', correction)).previews.length, 4);
  const fixed = await f.submit('a', 'vote', {
    token: correction.token,
    requestId: randomUUID(),
    answer: 'no',
    ready,
  });
  assert.equal(fixed.next.token, next.token);
  await rejects(f.submit('a', 'undo', undo), 409);
  await f.vote('a', 'yes', fixed.next);
  assert.equal((await f.call('a', 'info')).totals.count, 2);
});

test('expired, fabricated or revoked background downloads cannot authorize an image', async () => {
  const f = await fixture([0, 0], 4);
  await f.release();
  const first = await f.lease('a');
  const { previews } = await f.submit('a', 'prefetch', first);
  assert.equal(previews.length, 3);
  const valid = await f.submit('a', 'preview', previews[0]);
  await rejects(f.submit('a', 'preview', { id: randomUUID() }), 409);
  await f.admin('pause', { batch: '00' });
  await rejects(f.submit('a', 'preview', previews[0]), 409);
  await rejects(f.submit('a', 'prefetch', first), 409);
  await f.admin('resume', { batch: '00' });
  const preview = f.store.preview;
  f.store.preview = async () => {
    await f.application('a').update({ status: 'revoked' });
    return Buffer.from('fixture');
  };
  await rejects(f.submit('a', 'preview', previews[0]));
  await rejects(f.submit('a', 'next', { ready: [receipt(valid)] }));
  await f.application('a').update({ status: 'accepted' });
  f.store.preview = preview;
  const result = await f.submit('a', 'vote', {
    token: first.token,
    requestId: randomUUID(),
    answer: 'yes',
    ready: [previews[0].id],
  });
  assert.equal(result.next.preview, undefined);
  await rejects(f.vote('a', 'no', result.next), 409);
  f.advance(901000);
  await rejects(f.submit('a', 'preview', previews[0]), 409);
  const later = await f.submit('a', 'next', { ready: [receipt(valid)] });
  assert.equal(later.preview, undefined);
  assert.equal((await participantData(f, 'a')).firstTier.filter(Boolean).length, 1);
});

test('a concurrent escalation invalidates a queued preview without counting as a lower-tier view', async () => {
  const f = await fixture([0, 0], 2);
  await overlap(f, ['resident/1']);
  const current = await f.lease('resident');
  const { previews } = await f.submit('resident', 'prefetch', current);
  const ready = [receipt(await f.submit('resident', 'preview', previews[0]))];
  for (const name of ['a', 'b']) {
    await f.vote(name, 'unsure');
    await f.vote(name, 'unsure');
  }
  await rejects(f.submit('resident', 'preview', previews[0]), 409);
  const { vote, next } = await f.submit('resident', 'vote', {
    token: current.token,
    requestId: randomUUID(),
    ready,
    answer: 'no',
  });
  assert.equal(vote, null);
  assert.ok(next.token);
  assert.equal(next.preview, undefined);
  const person = await participantData(f, 'resident');
  assert.equal(person.review.current.tier, 2);
  assert.equal(person.firstTier.filter(Boolean).length, 1);
  assert.equal((await f.call('resident', 'info')).totals.creditOnly, 1);
  await f.submit('resident', 'image', next);
  await f.vote('resident', 'yes', next);
  assert.deepEqual(await f.submit('resident', 'next', { ready }), { cursor: null });
});

test('new higher-tier work takes priority over a ready lower-tier preview on a warm vote', async () => {
  const f = await fixture([0, 0], 3);
  await overlap(f, ['resident/1']);
  const first = await f.lease('resident');
  const { previews } = await f.submit('resident', 'prefetch', first);
  const ready = [receipt(await f.submit('resident', 'preview', previews[0]))];
  const { reviewBuffer } = await participantData(f, 'resident');
  // Route two other reviewers to the second queued item while the first
  // encrypted preview remains valid and available in the resident's tab.
  const target = reviewBuffer[1];
  const directory = f.ref.collection('batches').doc('00').collection('queue').doc('0');
  const original = (await directory.get()).data();
  const others = { ...original };
  delete others['p' + target.slot];
  await directory.update(Object.fromEntries(Object.keys(others).map((key) => [key, null])));
  await f.vote('a', 'unsure');
  await f.vote('b', 'unsure');
  await directory.update(others);
  const vote = await f.submit('resident', 'vote', {
    token: first.token,
    requestId: randomUUID(),
    answer: 'yes',
    ready,
  });
  assert.ok(vote.vote);
  assert.equal(vote.next.preview, undefined);
  const person = await participantData(f, 'resident');
  assert.equal(person.review.current.photo, target.photo);
  assert.equal(person.review.current.tier, 2);
  assert.equal(person.review.current.served, false);
  assert.equal(person.firstTier[target.slot], 0);
  await rejects(f.vote('resident', 'no', vote.next), 409);
});

test('both slots filled during a vote invalidate the queued preview and preserve the vote', async () => {
  const f = await fixture([0, 0], 2);
  await f.release();
  const first = await f.lease('a');
  const { previews } = await f.submit('a', 'prefetch', first);
  const ready = [receipt(await f.submit('a', 'preview', previews[0]))];
  const person = await participantData(f, 'a');
  const dir = f.ref.collection('batches').doc('00').collection('queue').doc('0');
  await dir.update({ ['p' + (1 - person.reviewBuffer[0].slot)]: null });
  const left = await f.lease('b');
  const right = await f.lease('c');
  const input = { token: first.token, requestId: randomUUID(), answer: 'no', ready };
  const result = await f.submit('a', 'vote', input);
  assert.ok(result.vote);
  assert.deepEqual(result.next, { cursor: null });
  assert.deepEqual(await f.submit('a', 'vote', input), result);
  assert.equal((await f.call('a', 'info')).totals.count, 1);
  assert.equal((await participantData(f, 'a')).firstTier.filter(Boolean).length, 1);
  await f.vote('b', 'yes', left);
  await f.vote('c', 'yes', right);
  assert.deepEqual(await f.submit('a', 'next', { ready }), { cursor: null });
});

test('admin browsing is limited to released batches and never consumes a slot, a tier or a vote', async () => {
  const f = await fixture([0, 0], 24);
  const query = { batch: '00', filter: 'tier1' };
  const personal = { count: 0, yes: 0, no: 0, unsure: 0, exclude: 0 };
  assert.deepEqual(await f.admin('progress'), { batch: null, personal });
  await rejects(f.admin('browse', query));
  await f.release();
  for (const action of ['progress', 'browse', 'comments', 'adminComment', 'browseImage']) {
    const request = { ...query, slot: 0, sequence: 0, comment: 'Denied', requestId: randomUUID() };
    await rejects(f.call('a', action, request));
    await rejects(f.call('a', action, { ...request, admin: true }));
  }
  await rejects(f.admin('browse', { ...query, batch: '01' }));
  await rejects(f.admin('browse', { ...query, filter: 'unknown' }), 400);
  const progress = await f.admin('progress');
  assert.deepEqual(progress, { batch: '00', size: 24, resolved: 0, reviewed:0, throughFirst:0, alerts:[], status: 'open', personal });
  const page = await f.admin('browse', query);
  assert.equal(page.photos.length, 20);
  assert.equal(page.more, true);
  const tail = await f.admin('browse', { ...query, after: page.photos.at(-1).slot });
  assert.equal(new Set([...page.photos, ...tail.photos].map((row) => row.slot)).size, 24);
  assert.equal(tail.more, false);
  const { slot, sequence } = page.photos[0];
  const fields = { ...query, slot, sequence };
  assert.equal((await f.admin('browseImage', fields)).toString(), 'fixture');
  await rejects(f.admin('browseImage', { ...fields, slot: -1 }), 400);
  await rejects(f.admin('browseImage', { ...fields, filter: 'resolved' }), 409);
  assert.equal(await participantData(f, 'admin'), undefined);
  const items = await f.ref.collection('batches').doc('00').collection('items').get();
  assert.equal(items.docs.flatMap((doc) => doc.data().leases).length, 0);
  assert.equal((await f.ref.collection('votes').get()).size, 0);
  await f.admin('pause', { batch: '00' });
  assert.equal((await f.admin('browseImage', fields)).toString(), 'fixture');
  f.store.preview = async () => {
    await db.collection('projectAdmins').doc(f.uid('admin')).delete();
    return Buffer.from('private');
  };
  await rejects(f.admin('browseImage', fields));
});

test('comments are scoped to the assigned photo and only lower tiers flow up, even for overlapping reviewers', async () => {
  const f = await fixture();
  await overlap(f, ['resident/1', 'attending/1', 'attending/2']);
  async function comment(name, lease, text, answer = 'unsure') {
    const fields = { token: lease.token, requestId: randomUUID(), answer, comment: text };
    const vote = await f.submit(name, 'vote', fields);
    assert.deepEqual(await f.submit(name, 'vote', fields), vote);
    await rejects(f.submit(name, 'vote', { ...fields, comment: 'different' }), 409);
    return vote;
  }
  const a = await f.lease('a');
  await rejects(
    f.submit('a', 'vote', { ...a, requestId: randomUUID(), answer: 'yes', comment: 'x'.repeat(501) }),
    400,
  );
  const first = await comment('a', a, '  Lower note  ');
  assert.ok(first.vote);
  const b = await f.lease('b');
  assert.equal(b.comments, undefined);
  await comment('b', b, 'Second note');
  const r = await f.lease('resident');
  assert.deepEqual(r.comments, [
    { tier: 1, text: 'Lower note' },
    { tier: 1, text: 'Second note' },
  ]);
  await comment('resident', r, 'Resident note');
  const a3 = await f.lease('attending');
  assert.deepEqual(
    a3.comments.map((c) => c.tier),
    [1, 1, 2],
  );
  await comment('attending', a3, 'Attending note');
  const admin = await f.lease('admin');
  assert.deepEqual(
    admin.comments.map((c) => c.tier),
    [1, 1, 2, 3],
  );
  const filter = { batch: '00', filter: 'comments' };
  const { photos } = await f.admin('browse', filter);
  assert.equal(photos.length, 1);
  const selected = { ...filter, slot: photos[0].slot, sequence: photos[0].sequence };
  const data = { ...selected, comment: 'Admin-only note', requestId: randomUUID() };
  await f.admin('adminComment', data);
  await f.admin('adminComment', data);
  assert.equal((await f.admin('comments', selected)).rows.length, 5);
  assert.equal((await f.admin('browseImage', selected)).toString(), 'fixture');
  assert.equal((await f.submit('admin', 'next')).token, admin.token);
  await comment('admin', admin, 'Resolved note', 'yes');
  await rejects(f.admin('browseImage', selected), 409);
  const resolved = await f.admin('browse', { ...filter, filter: 'yes' });
  assert.equal(resolved.photos.length, 1);
  assert.equal((await f.admin('progress')).resolved, 1);
  assert.equal(
    (await f.admin('comments', { ...selected, sequence: resolved.photos[0].sequence })).rows.length,
    6,
  );
});

test('comment visibility follows the assigned tier rather than the account role and undone text remains admin-only', async () => {
  const f = await fixture();
  await overlap(f, ['resident/1', 'attending/1']);
  const first = await f.lease('a');
  const vote = await f.submit('a', 'vote', {
    token: first.token,
    requestId: randomUUID(),
    answer: 'unsure',
    comment: 'Withdrawn',
  });
  const correction = await f.undo('a', vote.vote);
  await f.submit('a', 'image', correction);
  await f.submit('a', 'vote', {
    token: correction.token,
    requestId: randomUUID(),
    answer: 'unsure',
    comment: 'Correction',
  });
  const attending = await f.lease('attending');
  assert.equal(attending.comments, undefined);
  await f.vote('attending', 'unsure', attending);
  const resident = await f.lease('resident');
  assert.deepEqual(resident.comments, [{ tier: 1, text: 'Correction' }]);
  const context = { batch: '00', filter: 'comments' };
  const { photos } = await f.admin('browse', context);
  const { rows } = await f.admin('comments', { ...context, ...photos[0] });
  assert.equal(rows.length, 2);
  assert.equal(rows.find((c) => c.withdrawn).text, 'Withdrawn');
});

test('a question revision reaches the active batch without changing past decisions or the pinned rules', async () => {
  const f = await fixture();
  await f.release();
  const first = await f.vote('a', 'yes');
  const batch = f.ref.collection('batches').doc('00');
  const pinned = f.ref.collection('versions').doc('1');
  const previousVote = f.ref.collection('votes').doc(first.vote);
  const snapshot = async () => (await db.getAll(batch, pinned, previousVote)).map((doc) => doc.data());
  const before = await snapshot();
  const old = (await f.call('b', 'info')).question;
  assert.deepEqual(old, task.question);
  const previous = {
    revision: 2,
    lead: 'Does this photo represent a',
    emphasis: 'dermatologic condition',
    end: 'or portray normal skin?',
  };
  const priorCatalog = { [f.project]: [{ ...f.projects[f.project][0], displayQuestion: previous }] };
  await provision(db, priorCatalog);
  const revision = { ...f.projects[f.project][0], displayQuestion: screeningQuestion };
  const projects = { [f.project]: [revision] };
  await provision(db, projects);
  await provision(db, projects);
  await provision(db, priorCatalog);
  await provision(db, f.projects);
  await assert.rejects(
    provision(db, {
      [f.project]: [{ ...revision, displayQuestion: { ...screeningQuestion, lead: 'Other' } }],
    }),
    /new question revision/,
  );
  assert.deepEqual(await snapshot(), before);
  const { question, version } = await f.call('b', 'info');
  assert.equal(version, 1);
  assert.equal(
    [question.lead, question.emphasis, question.end].join(' '),
    'Does this photo represent either a dermatologic condition or normal skin?',
  );
  const prior = (await f.ref.collection('operations').doc('question-2').get()).data();
  assert.deepEqual(prior.previous, old);
  assert.deepEqual(prior.question, previous);
  const audit = (await f.ref.collection('operations').doc('question-3').get()).data();
  assert.deepEqual(audit.previous, previous);
  assert.deepEqual(audit.question, question);
  const lease = await f.lease('b');
  const fields = { token: lease.token, requestId: randomUUID(), answer: 'yes' };
  await rejects(f.submit('b', 'vote', { ...fields, questionRevision: 1 }), 409);
  await rejects(f.submit('b', 'vote', { ...fields, questionRevision: 2 }), 409);
  const result = await f.submit('b', 'vote', { ...fields, questionRevision: question.revision });
  const history = await f.admin('history', { vote: result.vote });
  assert.equal(history.verified, true);
  assert.equal(history.actions.at(-1).questionRevision, 3);
  await f.release('01');
  assert.deepEqual((await f.call('b', 'info')).question, question);
});

test('project counters are personal, include late credit, honor undo and never lease photos', async () => {
  const f = await fixture();
  const empty = { count: 0, yes: 0, no: 0, unsure: 0, exclude: 0 };
  assert.deepEqual(await f.call('a', 'contributions'), { personal: empty, tutorialAvailable: false, completionPercent: 0 });
  await f.release();
  const participants = f.ref.collection('batches').doc('00').collection('participants');
  await f.call('a', 'contributions');
  assert.equal((await participants.get()).empty, true);
  const first = await f.vote('a', 'yes');
  const own = async (name) => (await f.call(name, 'contributions', { uid: f.uid('a') })).personal;
  assert.deepEqual(await own('a'), { ...empty, count: 1, yes: 1 });
  assert.deepEqual(await own('b'), empty);
  await f.undo('a', first.vote);
  assert.deepEqual(await own('a'), empty);
  const late = await f.lease('c');
  await f.vote('a', 'yes');
  await f.vote('b', 'yes');
  await f.vote('c', 'no', late);
  assert.deepEqual(await own('c'), { ...empty, count: 1, no: 1 });
  await f.ref.collection('totals').doc(f.uid('admin')).set({ count: 3, yes: 1, exclude: 2, private: true });
  for (const action of ['progress', 'dashboard'])
    assert.deepEqual((await f.admin(action)).personal, { ...empty, count: 3, yes: 1, exclude: 2 });
  await f.application('a').update({ status: 'revoked' });
  await rejects(own('a'));
});

test('tutorial is a private, task-scoped member read and rechecks access before returning bytes', async () => {
  let fetched = 0;
  const original = readFileSync(new URL('../tutorial-test.mp4', import.meta.url));
  let data = original;
  let onDownload = async () => {};
  const bucket = {
    file(key) {
      assert.equal(key, path);
      return {
        async download() {
          fetched++;
          await onDownload();
          return [Buffer.from(data)];
        },
      };
    },
  };
  const f = await fixture([0, 0], 1, bucket);
  const path = 'tutorials/' + f.project + '/relevance/' + hash(data) + '.mp4';
  const url = 'gs://dermlab-223b5-derm1m-archive/' + path;
  for (const value of [
    null,
    'https://example.org/video',
    url + '?x',
    url.replace(f.project, 'other'),
    url.replace('relevance', 'other'),
    url.replace('tutorials', 'photos'),
  ]) {
    await f.ref.update({ tutorialUrl: value });
    assert.equal((await f.call('a', 'info')).tutorialAvailable, false);
    await rejects(f.call('a', 'tutorial', { url }), 409);
  }
  assert.equal(fetched, 0);
  await f.ref.update({
    tutorialUrl: url,
  });
  const overview = await f.call('a', 'contributions');
  assert.equal(overview.tutorialAvailable, true);
  const details = await f.call('a', 'info');
  assert.equal(details.tutorialAvailable, true);
  assert.equal(JSON.stringify([overview, details]).includes('gs://'), false);

  await rejects(f.call('a', 'tutorial', { admin: true }));
  await rejects(f.call('a', 'tutorial', { task: 'another' }), 404);
  await f.profile('a').update({ 'agreement.version': 1 });
  await rejects(f.call('a', 'tutorial'));
  assert.equal(fetched, 0);
  const playback = await f.call('b', 'tutorial', { url: 'https://example.org', slot: 19, durationMs: 1 });
  assert.deepEqual(playback.bytes, original);
  assert.equal(playback.playback.durationMs, 3000);
  assert.equal((await f.call('b', 'info')).acknowledged, false);
  assert.equal((await f.ref.collection('votes').get()).empty, true);
  data = 'unexpected content';
  await rejects(f.call('b', 'tutorial'), 503);
  data = original;
  onDownload = () => f.application('b').update({ status: 'revoked' });
  await rejects(f.call('b', 'tutorial'));
  await rejects(f.call('b', 'tutorial'));
  assert.equal(fetched, 3);
});

test('task prerequisites guard existing leases, direct calls and adjudication, leaving browsing separate', async () => {
  const data = readFileSync(new URL('../tutorial-test.mp4', import.meta.url));
  // Set a longer movie header to exercise multiple checkpoints on a fake clock.
  data.writeUInt32BE(24000, data.indexOf('mvhd') + 20);
  const f = await fixture([0, 0], 1, { file: () => ({ download: async () => [Buffer.from(data)] }) });
  await f.release();
  const old = await f.lease('a');
  const url =
    'gs://dermlab-223b5-derm1m-archive/tutorials/' + f.project + '/relevance/' + hash(data) + '.mp4';
  const rule = { revision: 1 };
  await f.ref.update({ tutorialUrl: url, reviewRequirements: { watchTutorial: false } });
  assert.equal((await f.call('a', 'info')).requirements.ready, false);
  await rejects(f.ack('a'), 409);
  await rejects(f.call('a', 'tutorial'), 409);
  await f.ref.update({ reviewRequirements: { watchTutorial: rule } });
  const info = await f.call('a', 'info');
  assert.equal(info.acknowledged, false);
  assert.equal(info.requirements.results.watchTutorial.valid, true);
  assert.equal(info.firstTutorial, true);
  assert.equal((await f.call('a', 'info')).firstTutorial, true);
  assert.equal((await f.admin('info')).firstTutorial, false);
  await rejects(f.submit('a', 'next', { requirements: { ready: true } }), 409);
  await rejects(f.submit('a', 'image', old), 409);
  await rejects(f.submit('a', 'prefetch', old), 409);
  await rejects(f.vote('a', 'yes', old), 409);
  await rejects(f.ack('admin'), 409);
  assert.ok((await f.admin('tutorial')).playback.token);
  assert.equal((await f.admin('browse', { batch: '00', filter: 'tier1' })).photos.length, 1);
  const watch = async (who) => (await f.call(who, 'tutorial')).playback;
  const progress = (who, grant, watchedMs, ended = false) =>
    f.call(who, 'tutorialProgress', { token: grant.token, watchedMs, ended });
  const first = await watch('a');
  assert.equal(first.watchedMs, 0);
  assert.equal((await f.call('a', 'info')).firstTutorial, false);
  assert.equal((await f.call('b', 'info')).firstTutorial, true);
  await rejects(f.ack('a'), 409);
  await rejects(progress('a', first, 24000, true), 409);
  await rejects(progress('a', first, 6000), 409);
  f.advance(3000);
  await rejects(progress('b', first, 6000), 409);
  await rejects(progress('a', first, 6000, true), 409);
  await progress('a', first, 6000);
  const second = await watch('a');
  assert.equal(second.watchedMs, 6000);
  assert.equal((await f.call('a', 'info')).firstTutorial, false);
  f.advance(30000);
  await rejects(progress('a', first, 12000), 409);
  await rejects(progress('a', second, 4000), 409);
  await rejects(progress('a', second, 24000, true), 409);
  await progress('a', second, 12000);
  await rejects(progress('a', second, 18000), 409);
  f.advance(6000);
  await rejects(progress('a', second, 24000), 409);
  const res = await progress('a', second, 24000, true);
  assert.equal(res.complete, true);
  assert.deepEqual(await progress('a', second, 24000, true), res);
  assert.equal((await watch('a')).complete, true);
  assert.equal((await f.call('a', 'info')).firstTutorial, false);
  assert.equal((await f.call('a', 'info')).acknowledged, true);
  assert.equal((await f.submit('a', 'next')).token, old.token);
  const other = await watch('b');
  assert.equal(other.watchedMs, 0);
  await rejects(f.ack('b'), 409);
  f.advance(6000);
  await progress('b', other, 12000);
  f.advance(6000);
  await progress('b', other, 24000, true);
  assert.equal((await f.call('b', 'info')).acknowledged, false);
  await rejects(f.submit('b', 'next'), 409);
  await f.ack('b');
  assert.equal((await f.call('b', 'info')).requirements.ready, true);
  await f.vote('a', 'yes', old);
  await f.vote('b', 'yes');
  await f.release('01');
  assert.equal((await f.call('a', 'info')).requirements.ready, true);
  assert.ok((await f.submit('a', 'next', { batch: '01' })).token);
  await f.ref.update({ reviewRequirements: { watchTutorial: rule, unknown: {} } });
  await rejects(f.submit('a', 'next', { batch: '01' }), 409);
  const replacement = hash('updated');
  await f.ref.update({
    tutorialUrl: url.replace(hash(data), replacement),
    reviewRequirements: { watchTutorial: rule },
  });
  await rejects(f.ack('a'), 409);
  assert.equal((await f.call('a', 'info')).requirements.ready, false);
  await rejects(progress('a', second, 24000, true), 409);
  await rejects(f.submit('a', 'next', { batch: '01' }), 409);
  const tutorialUrl = url.replace(hash(data), replacement);
  const prior = f.ref.collection('acknowledgements').doc(f.uid('a'));
  const originalReceipt = (await prior.get()).data();
  assert.equal((await f.call('a', 'info')).firstTutorial, false);
  await f.ref.update({tutorialCompatibility: {tutorialUrl, completedMedia:[hash(data)]}});
  assert.equal((await f.call('a','info')).acknowledged, true);
  assert.ok((await f.submit('a','next',{batch:'01'})).token);
  assert.deepEqual((await prior.get()).data(), originalReceipt);
  await rejects(f.ack('c'),409);
  await prior.update({'requirements.watchTutorial.watchedMs':23000});
  await rejects(f.ack('a'),409);
  await prior.set(originalReceipt);
  await f.ref.update({'tutorialCompatibility.completedMedia':[hash(data),'invalid']});
  await rejects(f.ack('a'),409);
  await f.ref.update({'tutorialCompatibility.completedMedia':[hash(data)],tutorialUrl:url.replace(hash(data),hash('later'))});
  await rejects(f.ack('a'),409);
});

test('leaderboard periods include the entire final Eastern day and switch without cross-period credit', async () => {
  const f=await fixture();
  const winter = contests[0];
  assert.equal(winter.from,Date.parse('2026-12-01T05:00Z'));
  assert.equal(winter.until,Date.parse('2027-02-01T05:00Z'));
  assert.equal(winter.endDate,'2027-01-31');
  assert.equal(winter.pointsPerPhoto,10);
  assert.throws(()=>periods([{...winter,unsurePoints:-1}]));
  assert.throws(()=>periods([{...winter,sameTierPenalty:-1}]));
  assert.throws(()=>periods([{...winter,pointsPerPhoto:0}]));
  assert.throws(()=>periods([winter,winter]));
  const schedule=periods([{...winter,project:f.project},
    {...winter,project:f.project,pointsPerPhoto:3,startsAt:winter.endsBefore,endsBefore:'2027-03-01T00:00:00-05:00'}]);
  let now=winter.from-1;
  const run=createService({db,projects:f.projects,schedule,clock:()=>now,store:f.store});
  const fetch=()=>run({email:'test@example.test',uid:f.uid('a'),email_verified:true},
    {project:f.project,task:'relevance',action:'leaderboard'});
  assert.deepEqual(await fetch(),{leaderboard:null});
  now=winter.from;
  assert.deepEqual((await fetch()).leaderboard.leaders,[]);
  now=winter.until-1;
  const batch=db.batch();
  for (const [i,at] of [winter.from-1,winter.from,winter.until-1,winter.until].entries()) {
    batch.set(f.ref.collection('votes').doc('v'+i),{batch:'00',photo:'p'+i,at:new Date(at),active:true,uid:f.uid('a'),final:'yes',decisionActions:['v'+i]});
  }
  const votes=f.ref.collection('votes');
  batch.set(votes.doc('zearly'),{batch:'00',photo:'later',at:new Date(winter.until-1000),active:true,uid:f.uid('a'),final:null,answer:'unsure'});
  await batch.commit();
  // A January Unsure and a later credit are both validated by February's decision.
  const wait=await fetch();
  assert.deepEqual(wait.leaderboard.personal,{score:20,pending:10,excluded:false});
  const adminBoard=async period=>(await run({email:'test@example.test',uid:f.uid('admin'),email_verified:true},
    {project:f.project,task:'relevance',action:'leaderboard',admin:true,period})).leaderboard;
  assert.equal((await adminBoard(schedule[0].id)).leaders[0].pending,10);
  now=winter.until;
  assert.equal((await fetch()).leaderboard.leaders[0].score,3);
  assert.equal((await adminBoard(schedule[1].id)).leaders[0].pending,3);
  assert.equal((await adminBoard(schedule[0].id)).leaders[0].pending,undefined);
  const end={final:'yes',decisionActions:['zearly','close']};
  const done=db.batch();
  done.update(votes.doc('zearly'),end);
  done.set(votes.doc('close'),{batch:'00',photo:'later',at:new Date(winter.until+1),active:true,uid:f.uid('b'),...end});
  done.set(votes.doc('late'),{batch:'00',photo:'later',at:new Date(winter.until+2),active:true,uid:f.uid('c'),counted:false});
  await done.commit();
  const completed=(await fetch()).leaderboard;
  assert.deepEqual(completed.personal,{score:6,pending:0,excluded:false});
  assert.deepEqual(completed.leaders.map(r=>r.score),[6,3,3]);
  assert.equal((await fetch()).leaderboard.endDate,'2027-02-28');
  const past=await run({email:'test@example.test',uid:f.uid('admin'),email_verified:true},
    {project:f.project,task:'relevance',action:'leaderboard',admin:true,period:schedule[0].id});
  assert.equal(past.leaderboard.ended,true);
  assert.equal(past.leaderboard.leaders[0].score,20);
  assert(!('pending' in past.leaderboard.leaders[0]));
  assert.equal(past.leaderboard.periods.length,2);
});

test('leaderboard backfills identical timestamps once, limits disclosure and replaces excluded or revoked leaders',async()=>{
  const f=await fixture();
  const sub=f.ref.collection('votes');
  const stamp=new Date(Date.now()-5000);
  const root=f.ref.parent.parent;
  const batch=db.batch();
  const add=(key,who,extra={})=>batch.create(sub.doc(key),{batch:'00',photo:key,final:'yes',decisionActions:[key],at:stamp,active:true,uid:f.uid(who),...extra});
  for(let i=0;i<366;i++)add('vote'+i,'a');
  add('withdrawn','a',{active:false});
  add('overturned','a',{outcome:'overturned',sameTier:true,higherTier:true});
  add('higher-tier','a',{outcome:'overturned',sameTier:false,higherTier:true});
  add('late','a',{counted:false,photo:'vote0',decisionActions:[],final:null,outcome:'credit-only'});
  add('unsure','a',{outcome:'unsure'});
  batch.update(f.profile('a'),{firstName:'Anna Marie',lastName:'Smith'});
  batch.set(f.profile('a').collection('media').doc('avatar'),{thumbnail:Buffer.from('sample'),version:'hidden'});
  for(let i=0;i<29;i++){
    const name='r'+i;
    batch.set(f.application(name),{status:'accepted',qualification:{type:'resident'},decidedAt:stamp});
    batch.set(f.profile(name),{firstName:'New'+i,lastName:'Reviewer'});
    add('other'+i,name);
  }
  await batch.commit();
  const open=()=>f.call('a','leaderboard').then(r=>r.leaderboard.leaders);
  const list=await open();
  assert.deepEqual(await open(),list);
  assert.equal(list.length,25);
  assert.deepEqual(list[0],{firstName:'Anna',lastName:'S.',thumbnail:Buffer.from('sample').toString('base64'),
    score:369,rank:1,you:true});
  assert.deepEqual(list.slice(1).map(r=>r.rank),Array(24).fill(2));
  assert.doesNotMatch(JSON.stringify(list),/Smith|Marie|@|hidden|phone|institution|uid|answer|email/);
  const full = (await f.admin('leaderboard')).leaderboard.leaders[0];
  assert.equal(full.firstName,'Anna Marie');
  assert.equal(full.lastName,'Smith');
  const state=()=>db.runTransaction(tx=>memberContests(tx,root,f.uid('a'),Date.now(),f.schedule));
  const [p]=await state();
  const request={member:f.uid('a'),period:p.id,revision:0,excluded:true};
  await rejects(f.call('b','setLeaderboardExclusion',{...request,admin:true}));
  await rejects(f.call('b','leaderboard',{period:p.id}),400);
  await rejects(f.admin('setLeaderboardExclusion',{...request,period:'previous'}),409);
  await rejects(f.admin('setLeaderboardExclusion',{...request,member:f.uid('outsider')}),404);
  await f.admin('setLeaderboardExclusion',request);
  assert.equal((await state())[0].excluded,true);
  const removed=await open();
  assert.equal(removed.length,25);
  assert.equal(removed[0].score,1);
  assert.equal(removed.some(r=>r.you),false);
  await rejects(f.admin('setLeaderboardExclusion',request),409);
  await f.admin('setLeaderboardExclusion',{...request,revision:1,excluded:false});
  assert.equal((await open())[0].score,369);
  const changes=await f.ref.collection('leaderboards').doc(p.id).collection('changes').get();
  assert.equal(changes.size,2);
  assert.ok(changes.docs.every(doc=>doc.get('changedBy')===f.uid('admin')));
  await f.application('a').update({status:'revoked'});
  await rejects(open());
  assert.equal((await f.call('b','leaderboard')).leaderboard.leaders[0].score,1);
  await rejects(f.call('stranger','leaderboard'));
});

test('leaderboard presentation is admin-only, versioned, contest-scoped and independent of credit',async()=>{
  const f=await fixture();
  await f.release();
  await f.vote('a','yes');
  await f.vote('b','yes');
  const board=async()=> (await f.call('a','leaderboard')).leaderboard;
  const admin=async()=> (await f.admin('leaderboard')).leaderboard;
  const before=await board();
  assert.deepEqual(before.trophyRanks,[1,2]);
  assert.equal(before.leaders[0].member,undefined);
  const config=await admin();
  assert.ok(config.leaders[0].member);
  const data={period:config.id,prize:'New gift',trophyRanks:[1,2,3],appearanceRevision:0};
  await rejects(f.call('a','leaderboard',{admin:true}));
  await rejects(f.call('a','setLeaderboardDisplay',{...data,admin:true}));
  for(const trophyRanks of [[0],[11],[1,1],['2']])
    await rejects(f.admin('setLeaderboardDisplay',{...data,trophyRanks}),400);
  await rejects(f.admin('setLeaderboardDisplay',{...data,period:'stale'}),409);
  await f.admin('setLeaderboardDisplay',data);
  await rejects(f.admin('setLeaderboardDisplay',data),409);
  const after=await board();
  assert.deepEqual(after.leaders,before.leaders);
  assert.deepEqual(after.trophyRanks,[1,2,3]);
  assert.equal(after.prize,'New gift');
  assert.equal(after.appearanceRevision,undefined);
  assert.equal((await admin()).appearanceRevision,1);
});

test('share links are unique, scoped, revocable, and separate from application decisions',async()=>{
  const {resolveInvite}=await import('./invites.mjs');
  const f=await fixture();
  const root=f.ref.parent.parent;
  await root.update({privacy:'unlisted',applicationMethod:'apply'});
  await f.profile('a').update({firstName:'Ana Maria',lastName:'Hernandez'});
  await f.application('a').update({firstName:'Ana Maria',lastName:'Hernandez'});
  const publicView=resolveInvite(db);
  const issue=()=>f.call('a','friendLink');
  const {code}=await issue();
  assert.match(code,/^[a-zA-Z0-9_-]{32}$/);
  assert.equal((await issue()).code,code);
  assert.notEqual((await f.call('b','friendLink')).code,code);
  const request={project:f.project,code};
  await rejects(f.call('other','friendLink'));
  await rejects(f.call('b','referralReport',{admin:true}));
  await rejects(publicView({...request,code:'bad'}),400);
  assert.deepEqual(await publicView({...request,project:randomUUID()}),{inviter:null});
  assert.deepEqual(await publicView(request),{inviter:'Ana H.'});
  await publicView(request);
  await root.collection('referrals').doc(f.uid('c')).set({code,at:new Date()});
  await f.application('c').update({firstName:'Max',lastName:'Lee',status:'pending'});
  const read=async()=> (await f.admin('referralReport',{inviter:f.uid('a')})).rows[0];
  const row=await read();
  assert.equal(row.opens,2);
  assert.deepEqual(row.applicants,[{name:'Max Lee',status:'pending'}]);
  assert.equal(JSON.stringify(row).includes(code),false);
  await f.application('c').update({status:'accepted'});
  assert.equal((await read()).applicants[0].status,'accepted');
  await root.update({privacy:'private'});
  assert.deepEqual(await publicView(request),{inviter:null});
  await rejects(issue(),409);
  await root.update({privacy:'unlisted'});
  await f.application('a').update({status:'revoked'});
  await rejects(issue());
  assert.deepEqual(await publicView(request),{inviter:null});
  assert.equal((await read()).opens,2);
});

test('admin calendar manages dates, winners, upcoming eligibility and history while preserving posted scores',async()=>{
  const f=await fixture();
  let now=Date.parse('2027-01-20T12:00:00-05:00');
  const schedule=periods([{...contests[0],project:f.project}]);
  const service=createService({db,projects:f.projects,schedule,clock:()=>now,store:f.store});
  const call=(user,action,values={})=>service({email:'test@example.test',uid:f.uid(user),email_verified:true},
    {project:f.project,task:'relevance',action,admin:user==='admin',...values});
  const admin=(action,data)=>call('admin',action,data);
  const get=()=>admin('contestCalendar');
  const save=data=>admin('saveCompetition',data);
  for(const action of ['contestCalendar','saveCompetition','competitionMembers']) {
    await rejects(call('a',action));
    await rejects(call('b',action,{admin:true,...(action==='saveCompetition'?{revision:0,appearanceRevision:0,cancel:true}:{}),period:schedule[0].id}));
  }
  const first=await get();
  const original=first.periods[0];
  assert.equal(first.today,'2027-01-20');
  assert.equal(original.status,'current');
  assert.equal(original.winners,1);
  assert.equal(original.pointsPerPhoto,10);
  assert.equal(original.sameTierPenalty,0);
  const vote=f.ref.collection('votes').doc('decider');
  await vote.set({batch:'00',photo:'test',uid:f.uid('a'),active:true,at:new Date(now-10000),decisionActions:[vote.id],final:'yes'});
  const live=async()=> (await call('a','leaderboard')).leaderboard;
  assert.equal((await live()).leaders[0].score,10);
  const edit={revision:0,appearanceRevision:0,period:original.id,startDate:original.startDate,endDate:'2027-02-07',prize:'Gift',pointsPerPhoto:25,trophyRanks:[1,2],winners:2};
  for(const values of [{startDate:'2026-12-02'},{endDate:'2027-01-19'},{endDate:'2027-02-30'},{winners:0},{winners:11},{winners:2.1},{trophyRanks:[1,1]}])
    await rejects(save({...edit,...values}),400);
  for (const pointsPerPhoto of [0,-1,1.2,'10',null,true,1000001])
    await rejects(save({...edit,pointsPerPhoto}),400);
  for(const unsurePoints of [-1,1.5,'100',true,null,1000001])
    await rejects(save({...edit,unsurePoints}),400);
  await rejects(call('a','leaderboard',{unsurePoints:0}),400);
  for(const sameTierPenalty of [-1,1.5,'100',true,null,1000001])
    await rejects(save({...edit,sameTierPenalty}),400);
  await rejects(call('a','leaderboard',{sameTierPenalty:0}),400);
  await rejects(call('a','leaderboard',{pointsPerPhoto:200}),400);
  await rejects(save({...edit,cancel:true}),409);
  await save(edit);
  await rejects(save(edit),409);
  const changed=await live();
  assert.equal(changed.leaders[0].score,25);
  assert.equal(changed.personal.score,25);
  assert.equal((await get()).periods[0].pointsPerPhoto,25);
  assert.equal(changed.winners,2);
  assert.equal(changed.endDate,'2027-02-07');
  const future={...edit,period:undefined,revision:1,startDate:'2027-02-08',endDate:'2027-03-14',winners:3,pointsPerPhoto:5};
  await rejects(save({...future,startDate:'2027-02-07'}),409);
  await rejects(save({...future,startDate:first.today}),400);
  const next=await save(future);
  assert.equal((await get()).periods[0].status,'upcoming');
  const members=()=>admin('competitionMembers',{period:next.period}).then(r=>r.members);
  const person=(await members()).find(p=>p.id===f.uid('a'));
  assert.equal(person.excluded,false);
  assert.doesNotMatch(JSON.stringify(person),/email|phone|city|pending|qualification/);
  await admin('setLeaderboardExclusion',{period:next.period,member:person.id,revision:0,excluded:true});
  assert.equal((await members()).find(p=>p.id===person.id).excluded,true);
  assert.equal((await live()).leaders[0].score,25);
  await save({...future,period:next.period,revision:2,appearanceRevision:1,endDate:'2027-03-15'});
  const cancel=await save({...future,startDate:'2027-03-16',endDate:'2027-03-17',revision:3});
  await save({...cancel,appearanceRevision:1,cancel:true});
  now=Date.parse('2027-02-08T00:00:00-05:00');
  assert.equal((await live()).winners,3);
  assert.equal((await live()).pointsPerPhoto,5);
  assert.equal((await live()).personal.excluded,true);
  assert.deepEqual((await get()).periods.map(r=>r.status),['current','past']);
  assert.equal((await admin('leaderboard',{period:original.id})).leaderboard.leaders[0].score,25);
  await rejects(save({...edit,revision:5,appearanceRevision:1}),409);
  await rejects(admin('setLeaderboardExclusion',{period:original.id,member:person.id,revision:0,excluded:true}),409);
  now=Date.parse('2027-03-16T00:00:00-04:00');
  assert.equal(await live(),null);
  assert.equal((await get()).periods[0].status,'past');
});

test('near-release reminders count distinct photos, clear on undo and pause, and respect the completion gate',async()=>{
  const f=await fixture([0,0],10);
  await f.release();
  const progress=()=>f.admin('progress');
  const ref=f.ref.collection('batches').doc('00');
  const items=(await ref.collection('items').get()).docs;
  async function update(photos,step,tier) {
    const batch=db.batch();
    for(const doc of photos) batch.update(doc.ref,{tier,state:{step,tier}});
    await batch.commit();
  }
  await update(items.slice(0,8),'yes',1);
  assert.deepEqual((await progress()).alerts,[]);
  await update([items[8]],'no',1);
  assert.deepEqual((await progress()).alerts,['firstReview']);
  await update([items[8]],'start',1);
  assert.deepEqual((await progress()).alerts,[]);
  await update(items.slice(0,6),'finished',0);
  await update(items.slice(6,9),'escalated',2);
  assert.deepEqual((await progress()).alerts,['firstReview','firstStage']);
  assert.equal((await progress()).throughFirst,9);
  assert.equal((await progress()).reviewed,9);
  await rejects(f.release('01'),409);
  await f.admin('pause',{batch:'00'});
  assert.deepEqual((await progress()).alerts,[]);
  await f.admin('resume',{batch:'00'});
  await update(items,'finished',0);
  const complete=await f.admin('dashboard');
  assert.deepEqual(complete.releaseStatus.alerts,['firstReview','firstStage','ready']);
  await f.release('01');
  assert.deepEqual((await progress()).alerts,[]);
});

test('admin contributions start with the latest vote across pages, filters and equal timestamps', async () => {
  const f = await fixture();
  await f.release();
  const votes = f.ref.collection('votes');
  const start = 1700000000000;
  const rows = Array.from({ length: 114 }, (_, n) => ({
    id: hash('review-' + n),
    at: new Date(start + Math.floor(n / 4) * 1000),
    uid: f.uid(n % 3 ? 'a' : 'b'),
    batch: n % 2 ? '00' : '01',
    outcome: 'agreed',
    final: 'yes',
    active: true,
  }));
  const write = db.batch();
  for (const row of rows) write.create(votes.doc(row.id), row);
  await write.commit();
  rows.sort((a, b) => b.at - a.at || (b.id > a.id ? 1 : -1));
  const first = await f.admin('report');
  assert.equal(first.rows.length, 50);
  assert.equal(first.cursor, rows[49].id);
  const newer = { ...rows[0], id: hash('new approval'), at: new Date(start + 50000) };
  await votes.doc(newer.id).create(newer);
  const second = await f.admin('report', { cursor: first.cursor });
  const last = await f.admin('report', { cursor: second.cursor });
  assert.equal(last.cursor, null);
  assert.deepEqual([...first.rows, ...second.rows, ...last.rows].map(r => r.id), rows.map(r => r.id));
  assert.equal((await f.admin('report')).rows[0].id, newer.id);
  const from = start + 1000, to = start + 7000;
  const query = { uid: f.uid('a'), batch: '00', outcome: 'agreed', from, to };
  const filtered = await f.admin('report', query);
  assert.deepEqual(filtered.rows.map(r => r.id), rows.filter(r =>
    r.uid === query.uid && r.batch === '00' && r.at >= from && r.at < to).map(r => r.id));
  assert.equal(filtered.cursor, null);
  const oldest = await f.admin('report', { sort: 'oldest' });
  const middle = await f.admin('report', { sort: 'oldest', cursor: oldest.cursor });
  const latest = await f.admin('report', { sort: 'oldest', cursor: middle.cursor });
  assert.deepEqual([...oldest.rows, ...middle.rows, ...latest.rows].map(r => r.id),
    [...rows].reverse().concat(newer).map(r => r.id));
  const ascending = await f.admin('report', { ...query, sort: 'oldest' });
  assert.deepEqual(ascending.rows.map(r => r.id), filtered.rows.map(r => r.id).reverse());
  await rejects(f.admin('report', { sort: 'other' }), 400);
  await rejects(f.admin('report', { cursor: hash('missing') }), 400);
  await rejects(f.admin('report', { from: 'invalid' }), 400);
  await rejects(f.call('a', 'report', { cursor: first.cursor }));
});

test('attending assignments and prefetch drain tier 3, then 2, then 1 before ending',async()=>{
 const f=await fixture([0,0],6);
 f.store.caption=()=> 'Higher tier only';
 await overlap(f,['resident/1','attending/1','attending/2']);
 const directory=f.ref.collection('batches').doc('00').collection('queue').doc('0');
 const initial=(await directory.get()).data();
 for (let i=0;i<4;i++){
   const key='p'+i;
   const rest=Object.fromEntries(Object.keys(initial).filter(k=>k!==key).map(k=>[k,null]));
   const saved=(await directory.get()).data();
   await directory.update(rest);
   await f.vote('a','unsure');
   await f.vote('b','unsure');
   if(i<2) await f.vote('resident','unsure');
   delete saved[key];
   await directory.update(saved);
 }
 const first=await f.lease('attending');
 await f.submit('attending','prefetch',first);
 const staged=await participantData(f,'attending');
 assert.deepEqual(staged.reviewBuffer.map(x=>x.tier),[3,2,2,1,1]);
 for(const tier of [3,3,2,2,1,1]){
   const next=await f.lease('attending');
   assert.equal((await participantData(f,'attending')).review.current.tier,tier);
   assert.equal(next.caption,tier>=2?'Higher tier only':undefined);
   await f.vote('attending','yes',next);
 }
 assert.equal((await f.lease('attending')).token,undefined);
 const actions=await db.collection('activityLog').where('uid','==',f.uid('attending')).get();
 assert.equal(actions.size,6);
 for(const event of actions.docs){
   assert.equal(event.data().action,'vote');
   assert.equal(event.data().source,'service');
   assert.ok(!Object.hasOwn(event.data(),'photo')&&!Object.hasOwn(event.data(),'answer'));
 }
});
test('guest standings contain only current ranks, real validated scores and irreversibly reduced WebPs', async()=>{
 const f=await fixture();
 const root=f.ref.parent.parent;
 await root.update({privacy:'unlisted'});
 const project=root.id,task=f.ref.id,fields={project,task};
 const p={...f.schedule[0],pointsPerPhoto:10};
 let now=Date.now();
 const guest=leaderboardPreview(db,{...fields,schedule:[p],clock:()=>now});
 const image=await sharp({create:{width:256,height:256,channels:3,background:'#c0643f'}})
   .composite([{input:Buffer.from('<svg width="256" height="256"><circle cx="120" cy="94" r="45" fill="white"/></svg>')}])
   .withMetadata().webp().toBuffer();
 await f.profile('a').update({firstName:'HiddenName',lastName:'PrivateLastName'});
 await f.profile('a').collection('media').doc('avatar').set({version:'private-version',thumbnail:image});
 await f.profile('b').collection('media').doc('avatar').set({thumbnail:Buffer.from('invalid')});
 const board=f.ref.collection('leaderboards').doc(p.id);
 await board.set({trophyRanks:[1,3],prize:'Test prize',winners:3});
 const add=(name,score,excluded=false)=>board.collection('participants').doc(f.uid(name)).set({score,excluded});
 await Promise.all([add('a',10),add('b',10),add('c',2),add('admin',1100),add('d',50,true),add('e',200)]);
 await f.application('e').update({revokedAt:new Date()});
 for(const more of [{admin:true},{member:'a'},{period:p.id},{project:'other'},{task:'other'},{includePhotos:true}])
   await rejects(guest({...fields,...more}),400);
 const {leaderboard:data}=await guest(fields);
 assert.deepEqual(Object.keys(data).sort(),['endDate','endsAt','leaders','prize','trophyRanks','winners']);
 assert.deepEqual(data.leaders.map(r=>[r.rank,r.score]),[[1,100],[1,100],[3,20]]);
 for(const row of data.leaders)assert.deepEqual(Object.keys(row).sort(),['blurred','rank','score']);
 assert.equal(data.prize,'Test prize');
 assert.equal(data.winners,3);
 assert.deepEqual(data.trophyRanks,[1,3]);
 assert.doesNotMatch(JSON.stringify(data),/HiddenName|PrivateLastName|private-version|member|thumbnail|pending|email|uid/);
 assert.ok(!JSON.stringify(data).includes(f.uid('a')));
 assert.equal(data.leaders.filter(r=>!!r.blurred).length,1);
 const bytes=Buffer.from(data.leaders.find(r=>r.blurred).blurred,'base64');
 assert.notDeepEqual(bytes,image);
 const info=await sharp(bytes).metadata();
 assert.deepEqual([info.format,info.width,info.height,info.exif,info.icc,info.xmp],['webp',36,36,undefined,undefined,undefined]);
 await add('b',500,true);
 now+=11000;
 assert.deepEqual((await guest(fields)).leaderboard.leaders.map(r=>r.score),[100,20]);
 for(const privacy of ['private','public']){
  await root.update({privacy});now+=11000;
  assert.equal((await guest(fields)).leaderboard,null);
 }
 await root.update({privacy:'unlisted',status:'archived'});now+=11000;
 assert.equal((await guest(fields)).leaderboard,null);
 await root.update({status:'active'});now=p.until;
 assert.equal((await guest(fields)).leaderboard,null);
});

test('a tutorial can clarify choices without modifying the released policy or leaking a prior lesson', async () => {
  const f = await fixture();
  await f.release();
  const original = (await f.call('a','info')).onboarding;
  const url = 'gs://dermlab-223b5-derm1m-archive/tutorials/' + f.project + '/relevance/' + hash('first') + '.mp4';
  const reviewGuidance = {
    tutorialUrl: url, no:'Exclude dermatopathology slides.', yes:'Include dermoscopy.',
    reminder:'Choose No for dermatopathology.', unsure:123, revision:9, extra:'ignored',
  };
  await f.ref.update({tutorialUrl:url,reviewGuidance});
  const current = await f.call('a','info');
  assert.equal(current.requirements.ready,false);
  assert.deepEqual(current.onboarding,{
    ...original, reminder:reviewGuidance.reminder,
    examples:{...original.examples,no:reviewGuidance.no,yes:reviewGuidance.yes},
  });
  assert.deepEqual((await f.ref.collection('versions').doc('1').get()).data().onboarding,original);
  await f.ref.update({tutorialUrl:url.replace(hash('first'),hash('next'))});
  assert.deepEqual((await f.call('a','info')).onboarding,original);
});

test('only active higher-tier assignments carry source captions, including restores and corrections', async () => {
  const f=await fixture();
  await overlap(f,['resident/1','attending/1','attending/2']);
  const calls=[];
  f.store.caption=async (_,batch,id)=>{
    calls.push({batch,id});
    return 'Source caption for testing';
  };
  const first=await f.lease('a');
  assert(!Object.hasOwn(first,'caption'));
  const forged=await f.submit('a','next',{tier:3,caption:true,photo:hash('guessed')});
  assert(!Object.hasOwn(forged,'caption'));
  await f.vote('a','unsure',first);
  await f.vote('b','unsure');
  assert.equal(calls.length,0);
  const r=await f.lease('resident');
  assert.equal(r.caption,'Source caption for testing');
  assert.equal((await f.submit('resident','next')).caption,r.caption);
  assert(!JSON.stringify(await f.submit('resident','prefetch',r)).includes('caption'));
  const result=await f.vote('resident','unsure',r);
  const op=randomUUID();
  const restored=await f.undo('resident',result.vote,op);
  assert.equal(restored.caption,r.caption);
  assert.deepEqual(await f.undo('resident',result.vote,op),restored);
  await f.submit('resident','image',{token:restored.token});
  await f.vote('resident','unsure',restored);
  const high=await f.lease('attending');
  assert.equal(high.caption,r.caption);
  await f.vote('attending','unsure',high);
  const end=await f.lease('admin');
  assert.equal(end.caption,r.caption);
  assert.ok(calls.every(item=>item.batch==='00'&&item.id===hash('00-0')));
  for(const collection of ['requests','votes']) {
    const log=await f.ref.collection(collection).get();
    assert(!JSON.stringify(log.docs.map(d=>d.data())).includes(r.caption));
  }
});

test('a revoked assignment cannot return a caption after a cold read', async()=>{
  const f=await fixture();
  await f.release();
  await f.vote('a','unsure');
  await f.vote('b','unsure');
  f.store.caption=async()=>{
    await f.application('resident').update({status:'revoked'});
    return 'Confidential caption';
  };
  await rejects(f.lease('resident'));
});

test('standings show the first 25 and at most two eligible people either side of the viewer across pages', async () => {
  const f=await fixture();
  const board=f.ref.collection('leaderboards').doc(f.schedule[0].id);
  const participant=name=>board.collection('participants').doc(f.uid(name));
  const setup=db.batch();
  for(let n=1;n<=54;n++){
    const name='p'+n;
    setup.set(f.application(name),{status:'accepted',decidedAt:new Date(),qualification:{type:'resident'}});
    setup.set(f.profile(name),{firstName:'Name'+n,lastName:'Hidden'});
    setup.set(participant(name),{score:1000-n*10});
  }
  setup.set(participant('a'),{score:585});
  setup.set(participant('b'),{score:999,excluded:true});
  setup.set(participant('c'),{score:998});
  setup.update(f.application('c'),{revokedAt:new Date()});
  await setup.commit();
  const read=async(name='a')=>(await f.call(name,'leaderboard')).leaderboard;
  const data=await read();
  assert.equal(data.leaders.length,25);
  assert.deepEqual(data.leaders.map(p=>p.rank),Array.from({length:25},(_,i)=>i+1));
  assert.deepEqual(data.nearby.map(p=>p.rank),[40,41,42,43,44]);
  assert.deepEqual(data.nearby.map(p=>p.you),[false,false,true,false,false]);
  assert.doesNotMatch(JSON.stringify(data.nearby),/Hidden|member|Name36|pending|email/);
  const first=await read('b');
  assert.equal(first.nearby,undefined);
  assert.equal(first.comparison.offset,0);
  assert.equal(first.comparison.score,999);
  assert(first.comparison.you);
  assert(!('rank' in first.comparison));
  assert.deepEqual(first.leaders,data.leaders);
  assert(!data.comparison);
  assert(!(await f.admin('leaderboard')).leaderboard.comparison);
  assert.equal((await read('d')).nearby,undefined);
  await participant('a').update({score:745});
  const edge=await read();
  assert.deepEqual(edge.nearby.map(p=>p.rank),[26,27,28]);
  assert.equal(edge.nearby[0].you,true);
  await participant('a').update({score:755});
  const inside=await read();
  assert.equal(inside.leaders[24].you,true);
  assert.equal(inside.nearby,undefined);
  await participant('a').update({score:1});
  assert.deepEqual((await read()).nearby.map(p=>p.rank),[53,54,55]);
  await participant('p53').update({score:480});
  assert.deepEqual((await read()).nearby.map(p=>p.rank),[52,54,55]);
  await participant('a').update({excluded:true});
  const last = await read();
  assert.equal(last.comparison.offset,27);
  assert.equal(last.comparison.score,1);
  assert.deepEqual(last.nearby.map(p=>p.rank),[52,54]);
  await participant('a').update({score:585});
  const between = await read();
  assert.deepEqual(between.nearby.map(p=>p.rank),[40,41,42,43]);
  assert.equal(between.comparison.offset,27);
  assert(!('rank' in between.comparison));
  assert.equal(between.leaders.length,25);
  assert.equal(between.nearby.some(row=>row.you),false);
  assert.doesNotMatch(JSON.stringify(between.comparison),/member|uid|pending|email/);
  await participant('a').update({score:745});
  const edgePrivate=await read();
  assert.equal(edgePrivate.comparison.offset,25);
  assert.deepEqual(edgePrivate.nearby.map(p=>p.rank),[26,27]);
  await participant('a').update({score:755});
  const insidePrivate=await read();
  assert.equal(insidePrivate.comparison.offset,24);
  assert.deepEqual(insidePrivate.leaders,first.leaders);
  assert.equal(insidePrivate.nearby,undefined);
  await participant('a').update({score:480});
  const tie=await read();
  assert.deepEqual(tie.nearby.map(p=>p.rank),[52,52,54]);
  assert.equal(tie.comparison.offset,27);
  await participant('a').update({score:0});
  assert.equal((await read()).comparison,undefined);
  await f.ref.parent.parent.update({privacy:'unlisted'});
  const guest=leaderboardPreview(db,{project:f.project,schedule:f.schedule});
  const visible=(await guest({project:f.project,task:'relevance'})).leaderboard;
  assert.equal(visible.leaders.length,25);
  assert.equal(visible.nearby,undefined);
  assert.equal(visible.comparison,undefined);
  assert.doesNotMatch(JSON.stringify(visible),/firstName|lastName|Name1|pending|member|you/);
});

test('leaderboard pages keep ties, private comparisons, vacancies and authorized profiles consistent', async()=>{
  const f=await fixture();
  const board=f.ref.collection('leaderboards').doc(f.schedule[0].id);
  const participant=name=>board.collection('participants').doc(f.uid(name));
  const setup=db.batch();
  for(let n=1;n<=53;n++){
    const name='r'+n;
    setup.set(f.application(name),{status:'accepted',decidedAt:new Date()});
    setup.set(f.profile(name),{firstName:'Row'+n,lastName:'Family'});
    setup.set(participant(name),{score:n===26?975:1000-n});
  }
  setup.set(participant('a'),{score:960,excluded:true});
  setup.set(participant('b'),{score:966,excluded:true});
  setup.set(participant('c'),{score:962});
  const pending = f.ref.collection('leaderboardIndex').doc('finalized-v1').collection('pending');
  setup.set(pending.doc(f.uid('r26')),{score:1490});
  setup.set(pending.doc(f.uid('r27')),{score:130});
  setup.set(pending.doc(f.uid('r53')),{score:1});
  setup.update(f.application('c'),{revokedAt:new Date()});
  await setup.commit();
  const read=async(name,after)=>(await f.call(name,'leaderboard',after?{after}:{})).leaderboard;
  const first=await read('a');
  assert(first.next && first.comparison);
  assert.equal(first.leaders.length,25);
  assert.equal(first.leaders.at(-1).rank,25);
  assert(!first.next.includes(f.uid('r25')));
  const second=await read('a',first.next);
  assert.equal(second.leaders.length,25);
  assert.equal(second.leaders[0].rank,25);
  assert.equal(second.leaders[1].rank,27);
  assert.equal(second.leaders[24].rank,50);
  assert.equal(second.nearby,undefined);
  assert(second.comparison.you && !('rank' in second.comparison));
  assert(second.comparison.offset>=14 && second.comparison.offset<=15);
  const last=await read('a',second.next);
  assert.deepEqual(last.leaders.map(p=>p.rank),[51,52,53]);
  assert.equal(last.next,undefined);
  assert.equal(last.comparison,undefined);
  const rows=[...first.leaders,...second.leaders,...last.leaders];
  assert.equal(new Set(rows.map(p=>p.firstName)).size,53);
  assert.doesNotMatch(JSON.stringify(rows),/Family|member|email|pending|Test/);
  const admin=await read('admin');
  const adminNext=await read('admin',admin.next);
  assert(adminNext.leaders.every(p=>p.member === f.uid('r'+p.firstName.slice(3))));
  assert(adminNext.leaders.every(p=>p.lastName === 'Family'));
  // A tie spans the page boundary. Match estimates to accounts, never ranks.
  for (const row of [...admin.leaders,...adminNext.leaders])
    assert.equal(row.pending, row.member===f.uid('r26') ? 1490 : row.member===f.uid('r27') ? 130 : 0);
  assert.equal((await read('admin',adminNext.next)).leaders.at(-1).pending,1);
  assert(!adminNext.comparison);
  await rejects(read('a',admin.next),409);
  await rejects(read('a',first.next.replace(/^25[.]/,'9999975.')),409);
  await participant('r33').update({score:966});
  await rejects(read('a',second.next),409);
  await participant('r33').update({score:967});
  await rejects(read('d',first.next),409);
  await rejects(read('stranger',first.next));
  for(const after of ['x',{},-1,'0.'+'1'.repeat(64),'26.'+'1'.repeat(64)])
    await rejects(read('a',after),400);
  await f.application('r2').update({revokedAt:new Date()});
  await rejects(read('a',first.next),409);
  const updated=await read('a');
  const updatedMore=await read('a',updated.next);
  assert.equal(updatedMore.leaders[0].rank,26);
  await f.application('a').update({revokedAt:new Date()});
  await rejects(read('a',updated.next));
  await Promise.all([participant('r50').update({excluded:true}),participant('r51').update({excluded:true})]);
  const exactly=await read('d');
  const final=await read('d',exactly.next);
  assert.equal(final.leaders.length,25);
  assert.equal(final.next,undefined);
  await f.ref.parent.parent.update({privacy:'unlisted'});
  const preview=leaderboardPreview(db,{project:f.project,schedule:f.schedule});
  const input={project:f.project,task:'relevance'};
  assert.equal((await preview(input)).leaderboard.next,undefined);
  await rejects(preview({...input,after:exactly.next}),400);
});

test('a second release preserves the legacy open queue, retries, active assignments, and independent controls', async()=>{
  const f=await fixture([0,0],2);
  await f.release();
  const {openBatches,...legacy}=(await f.ref.get()).data();
  await f.ref.set(legacy); // Existing deployments have only a current pointer.
  const held=await f.lease('a');
  const options={batch:'01',confirm:'01',alongside:'00'};
  await rejects(f.call('a','release',options));
  await rejects(f.admin('release',{...options,confirm:'00'}),400);
  await rejects(f.admin('release',{...options,alongside:'02'}),409);
  const inventory=f.store.inventory;
  f.store.inventory=async()=>{throw Error('interrupted')};
  await assert.rejects(f.admin('release',options),/interrupted/);
  assert.equal((await f.admin('dashboard')).staging,'01');
  await rejects(f.submit('a','next',{batch:'01',acrossBatches:true}),409);
  await f.vote('a','yes',held);
  const inFlight=await f.lease('a');
  f.store.inventory=inventory;
  const dashboard=await f.admin('release',options);
  assert(dashboard.parallelReleases);
  assert.equal(dashboard.current,'01');
  assert.deepEqual(dashboard.batches.map(b=>b.status),['open','open']);
  assert.deepEqual((await f.ref.get()).data().openBatches,['00','01']);
  await f.admin('release',options);
  const ops=await f.ref.collection('operations').where('action','==','release').get();
  assert.equal(ops.size,2);
  assert.equal((await f.admin('dashboard',{focus:'00'})).viewed,'00');
  assert.equal((await f.admin('progress',{focus:'00'})).reviewed,1);
  assert.equal((await f.admin('progress')).reviewed,0);
  const resumed=await f.submit('a','next',{batch:'01',acrossBatches:true});
  assert.equal(resumed.token,inFlight.token);
  assert.equal(resumed.batch,'00');
  await f.vote('a','no',inFlight);
  const second=await f.submit('a','next',{acrossBatches:true});
  assert.equal(second.batch,'01');
  await rejects(f.submit('a','image',{token:second.token}),409);
  await f.admin('pause',{batch:'00'});
  assert.equal((await f.call('a','info')).batch,'01');
  await f.submit('a','image',second);
  await f.admin('resume',{batch:'00'});
  await f.admin('pause',{batch:'01'});
  await rejects(f.submit('a','image',second),409);
  assert.equal((await f.call('b','info')).batch,'00');
  await f.lease('b');
  await f.admin('resume',{batch:'01'});
  assert.equal((await f.admin('dashboard')).batches.filter(b=>b.status==='open').length,2);
});

test('undo follows the newest eligible answer back across releases',async()=>{
  const f=await fixture();
  await f.release();
  await f.admin('release',{batch:'01',confirm:'01',alongside:'00'});
  await f.ack('a');
  const a=await f.submit('a','next',{batch:'01',acrossBatches:true});
  assert.equal(a.batch,'00');
  await f.submit('a','image',a);
  const first=await f.submit('a','vote',{token:a.token,answer:'yes',requestId:randomUUID(),ready:[],acrossBatches:true});
  assert.equal(first.next.batch,'01');
  await f.submit('a','image',first.next);
  const info=await f.call('a','info',{acrossBatches:true});
  assert.equal(info.lastVoteBatch,'00');
  assert.equal(info.lastVote,first.vote);
  const correction=await f.undo('a',first.vote);
  await f.submit('a','image',correction);
  const updated=await f.submit('a','vote',{token:correction.token,answer:'no',requestId:randomUUID(),ready:[],acrossBatches:true});
  assert.equal(updated.next.token,first.next.token);
  const other=await f.submit('a','vote',{batch:'01',token:updated.next.token,answer:'yes',requestId:randomUUID()});
  await rejects(f.undo('a',updated.vote),409);
  assert.equal((await f.call('a','contributions')).personal.count,2);
  const undone = await f.submit('a','undo',{batch:'01',vote:other.vote,requestId:randomUUID()});
  assert.equal(undone.lastVote,updated.vote);
  assert.equal(undone.lastVoteBatch,'00');
  const earlier=await f.undo('a',updated.vote);
  assert.equal((await f.call('a','contributions')).personal.count,0);
  await f.submit('a','image',earlier);
  const forward=await f.submit('a','vote',{token:earlier.token,answer:'yes',requestId:randomUUID(),ready:[],acrossBatches:true});
  assert.equal(forward.next.batch,'01');
  assert.equal(forward.next.token,undone.token);
  assert((await f.admin('reconcile',{uid:f.uid('a')})).matches);
});

test('a warm vote skips earlier releases with no matching tier in one transaction and still yields to reopened work',async t=>{
  const f=await fixture([0,0],6);
  await f.release();
  await f.admin('release',{batch:'01',confirm:'01',alongside:'00'});
  const earlier=f.ref.collection('batches').doc('01');
  const item=earlier.collection('items').doc(hash('01-0'));
  const original=(await item.get()).data();
  const directory=earlier.collection('queue').doc('0');
  const update=async fields=>{
    const write=db.batch();
    write.update(item,fields);
    write.update(directory,{p0:fields.ready,changedAt:new Date()});
    await write.commit();
  };
  await update({tier:2,ready:'2/0000000000000/'+item.id});
  await f.ref.update({openBatches:['01','00']});
  const first=await f.lease('a');
  async function prepare({token}){
    const {previews}=await f.submit('a','prefetch',{token,limit:2});
    assert.equal(previews.length,2);
    const ready=await Promise.all(previews.map(async p=>receipt(await f.submit('a','preview',p))));
    return {token,requestId:randomUUID(),acrossBatches:true,ready,answer:'yes'};
  }
  const fields=await prepare(first);
  const run=db.runTransaction.bind(db);
  const transactions=t.mock.method(db,'runTransaction',(...args)=>run(...args));
  const get=db.getAll.bind(db);
  const earlierPages=[];
  t.mock.method(db,'getAll',(...docs)=>{
    earlierPages.push(...docs.filter(doc=>doc.path?.startsWith(earlier.path+'/queue/')));
    return get(...docs);
  });
  const result=await f.submit('a','vote',fields);
  assert.ok(result.next.preview);
  assert.equal(transactions.mock.callCount(),1);
  assert.equal(earlierPages.length,0);
  const second=await prepare(result.next);
  await update({tier:1,ready:original.ready});
  // An older slot exists but this reviewer already answered it. A new
  // reviewer must still see that same slot through the shared page cache.
  const person=earlier.collection('participants').doc(f.uid('a'));
  await person.set({answered:Buffer.from([1])});
  const own=await f.submit('a','vote',second);
  assert.ok(own.next.preview);
  await f.ack('b');
  const other=await f.submit('b','next',{acrossBatches:true});
  assert.equal(other.batch,'01');
  await person.update({answered:Buffer.from([0])});
  const resumed=await f.submit('a','vote',await prepare(own.next));
  assert.equal(resumed.next.batch,'01');
  assert.ok(!resumed.next.preview);
  assert.equal((await f.call('a','contributions')).personal.count,3);
});

test('a higher eligible tier in another batch outranks a warm first-tier preview and carries its own caption',async()=>{
  const f=await fixture([0,0],3);
  const extraTiers=['resident/1','attending/1','attending/2'];
  await overlap(f,extraTiers);
  const first=await f.lease('resident');
  assert.equal(first.reviewTier,1);
  const {previews}=await f.submit('resident','prefetch',first);
  const ready=await Promise.all(previews.map(async p=>receipt(await f.submit('resident','preview',p))));
  await f.admin('release',{batch:'01',confirm:'01',alongside:'00',extraTiers});
  for(const u of ['a','b']){
    await f.ack(u);
    const lease=await f.submit(u,'next',{batch:'01'});
    await f.submit(u,'image',{batch:'01',token:lease.token});
    await f.submit(u,'vote',{batch:'01',token:lease.token,answer:'unsure',requestId:randomUUID()});
  }
  f.store.caption=async(_,batch,id)=>{
    assert.equal(batch,'01');
    assert.equal(id,hash('01-0'));
    return 'Second batch example';
  };
  const result=await f.submit('resident','vote',{token:first.token,answer:'yes',requestId:randomUUID(),ready,acrossBatches:true});
  assert.equal(result.next.batch,'01');
  assert.equal(result.next.caption,'Second batch example');
  assert.equal(result.next.reviewTier,2);
  assert(!result.next.preview);
  await f.submit('resident','image',result.next);
  await f.submit('resident','vote',{batch:'01',token:result.next.token,answer:'yes',requestId:randomUUID()});
  const next=await f.submit('resident','next',{batch:'01',acrossBatches:true});
  assert.equal(next.batch,'00');
  assert(next.token);
  assert(!Object.hasOwn(next,'caption'));
  assert.equal(next.reviewTier,1);
  assert.equal((await f.call('resident','info')).status,'open');
  const latest = await f.call('resident','info',{acrossBatches:true});
  const retry = {batch:'01',vote:latest.lastVote,requestId:randomUUID()};
  const back = await f.submit('resident','undo',retry);
  assert.equal(back.reviewTier,2);
  assert.equal((await f.submit('resident','undo',retry)).reviewTier,2);
  assert.equal(back.lastVote,result.vote);
  assert.equal((await f.undo('resident',back.lastVote)).reviewTier,1);
});

test('member completion exposes only the resolved percentage of the whole project', async () => {
  const f = await fixture([0, 0], 2);
  const completion = async expected => {
    const data = await f.call('c','contributions',{allReleased:true,stage:1});
    assert.deepEqual(data, {
      personal: {count:0, yes:0, no:0, unsure:0, exclude:0},
      tutorialAvailable: false, completionPercent:expected,
    });
  };
  await completion(0);
  await f.release();
  await f.vote('a', 'yes');
  await completion(0);
  await f.vote('a', 'yes');
  await f.vote('b', 'yes');
  await completion(33.333);
  await f.admin('pause', {batch:'00'});
  await completion(33.333);
  await f.admin('resume', {batch:'00'});
  await f.vote('b','yes');
  await completion(66.666);
  await f.release('01');
  let decision;
  for (const user of ['a','b']) {
    const {token} = await f.submit(user,'next',{batch:'01'});
    await f.submit(user,'image',{batch:'01',token});
    decision = await f.submit(user,'vote',{batch:'01',token,answer:'yes',requestId:randomUUID()});
  }
  await completion(100);
  await f.submit('b','undo',{batch:'01',vote:decision.vote,requestId:randomUUID()});
  await completion(66.666);
  await f.application('c').update({status:'revoked'});
  await rejects(f.call('c','contributions'));
});

test('admin project meters count all releases and the full manifest separately without exposing photos', async () => {
  const f = await fixture([0,0], 2);
  const input = { allReleased:true };
  const summary = () => f.admin('progress', input);
  const empty = await summary();
  assert.deepEqual(empty.released, { count:0, size:0 });
  assert.deepEqual(empty.all, { count:2, size:3 });
  assert.deepEqual(empty.queues, [0, 0, 0, 0, 0]);
  await rejects(f.call('a', 'progress', input));
  await rejects(f.call('a', 'progress', { ...input, admin:true }));
  await rejects(f.admin('progress', { ...input, focus:'00' }), 400);
  await f.release();
  await f.vote('a', 'yes');
  await f.vote('a', 'yes');
  await f.vote('b', 'yes');
  const first = await summary();
  assert.deepEqual(first.released, { count:1, size:2 });
  assert.deepEqual(first.all, empty.all);
  assert.deepEqual(first.queues, [1, 1, 0, 0, 0]);
  assert.deepEqual(first.live.alerts, ['firstReview']);
  assert(first.canRelease);

  const inventory = f.store.inventory;
  f.store.inventory = async () => { throw Error('interrupted'); };
  const options = { batch:'01', confirm:'01', alongside:'00' };
  await assert.rejects(f.admin('release', options), /interrupted/);
  const preparing = await summary();
  assert.deepEqual(preparing.released, first.released);
  assert.deepEqual(preparing.all, empty.all);
  assert.deepEqual(preparing.queues, [1, 1, 0, 0, 0]);
  assert.equal((await f.call('c','contributions')).completionPercent, 33.333);
  assert.equal(preparing.canRelease, false);
  f.store.inventory = inventory;
  await f.admin('release', options);
  const both = await summary();
  assert.deepEqual(both.released, empty.all);
  assert.deepEqual(both.queues, [1, 2, 0, 0, 0]);
  assert.deepEqual(both.live, { size:3, reviewed:2, throughFirst:1, alerts:[] });
  assert.equal(both.canRelease, false);
  assert.equal((await f.admin('progress')).resolved, 0);
  assert.equal((await f.admin('progress', { focus:'00' })).resolved, 1);
  await f.admin('pause', { batch:'00' });
  const paused = await summary();
  assert.deepEqual(paused.released, both.released);
  assert.deepEqual(paused.queues, [1, 2, 0, 0, 0]);
  assert.deepEqual(paused.live, { size:1, reviewed:0, throughFirst:0, alerts:[] });
  assert.deepEqual(Object.keys(paused).sort(), ['all','canRelease','live','openAdmin','personal','queues','released']);
  assert.deepEqual(paused.personal, { count:0, yes:0, no:0, unsure:0, exclude:0 });
  assert.equal(await participantData(f, 'admin'), undefined);
});

test('completed releases count toward both meters, reopening on undo subtracts exactly one photo', async () => {
  const f = await fixture();
  const summary = () => f.admin('progress', { allReleased:true });
  await f.release();
  await f.vote('a','yes');
  const decision = await f.vote('b','yes');
  const done = await summary();
  assert.deepEqual(done.released, { count:1, size:1 });
  assert.deepEqual(done.all, { count:2, size:2 });
  assert.deepEqual(done.queues, [1, 0, 0, 0, 0]);
  assert.deepEqual(done.live.alerts, ['ready']);
  await f.release('01');
  const more = await summary();
  assert.deepEqual(more.released, done.all);
  assert.deepEqual(more.queues, [1, 1, 0, 0, 0]);
  assert.deepEqual(more.live, { size:1, reviewed:0, throughFirst:0, alerts:[] });
  await f.undo('b', decision.vote);
  const undone = await summary();
  assert.deepEqual(undone.queues, [0, 2, 0, 0, 0]);
  assert.deepEqual(undone.released, more.released);
  assert.deepEqual(undone.live, { size:2, reviewed:1, throughFirst:0, alerts:[] });
});

test('the project breakdown counts each photo once through all tiers, admin review and completion', async () => {
  const f = await fixture([100, 100]);
  await f.release();
  await f.admin('release', { batch:'01', confirm:'01', alongside:'00' });
  const check = async index => {
    const { queues, released } = await f.admin('progress', { allReleased:true });
    const expected = [0, 1, 0, 0, 0]; // The second batch remains untouched.
    expected[index]++;
    assert.deepEqual(queues, expected);
    assert.equal(queues.reduce((a, b) => a + b), released.size);
  };
  await f.vote('a', 'yes');
  await check(1);
  await f.vote('b', 'yes');
  await check(2);
  await f.vote('resident', 'no');
  await check(3);
  await f.vote('attending', 'unsure');
  await check(4);
  await f.admin('pause', { batch:'00' });
  await check(4);
  await f.admin('resume', { batch:'00' });
  await f.vote('admin', 'no');
  await check(0);
});

test('Tier 1 groups active vote counts across releases without exposing decisions or counting an undo',async()=>{
  const f=await fixture();
  const options={allReleased:true,stage:1};
  const check=async (byVotes,anyVotes)=>assert.deepEqual(await f.admin('progress',options),
    {stage:1,counts:{byVotes,anyVotes}});
  await rejects(f.call('a','progress',options));
  await f.release();
  await check([1,0,0,0],0);
  await f.vote('a','yes');
  await check([0,1,0,0],1);
  await f.vote('b','no');
  await check([0,0,1,0],1);
  const lead=await f.vote('c','yes');
  await check([0,0,0,1],1);
  await f.admin('release',{batch:'01',confirm:'01',alongside:'00'});
  await check([1,0,0,1],1);
  await f.undo('c',lead.vote);
  await check([1,0,1,0],1);
  await f.vote('c','unsure');
  await check([1,0,0,0],0);
});

test('stage details count prior-tier decisions once, including ties, conflicts, escalation and undo', async () => {
  const f = await fixture([100, 100]);
  const input = { allReleased:true, stage:2 };
  const check = async (stage, yes = 0, no = 0, unsure = 0, excluded = 0) => {
    const actual = await f.admin('progress', { allReleased:true, stage });
    assert.deepEqual(actual, { stage, counts:{ yes, no, unsure, excluded } });
  };
  await rejects(f.call('a','progress', { ...input, admin:true }));
  await rejects(f.call('a','progress', input));
  for (const stage of [-1, 5, '2', null]) await rejects(f.admin('progress', { ...input, stage }), 400);
  await rejects(f.admin('progress', { ...input, focus:'00' }), 400);
  await rejects(f.admin('progress', { stage:2 }), 400);
  await check(2);
  await f.release();
  await f.vote('a','no');
  await f.vote('b','no');
  await check(2,0,1);
  await f.admin('pause', { batch:'00' });
  await check(2,0,1);
  await f.admin('resume', { batch:'00' });
  await f.vote('resident','yes');
  await check(2);
  await check(3,0,0,1);
  await f.vote('attending','unsure');
  await check(4,0,0,1);
  const vote = await f.vote('admin','exclude');
  await check(4);
  await check(0,0,0,0,1);
  await check(0,0,0,0,1);
  await f.undo('admin', vote.vote);
  await check(0);
  await check(4,0,0,1);
  await f.vote('admin','yes');
  await check(0,1);

  const tie = await fixture();
  await tie.release();
  for (const [user, answer] of [['a','yes'],['b','no'],['c','yes'],['d','no']]) await tie.vote(user, answer);
  const result = await tie.admin('progress', input);
  assert.deepEqual(result.counts, { yes:0, no:0, unsure:1, excluded:0 });
});

test('stage breakdown follows the immediately preceding tier across parallel releases', async () => {
  const f = await fixture([100,100]);
  await f.release();
  await f.vote('a','yes');
  await f.vote('b','yes');
  await f.admin('release', { batch:'01', confirm:'01', alongside:'00' });
  for (const user of ['c','d']) {
    await f.ack(user);
    const {token} = await f.submit(user,'next',{batch:'01'});
    await f.submit(user,'image',{batch:'01',token});
    await f.submit(user,'vote',{batch:'01',token,answer:'no',requestId:randomUUID()});
  }
  const results = async stage => (await f.admin('progress', { allReleased:true, stage })).counts;
  assert.deepEqual(await results(2), { yes:1, no:1, unsure:0, excluded:0 });
  await f.vote('resident','yes');
  assert.deepEqual(await results(3), { yes:1, no:0, unsure:0, excluded:0 });
  assert.deepEqual(await results(2), { yes:0, no:1, unsure:0, excluded:0 });
  await f.vote('attending','no');
  assert.deepEqual(await results(3), { yes:0, no:0, unsure:0, excluded:0 });
  assert.deepEqual(await results(4), { yes:0, no:0, unsure:1, excluded:0 });
});

test('all-time reviews count submissions across batches separately from photos and personal totals', async () => {
  const f = await fixture();
  const overview = () => f.admin('dashboard', { allReleased: true });
  assert.equal((await overview()).allTimeReviews, 0);
  await f.release();
  await f.vote('a', 'yes');
  await f.vote('b', 'yes');
  await f.release('01');
  await f.ack('c');
  const { token } = await f.submit('c', 'next', { batch: '01' });
  await f.submit('c', 'image', { batch: '01', token });
  await f.submit('c', 'vote', { batch: '01', token, answer: 'unsure', requestId: randomUUID() });
  const summary = await f.admin('pause', { batch: '01', allReleased: true });
  assert.equal(summary.allTimeReviews, 3);
  assert.equal(summary.personal.count, 0);
  assert.equal(summary.queues[0], 1);
  assert.equal((await overview()).allTimeReviews, 3);
  assert.ok(!Object.hasOwn(await f.call('c', 'contributions'), 'allTimeReviews'));
});

test('Review activity and photo pages cover all released batches while controls stay batch-specific', async () => {
  const f = await fixture([0, 0], 20);
  const scope = { allReleased: true };
  const browse = { ...scope, filter: 'tier1' };
  const overview = () => f.admin('dashboard', scope);
  for (const [action, input] of [['dashboard', scope], ['browse', browse]]) {
    await rejects(f.call('a', action, { ...input, admin: true }));
  }
  await rejects(f.admin('dashboard', { ...scope, focus:'00' }), 400);
  await rejects(f.admin('browse', { ...browse, batch:'01' }), 400);
  await rejects(f.admin('browse', { ...browse, filter:'bogus' }), 400);
  assert.deepEqual((await overview()).released, { count: 0, size: 0 });
  assert.deepEqual(await f.admin('browse', browse), { photos: [], more: false });
  await f.release();
  const inventory = f.store.inventory;
  f.store.inventory = async () => { throw Error('interrupted'); };
  const options = { batch:'01', confirm:'01', alongside:'00', ...scope };
  await assert.rejects(f.admin('release', options), /interrupted/);
  assert.equal((await overview()).staging, '01');
  assert.equal((await overview()).released.size, 20);
  assert.equal((await f.admin('browse', browse)).more, false);
  await rejects(f.admin('browse', { ...browse, after: { batch:'01', slot:0 } }));
  f.store.inventory = inventory;
  const result = await f.admin('release', options);
  assert.deepEqual(result.released, { count: 2, size: 21 });
  assert.deepEqual(result.queues, [0, 21, 0, 0, 0]);
  assert.equal(result.live.size, 21);
  const paused = await f.admin('pause', { ...scope, batch:'00' });
  assert.equal(paused.live.size, 1);
  assert.deepEqual(paused.queues, result.queues);
  assert.deepEqual(paused.batches.map(b => b.status), ['paused','open']);
  const page = await f.admin('browse', browse);
  assert.equal(page.photos.length, 20);
  assert(page.more);
  const next = await f.admin('browse', { ...browse, after: { batch:'00', slot:page.photos.at(-1).slot } });
  assert.deepEqual(next.photos.map(p => [p.batch, p.slot]), [['01', 0]]);
  assert(!next.more);
  assert.doesNotMatch(JSON.stringify([page,next]), /generation|key|uid|votes|\.jpg/);
  await rejects(f.admin('browse', { ...browse, after: { batch:'01', slot:1 } }),400);
  await rejects(f.admin('browse', { ...browse, after: 12 }),400);
  const other = { batch:'01', filter:'tier1', slot:0, sequence:0 };
  await f.admin('adminComment', { ...other, comment:'Second batch', requestId:randomUUID() });
  const comments = await f.admin('browse', { ...scope, filter:'comments' });
  assert.equal(comments.photos.length, 1);
  assert.equal(comments.photos[0].batch, '01');
  assert.equal((await f.admin('comments',{ ...other, batch:'00' })).rows.length, 0);
  assert.equal((await f.admin('comments',other)).rows[0].text, 'Second batch');
  assert.equal((await f.ref.collection('votes').get()).size,0);
  const resumed = await f.admin('resume', { ...scope, batch:'00' });
  assert.equal(resumed.live.size, 21);
  await db.collection('projectAdmins').doc(f.uid('admin')).delete();
  await rejects(f.admin('browse', { ...browse, after: { batch:'00', slot:0 } }));
  await rejects(overview());
});

test('private comparisons leave all prizes and tie ranks untouched for both member and admin views', async () => {
  const f = await fixture();
  const board = f.ref.collection('leaderboards').doc(f.schedule[0].id);
  const participant = name => board.collection('participants').doc(f.uid(name));
  await f.application('admin').set({ status:'accepted', decidedAt:new Date(), qualification:{type:'attending'} });
  for (const [name, score] of [['admin',90],['a',100],['b',80],['c',80],['d',70]])
    await participant(name).set({ score, excluded:name === 'admin' });
  const admin = (await f.admin('leaderboard')).leaderboard;
  assert.deepEqual(admin.leaders.map(p => p.rank),[1,2,2,4]);
  assert.equal(admin.comparison.offset,1);
  assert.equal(admin.comparison.member, f.uid('admin'));
  assert.equal(admin.comparison.pending, 0);
  assert.equal(admin.comparison.you, true);
  assert(!('rank' in admin.comparison));
  const viewer = (await f.call('admin','leaderboard',{admin:false})).leaderboard;
  assert.equal(viewer.comparison.score, viewer.personal.score);
  assert.equal(viewer.comparison.offset,1);
  assert(!('member' in viewer.comparison));
  assert(!('pending' in viewer.comparison));
  const other = (await f.call('a','leaderboard')).leaderboard;
  assert.equal(other.comparison, undefined);
  assert.deepEqual(other.leaders.map(p => p.score), [100,80,80,70]);
  assert.deepEqual(other.leaders.map(p => p.you), [true,false,false,false]);
  await f.application('admin').update({revokedAt:new Date()});
  assert.equal((await f.admin('leaderboard')).leaderboard.comparison,undefined);
  await rejects(f.call('admin','leaderboard',{admin:false}));
});

test('sparse filters find photos beyond a page of complete batches without counting staging', async () => {
  const f = await fixture();
  const seed = db.batch();
  for (let i = 0; i <= 17; i++) {
    const id = i.toString(16).padStart(2,'0');
    f.store.counts[id] = 1;
    const batch = f.ref.collection('batches').doc(id);
    seed.set(batch, i === 17 ? {status:'staging',size:1} : {status:'complete',size:1,openedAt:new Date()});
    if (i >= 16) seed.set(batch.collection('items').doc('example'), {
      slot:0, tier:0, state:{final:'no'}, hasComments:true, sequence:3,
    });
  }
  await seed.commit();
  const stats = await f.admin('dashboard', { allReleased:true });
  assert.deepEqual(stats.queues, [17,0,0,0,0]);
  assert.equal(stats.all.size,18);
  const photos = await f.admin('browse', {allReleased:true,filter:'comments'});
  assert.equal(photos.more,false);
  assert.deepEqual(photos.photos.map(p=>p.batch),['10']);
});

function moderation(f, target = 'a') {
  const role = db.collection('projectAdmins').doc(f.uid('admin'));
  const service = projectMembers(db, f.projects, f.schedule, f.clock);
  const call = (action, data = {}, user = {}) => service(
    { uid:f.uid('admin'), email:'admin@example.test', email_verified:true, ...user },
    {project:f.project, member:f.uid(target), action, ...data});
  const preview = () => call('memberPreview');
  const confirm = async () => ({requestId:randomUUID(),reason:'Synthetic test', preview:(await preview()).preview});
  const advance = ({requestId,step}) => call('advanceInvalidation',{requestId,step});
  return { role, call, preview, confirm, advance, grant:()=>role.update({canModerateMembers:true}),
    invalidate:async()=>advance(await call('startInvalidation',await confirm())) };
}

test('moderation separates access from votes, protects admins and rejects stale or forged confirmations',async()=>{
  const f=await fixture([0,0],2);
  await f.release();
  const m=moderation(f);
  await m.role.update({canBrowseSiteMembers:true});
  await rejects(m.preview());
  await m.grant();
  await rejects(m.call('memberPreview',{}, {email_verified:false}));
  await rejects(m.call('memberPreview',{member:f.uid('admin')}));
  await rejects(m.call('memberPreview',{member:'../a'}),400);
  await rejects(m.call('memberPreview',{project:'different'}));
  await rejects(m.call('memberPreview',{member:f.uid('stranger')}));
  await rejects(m.call('memberPreview',{task:'unknown'}),400);
  await db.doc('projectAdmins/'+f.uid('b')).set({});
  await rejects(moderation(f,'b').preview());
  const stale=await m.confirm();
  const first=await f.vote('a','yes');
  const lease=await f.lease('a');
  await rejects(m.call('startInvalidation',stale),409);
  const payload=await m.confirm();
  await rejects(m.call('removeMember',{...payload,reason:'  '}),400);
  await rejects(m.call('removeMember',{...payload,member:f.uid('c')}),409);
  const root=f.ref.parent.parent;
  const refs=['reviewers','invitations'].map(group=>root.collection(group).doc(f.uid('a')));
  for (const group of ['projectReviews','projectInvitations']) refs.push(f.profile('a').collection(group).doc(f.project));
  for(const doc of refs)await doc.set({});
  assert.ok((await m.call('removeMember',payload,{activityDevice:'android'})).removed);
  assert.ok((await m.call('removeMember',payload)).removed);
  for(const doc of refs)assert.ok(!(await doc.get()).exists);
  assert.equal((await f.application('a').get()).get('status'),'revoked');
  assert.ok((await f.profile('a').get()).exists);
  await rejects(f.submit('a','image',lease));
  await rejects(f.vote('a','no',lease));
  assert.equal((await m.preview()).total,1);
  const vote=f.ref.collection('votes').doc(first.vote);
  assert.equal((await vote.get()).get('active'),true);
  const result=await m.invalidate();
  assert.equal(result.invalidated,1);
  assert.equal((await vote.get()).get('active'),false);
  assert.equal((await m.preview()).total,0);
  assert.equal((await root.collection('memberActions').get()).size,2);
  const log=await db.collection('activityLog').where('uid','==',f.uid('admin')).get();
  assert.deepEqual(log.docs.map(doc=>[doc.get('action'),doc.get('device')]).sort(),
    [['membershipRevoked','android'],['votesInvalidated','other']]);
  assert.ok((await f.admin('reconcile',{uid:f.uid('a')})).matches);
});

test('moderation reopens decisions, reverses exclusions and points, and verifies the replay after a new decision',async()=>{
  const f=await fixture();
  const m=moderation(f);
  await m.grant();
  await f.release();
  const a=await f.submit('a','vote',{token:(await f.lease('a')).token,answer:'no',comment:'Old',requestId:randomUUID()});
  const b=await f.vote('b','no');
  const board=async()=> (await f.call('b','leaderboard')).leaderboard;
  assert.equal((await board()).leaders.length,2);
  const batch=f.ref.collection('batches').doc('00');
  const item=(await batch.collection('items').get()).docs[0].ref;
  const exclusion=f.ref.collection('exclusions').doc(item.id);
  assert.equal((await batch.get()).get('status'),'complete');
  const result=await m.invalidate();
  assert.equal(result.invalidated,1);
  assert.equal(result.reopened,1);
  assert.equal((await batch.get()).get('status'),'open');
  assert.deepEqual((await f.ref.get()).get('openBatches'),['00']);
  assert.equal((await exclusion.get()).get('active'),false);
  assert.equal((await item.get()).get('comments').length,0);
  assert.ok((await item.collection('comments').doc(a.vote).get()).get('withdrawn'));
  assert.equal((await board()).personal.pending,1);
  assert.equal((await board()).leaders.length,0);
  assert.equal((await f.lease('a')).token,undefined);
  await rejects(f.undo('b',b.vote),409);
  const reversed=(await f.admin('report',{outcome:'reversed'})).rows[0];
  assert.equal(reversed.invalidatedBy,f.uid('admin'));
  assert.equal(reversed.answer,undefined);
  await rejects(f.admin('history',{vote:a.vote}),409);
  const c=await f.vote('c','no');
  for (const vote of [a.vote,b.vote,c.vote]) {
    const details=await f.admin('history',{vote});
    assert.ok(details.verified);
    assert.equal(details.actions.find(a=>a.kind==='invalidate').reason,undefined);
  }
  assert.equal((await board()).leaders.length,2);
  assert.ok((await exclusion.get()).get('active'));
  assert.equal((await m.preview()).total,0);
  await rejects(m.call('startInvalidation',await m.confirm()),409);
  const action=item.collection('actions').doc(reversed.reversedBy);
  await action.update({retained:[]});
  assert.equal((await f.admin('history',{vote:b.vote})).verified,false);
});

test('moderation distinguishes late credit, same-tier dissent and detached later work',async()=>{
  const f=await fixture();
  await f.release();
  const m=moderation(f);
  await m.grant();
  const a=await f.vote('a','yes');
  const b=await f.vote('b','no');
  const c=await f.vote('c','no');
  const [lease,other]=await Promise.all([f.lease('d'),f.lease('e')]);
  const d=await f.vote('d','no',lease);
  await f.vote('e','no',other);
  const late=(await f.admin('report',{uid:f.uid('e')})).rows[0];
  const board=async()=> (await f.call('b','leaderboard')).leaderboard;
  assert.equal((await board()).leaders.length,4);
  const result=await moderation(f,'e').invalidate();
  assert.equal(result.reopened,0);
  assert.equal((await board()).leaders.length,3);
  assert.ok((await f.admin('history',{vote:late.id})).verified);
  const correction=await m.invalidate();
  assert.equal(correction.detached,1);
  assert.equal(correction.reopened,0);
  assert.equal((await board()).leaders.length,3);
  for (const vote of [a.vote,b.vote,c.vote,d.vote])
    assert.ok((await f.admin('history',{vote})).verified);
  for(const name of ['a','b','c','d','e']){
    const totals=await f.admin('reconcile',{uid:f.uid(name)});
    assert.ok(totals.matches);
    assert.equal(totals.counts.creditOnly,name==='d'?1:0);
  }
  await moderation(f,'d').invalidate();
  assert.ok((await f.admin('history',{vote:d.vote})).verified);
  assert.equal((await board()).leaders.length,2);
});

test('moderation resumes in bounded steps and preserves later votes, previous undos and a paused batch',async()=>{
  const f=await fixture([0,0],13);
  await f.release();
  const m=moderation(f);
  await m.grant();
  const undone=await f.vote('a','no');
  const replacement=await f.undo('a',undone.vote);
  await f.submit('a','image',replacement);
  await f.vote('a','yes',replacement);
  for (let i=0;i<10;i++) await f.vote('a','yes');
  const request=await m.confirm();
  const job=await m.call('startInvalidation',request);
  assert.equal(job.total,11);
  assert.deepEqual(await m.call('startInvalidation',request),job);
  await rejects(m.call('removeMember',{...request,requestId:randomUUID()}),409);
  const later=await f.vote('a','unsure');
  await f.admin('pause',{batch:'00'});
  const page=await m.advance(job);
  assert.equal(page.invalidated,10);
  assert.equal(page.finished,false);
  assert.deepEqual(await m.advance(job),page);
  const active=(await m.preview()).job;
  assert.deepEqual(active,page);
  await m.role.update({canModerateMembers:false});
  await rejects(m.advance(active));
  await m.grant();
  const result=await m.advance(active);
  assert.equal(result.invalidated,11);
  assert.equal(result.finished,true);
  assert.deepEqual(await m.advance(active),result);
  assert.equal((await f.admin('dashboard', { allReleased: true })).allTimeReviews, 13);
  assert.equal((await f.ref.collection('batches').doc('00').get()).get('status'),'paused');
  assert.equal((await f.ref.collection('votes').doc(undone.vote).get()).get('invalidatedBy'),undefined);
  assert.equal((await f.ref.collection('votes').doc(later.vote).get()).get('active'),true);
  assert.equal((await m.preview()).total,1);
  assert.ok((await f.admin('reconcile',{uid:f.uid('a')})).matches);
});

test('moderation corrects all releases, recalculates higher-tier outcomes and audits multiple corrections',async()=>{
  const f=await fixture();
  const m=moderation(f);
  await m.grant();
  await f.release();
  const first=await f.vote('a','unsure');
  const second=await f.vote('b','unsure');
  const higher=await f.vote('resident','yes');
  await f.release('01');
  for (const name of ['a','b']) {
    const lease=await f.submit(name,'next',{batch:'01'});
    await f.submit(name,'image',{...lease,batch:'01'});
    await f.submit(name,'vote',{batch:'01',token:lease.token,answer:'yes',requestId:randomUUID()});
  }
  const board=async()=> (await f.call('b','leaderboard')).leaderboard;
  assert.deepEqual((await board()).leaders.map(v=>v.score),[2,2,1]);
  const result=await m.invalidate();
  assert.equal(result.invalidated,2);
  assert.equal(result.detached,1);
  assert.equal(result.reopened,2);
  assert.deepEqual((await f.admin('progress',{allReleased:true})).queues,[0,2,0,0,0]);
  assert.deepEqual((await f.ref.get()).get('openBatches').sort(),['00','01']);
  assert.equal((await board()).personal.pending,2);
  const lower=await moderation(f,'b').invalidate();
  assert.equal(lower.invalidated,2);
  assert.equal(lower.reopened,0);
  const c=await f.vote('c','no');
  const d=await f.vote('d','no');
  for (const vote of [first.vote,second.vote,higher.vote,c.vote,d.vote])
    assert.ok((await f.admin('history',{vote})).verified);
  assert.equal((await board()).personal.pending,0);
  assert.deepEqual((await board()).leaders.map(v=>v.score),[1,1,1]);
  assert.equal((await f.admin('reconcile',{uid:f.uid('resident')})).counts.creditOnly,1);
});

test('moderation can resolve open work by removing a dissent while an earlier lease is live',async()=>{
  const f=await fixture();
  const m=moderation(f);
  await m.grant();
  await f.release();
  await f.vote('a','yes');
  await f.vote('b','no');
  await f.vote('c','no');
  const lease=await f.lease('d');
  const result=await m.invalidate();
  assert.equal(result.reopened,0);
  assert.equal((await f.ref.collection('batches').doc('00').get()).get('status'),'complete');
  assert.deepEqual((await f.ref.get()).get('openBatches'),[]);
  await rejects(f.vote('d','no',lease),409);
  assert.deepEqual((await f.call('b','leaderboard')).leaderboard.leaders.map(v=>v.score),[1,1]);
  assert.ok((await f.admin('reconcile',{uid:f.uid('a')})).matches);
});

test('process map reflects direct voting paths, independent checks, late credit, correction and waiting photos',async()=>{
 const f=await fixture([100,100]);
 const get=()=>f.admin('processMap');
 const empty=await get();
 assert.deepEqual(empty.routes,[]);
 assert.equal(empty.total,0);
 await rejects(f.call('a','processMap',{admin:true}));
 await rejects(f.call('admin','processMap',{admin:false}));
 await rejects(f.admin('processMap',{batch:'00'}),400);
 await f.release();
 const first=await get();
 assert.equal(first.total,1);
 assert.deepEqual(first.routes,[{count:1,final:null,stages:[{tier:1,via:'initial',answers:[]}]}]);
 await f.vote('a','unsure');
 const late=await f.lease('c');
 await f.vote('b','unsure');
 await f.vote('c','no',late);
 const check=await f.vote('resident','yes');
 const route=(await get()).routes[0];
 assert.deepEqual(route,{count:1,final:null,stages:[
  {tier:1,via:'initial',answers:['unsure','unsure']},
  {tier:2,via:'escalation',answers:['yes']},
  {tier:3,via:'sample',answers:[]},
 ]});
 assert.ok(!JSON.stringify(route).includes(f.uid('a')));
 await f.undo('resident',check.vote);
 assert.deepEqual((await get()).routes[0].stages.at(-1),{tier:2,via:'escalation',answers:[]});
 await db.doc('projectAdmins/'+f.uid('admin')).delete();
 await rejects(get());
});

test('process map groups complete and paused releases, excludes staging and reopens a decision after undo',async()=>{
 const f=await fixture();
 await f.release();
 await f.vote('a','yes');
 const last=await f.vote('b','yes');
 assert.equal((await f.admin('processMap')).routes[0].final,'yes');
 await f.release('01');
 await f.admin('pause',{batch:'01'});
 await f.ref.collection('batches').doc('staging').set({status:'staging',size:500});
 const result=await f.admin('processMap');
 assert.equal(result.total,2);
 assert.equal(result.batches,2);
 assert.equal(result.routes.filter(row=>row.final==='yes').length,1);
 assert.equal(result.routes.find(row=>!row.final).stages[0].answers.length,0);
 await f.undo('b',last.vote);
 const reopened=await f.admin('processMap');
 assert.ok(reopened.routes.every(row=>row.final===null));
 assert.equal(reopened.routes.find(row=>row.stages[0].answers.length===1).count,1);
});

for (const change of ['reviewed', 'finalized', 'escalated', 'in use']) {
  test('the second download replaces a first photo that was ' + change + ' during review', async (t) => {
    const f = await fixture([0, 0], 5);
    await f.release();
    const current = await f.lease('a');
    const { previews } = await f.submit('a', 'prefetch', { ...current, limit: 2 });
    assert.equal(previews.length, 2);
    const ready = await Promise.all(previews.map(async ticket => receipt(await f.submit('a', 'preview', ticket))));
    const [first, second] = (await participantData(f, 'a')).reviewBuffer;
    const directory = f.ref.collection('batches').doc('00').collection('queue').doc('0');
    const others = (await directory.get()).data();
    delete others['p' + first.slot];
    await directory.update(Object.fromEntries(Object.keys(others).map(key => [key, null])));
    if (change === 'in use') await f.lease('b');
    else if (change === 'escalated') {
      await f.vote('b', 'unsure');
      await f.vote('c', 'unsure');
    } else {
      await f.vote('b', 'yes');
      if (change === 'finalized') await f.vote('c', 'yes');
    }
    await directory.update(others);
    const calls = t.mock.method(db, 'runTransaction');
    const { vote, next } = await f.submit('a', 'vote', {
      token: current.token, requestId: randomUUID(), answer: 'yes', ready,
    });
    assert.equal(calls.mock.callCount(), 1);
    calls.mock.restore();
    assert.ok(vote);
    assert.equal(next.preview.id, second.id);
    const person = await participantData(f, 'a');
    assert.equal(person.review.current.photo, second.photo);
    assert.equal(person.firstTier[first.slot], 0);
    const refill = await f.submit('a', 'prefetch', { ...next, limit: 2 });
    assert.equal(refill.previews.length, 2);
    if (change !== 'in use') assert.ok(!refill.previews.some(p => p.id === first.id));
    assert.equal((await f.call('a', 'info')).totals.creditOnly || 0, 0);
  });
}

test('finalized penalties, private earned/lost amounts and admin accuracy survive correction and replay', async () => {
  const f = await fixture();
  Object.assign(f.schedule[0], { pointsPerPhoto: 10, sameTierPenalty: 50 });
  await f.release();
  const board = async (user = 'a') => (await f.call(user, 'leaderboard')).leaderboard;
  await f.vote('a', 'yes');
  await f.vote('b', 'no');
  await f.vote('c', 'no');
  assert.deepEqual((await board()).breakdown, { earned: 0, lost: 0 });
  const last = await f.vote('d', 'no');
  assert.equal((await board()).personal.score, -50);
  assert.deepEqual((await board()).breakdown, { earned: 0, lost: 50 });
  assert.deepEqual((await board('b')).breakdown, { earned: 10, lost: 0 });
  assert.deepEqual((await board('admin')).leaders[0].accuracy, { matches: 1, total: 1 });
  await f.undo('d', last.vote);
  assert.deepEqual((await board()).breakdown, { earned: 0, lost: 0 });
  assert.equal((await board()).personal.pending, 10);
  assert.deepEqual((await board('admin')).leaders, []);
});

test('net scores determine guest and member ranks, only admins get final Yes/No accuracy', async () => {
  const f = await fixture();
  const p = f.schedule[0];
  Object.assign(p, { pointsPerPhoto: 10, sameTierPenalty: 50 });
  await f.ref.parent.parent.update({ privacy: 'unlisted' });
  const batch = db.batch();
  const add = (id, name, extra = {}) => batch.create(f.ref.collection('votes').doc(id), {
    uid: f.uid(name), batch: '00', photo: id, at: new Date(), active: true, counted: true,
    answer: 'yes', final: 'yes', decisionActions: [id], ...extra,
  });
  add('minority','a',{ answer:'no', sameTier:true, overturns:[{ kind:'same-tier' }] });
  add('sample','a',{ answer:'no', higherTier:true });
  add('abstain','a',{ answer:'unsure' });
  add('late','a',{ photo:'sample', final:null, counted:false, decisionActions:[] });
  add('pending','a',{ final:null });
  add('only-pending','d',{ final:null });
  add('withdrawn','a',{ active:false, sameTier:true });
  for (let i = 0; i < 4; i++) add('a'+i,'a');
  for (let i = 0; i < 3; i++) add('b'+i,'b');
  add('c1','c',{ answer:'unsure' });
  add('c2','c',{ final:'exclude' });
  await batch.commit();
  const member = (await f.call('a','leaderboard')).leaderboard;
  assert.deepEqual(member.breakdown,{ earned:70, lost:50 });
  assert.deepEqual(member.personal,{ score:20, pending:10, excluded:false });
  assert.deepEqual(member.leaders.map(row => [row.rank,row.score]), [[1,30],[2,20],[2,20]]);
  assert.doesNotMatch(JSON.stringify(member.leaders), /accuracy|judged|matches|earned|lost|member|pending/);
  const admin = (await f.admin('leaderboard')).leaderboard;
  assert.equal(admin.leaders.find(row=>row.member===f.uid('a')).pending,member.personal.pending);
  assert.equal(admin.leaders.find(row=>row.member===f.uid('b')).pending,0);
  assert(!admin.leaders.some(row=>row.member===f.uid('d')));
  const eligibility=await f.admin('competitionMembers',{period:p.id});
  assert.equal(eligibility.members.find(row=>row.id===f.uid('d')).pending,10);
  assert.equal(eligibility.members.find(row=>row.id===f.uid('b')).pending,0);
  await rejects(f.call('a','competitionMembers',{period:p.id,admin:true}));
  const stats = name => admin.leaders.find(row => row.member === f.uid(name)).accuracy;
  assert.deepEqual(stats('a'), { matches:4, total:6 });
  assert.deepEqual(stats('c'), { matches:0, total:0 });
  assert.deepEqual(admin.breakdown, { earned:0, lost:0 });
  const fields = { project:f.project, task:'relevance' };
  const guest = await leaderboardPreview(db, { ...fields, schedule:f.schedule })(fields);
  assert.deepEqual(guest.leaderboard.leaders.map(row => row.score),[30,20,20]);
  assert.doesNotMatch(JSON.stringify(guest), /accuracy|earned|lost|uid|member|matches|pending/);
  await rejects(f.call('b','leaderboard',{admin:true}));
});

test('legacy standings switch together and net ordering can promote a reviewer from beyond the first page', async () => {
  const f = await fixture();
  const p = f.schedule[0];
  Object.assign(p,{pointsPerPhoto:10, sameTierPenalty:50});
  const ref = f.ref.collection('leaderboards').doc(p.id);
  const index = f.ref.collection('leaderboardIndex').doc('finalized-v1');
  const batch = db.batch();
  batch.set(index,{created:{time:new Date(),id:'old'}});
  for(let i=0;i<42;i++) {
    const name = 'participant'+i;
    batch.set(f.profile(name),{firstName:'Name'+i,lastName:'Example'});
    batch.set(f.application(name),{status:'accepted',decidedAt:new Date()});
    batch.set(ref.collection('participants').doc(f.uid(name)),{score:100-i, penalties:i===41?0:10});
  }
  const saved = {...p};
  delete saved.sameTierPenalty;
  batch.set(f.ref.collection('leaderboardSettings').doc('calendar'),{ revision:1, periods:[saved] });
  await batch.commit();
  const before = (await f.admin('leaderboard')).leaderboard;
  assert.equal(before.leaders[0].score,1000);
  assert.equal(before.leaders[0].accuracy,undefined);
  assert.equal(before.breakdown,undefined);
  await index.update({ metricsReady:true });
  const after = (await f.admin('leaderboard')).leaderboard;
  assert.equal(after.leaders[0].member,f.uid('participant41'));
  assert.equal(after.leaders[0].score,590);
  assert.equal(after.leaders[1].score,500);
  assert.equal(after.leaders[1].rank,2);
  await rejects(f.admin('leaderboard',{after:before.next}),409);
  const rest = (await f.admin('leaderboard',{after:after.next})).leaderboard;
  assert.equal(rest.leaders.length,17);
  assert.equal(rest.leaders.at(-1).score,100);
});

test('a project admin can change and disable the deduction retroactively, without rebuilding votes', async () => {
  const f=await fixture();
  const now=new Date().toISOString().slice(0,10);
  const p=f.schedule[0];
  p.pointsPerPhoto=10;
  const votes=f.ref.collection('votes');
  const add=async (id,uid,penalty=false)=>votes.doc(id).set({
    batch:'00',photo:id,at:new Date(),active:true,answer:penalty?'no':'yes',final:'yes',
    decisionActions:[id],uid:f.uid(uid),sameTier:penalty,
  });
  for(let i=0;i<12;i++) await add('v'+i,'a');
  await add('loss','a',true);
  for(let i=0;i<4;i++)await add('r'+i,'b');
  const board=async()=> (await f.call('a','leaderboard')).leaderboard;
  const edit=async penalty=>{
    const {revision,periods:[settings]}=await f.admin('contestCalendar');
    assert.ok(settings.startDate<now);
    const {id,appearanceRevision,startDate,endDate,winners,prize,trophyRanks}=settings;
    return f.admin('saveCompetition',{revision,period:id,appearanceRevision,startDate,endDate,winners,prize,trophyRanks,
      ...(penalty===undefined?{}:{sameTierPenalty:penalty})});
  };
  assert.equal((await board()).personal.score,120);
  await edit(100);
  const result=await board();
  assert.equal(result.sameTierPenalty,100);
  assert.deepEqual(result.breakdown,{earned:120,lost:100});
  assert.equal(result.personal.score,20);
  assert.deepEqual(result.leaders.map(row=>row.score),[40,20]);
  await edit();
  assert.equal((await board()).sameTierPenalty,100);
  await edit(50);
  assert.equal((await board()).personal.score,70);
  await edit(0);
  assert.equal((await board()).personal.score,120);
  const changes=await f.ref.collection('leaderboards').doc(p.id).collection('changes').get();
  assert.equal(changes.size,4);
  assert.ok(changes.docs.some(doc=>doc.get('after.sameTierPenalty')===100));
  assert.equal((await votes.get()).size,17);
});

function tierControl(f, name='a') {
  const api = projectMembers(db, f.projects, f.schedule, f.clock);
  const read = (input={},actor='admin') => api(
    {uid:f.uid(actor), email:'fixture@example.test', email_verified:true, activityDevice:'computer'},
    {project:f.project, member:f.uid(name), ...input});
  const status = async () => (await read()).tierAccess;
  const set = async (tiers, visible=false) => read({action:'setTierAccess', tiers, visible, revision:(await status()).revision});
  return {read, status, set};
}

test('accepted reviewer tiers are admin-only, versioned, scoped to one approval and audited',async()=>{
  const f=await fixture();
  const a=tierControl(f);
  const before=await a.status();
  assert.equal(before.tiers,null);
  assert.equal(before.visible,false);
  const edit={action:'setTierAccess',revision:before.revision,tiers:[1,3]};
  await rejects(a.read(edit,'a'));
  await f.ref.parent.parent.collection('reviewers').doc(f.uid('b')).set({});
  await rejects(a.read(edit,'b'));
  await rejects(a.read({},'b'));
  for (const tiers of [[],[1,1],[4],[0],[-1],['1'],['admin'],[false],[1,2,3,4],{},undefined])
    await rejects(a.read({...edit,tiers}),400);
  for (const input of [{visible:'true'},{visible:true,tiers:null},{role:'admin'},{member:'bad/id'},{revision:null}])
    await rejects(a.read({...edit,...input}),400);
  const saved=await a.read(edit);
  assert.deepEqual(saved.tiers,[1,3]);
  assert.equal(saved.visible,false);
  assert.notEqual(saved.revision,before.revision);
  await rejects(a.read({...edit,tiers:[2]}),409);
  assert.deepEqual(await a.status(),saved);
  const original=(await f.application('a').get()).data();
  assert.equal(original.qualification.type,'medical');
  assert.equal(original.tierAccess,undefined);
  assert.equal((await tierControl(f,'b').status()).tiers,null);
  const admin=db.doc('projectAdmins/'+f.uid('b'));
  await admin.set({});
  const second=await a.read({...edit,revision:saved.revision,visible:true},'b');
  assert.equal(second.visible,true);
  await admin.delete();
  await rejects(a.read({...edit,revision:second.revision},'b'));
  const ref=f.ref.parent.parent.collection('memberTierAccess').doc(f.uid('a'));
  const audit=await ref.collection('changes').get();
  assert.equal(audit.size,2);
  assert.ok(audit.docs.some(doc=>doc.get('actor')===f.uid('b') && doc.get('before').visible===false && doc.get('after').visible));
  const events=await db.collection('activityLog').where('uid','==',f.uid('admin')).get();
  assert.deepEqual(events.docs.map(doc=>[doc.get('action'),doc.get('device')]),[['memberTiersSet','computer']]);
  await f.application('a').update({status:'pending'});
  await rejects(a.read({...edit,revision:second.revision}),409);
  await f.application('a').update({status:'accepted',revokedAt:new Date()});
  await rejects(a.read({...edit,revision:second.revision}),409);
  await f.application('a').set({...original,decidedAt:new Date(2000)});
  assert.equal((await a.status()).tiers,null);
  await rejects(a.read({...edit,revision:second.revision}),409);
  await f.ref.parent.parent.update({status:'archived'});
  assert.equal((await a.read()).tierAccess,undefined);
  await rejects(a.read(edit),409);
});

test('hidden overrides apply across batches in descending order and never grant admin or repeat photos',async()=>{
  const f=await fixture([100,100]);
  const a=tierControl(f);
  await a.set([3,1,2]);
  await f.release();
  await f.vote('b','yes');
  await f.vote('c','yes');
  await f.vote('resident','yes');
  await f.admin('release',{batch:'01',confirm:'01',alongside:'00'});
  const overview=await f.call('a','contributions');
  assert(!Object.hasOwn(overview,'assignedTiers'));
  const info=await f.call('a','info');
  assert.equal(info.tier,1);
  assert.doesNotMatch(JSON.stringify(info),/tierAccess|assignedTiers|override|adminQueues|revisionKey/i);
  await rejects(f.call('a','info',{admin:true}));
  const across={batch:'01',version:1,acrossBatches:true};
  await rejects(f.call('a','next',across),409);
  await f.ack('a');
  const lease=await f.call('a','next',across);
  assert.equal(lease.batch,'00');
  assert(!Object.hasOwn(lease,'reviewTier'));
  await f.submit('a','image',lease);
  await rejects(f.submit('a','tierRemaining',lease));
  const decision=await f.vote('a','yes',lease);
  const receipt=await f.ref.collection('votes').doc(decision.vote).get();
  assert.equal(receipt.get('tier'),3);
  assert.equal(receipt.get('role'),'medical');
  await a.set([1,3],true);
  assert.deepEqual((await f.call('a','contributions')).assignedTiers,[1,3]);
  const next=await f.call('a','next',across);
  assert.equal(next.reviewTier,1);
  await f.call('a','image',{...across,token:next.token});
  await f.call('a','vote',{...across,token:next.token,answer:'yes',requestId:randomUUID()});
  await f.ack('d');
  const other=await f.call('d','next',across);
  await f.call('d','image',{...across,token:other.token});
  await f.call('d','vote',{...across,token:other.token,answer:'yes',requestId:randomUUID()});
  await a.set([2],true);
  assert.deepEqual(await f.call('a','next',across),{cursor:null});
  assert.equal((await f.call('a','contributions')).personal.count,2);
  await a.set(null);
  assert(!Object.hasOwn(await f.call('a','contributions'),'assignedTiers'));
  assert.equal((await a.status()).tiers,null);
});

test('restricting a resident blocks existing leases, previews, votes and undo, and reset restores pinned coverage',async()=>{
  const f=await fixture([0,0],5);
  await overlap(f,['resident/1']);
  const a=tierControl(f,'resident');
  const first=await f.vote('resident','yes');
  const lease=await f.lease('resident');
  assert.equal(lease.reviewTier,1);
  const {previews}=await f.submit('resident','prefetch',{token:lease.token,limit:2});
  assert.equal(previews.length,2);
  await a.set([2]);
  await rejects(f.submit('resident','image',lease),409);
  await rejects(f.submit('resident','prefetch',lease),409);
  await rejects(f.submit('resident','preview',previews[0]),409);
  await rejects(f.vote('resident','yes',lease),409);
  await rejects(f.undo('resident',first.vote),409);
  assert.equal((await f.call('resident','info')).lastVote,null);
  assert.deepEqual(await f.submit('resident','next'),{cursor:null});
  await a.set([1],true);
  const limited=await f.lease('resident');
  assert.equal(limited.reviewTier,1);
  assert.deepEqual(await f.submit('resident','tierRemaining',limited),{tier:1,remaining:4});
  await a.set([1]);
  assert(!Object.hasOwn(await f.submit('resident','next'),'reviewTier'));
  await rejects(f.submit('resident','tierRemaining',limited));
  await a.set(null);
  assert.equal((await f.submit('resident','next')).reviewTier,1);
  assert.equal((await f.call('resident','info')).lastVote,first.vote);
  await f.application('resident').update({revokedAt:new Date()});
  await rejects(f.submit('resident','next'));
});

test('a change during an image download blocks its bytes and a new assignment cannot cross a prior exposure',async()=>{
  const f=await fixture([100,0]);
  await f.release();
  const control=tierControl(f);
  await f.ack('a');
  const lease=await f.submit('a','next');
  const download=f.store.preview;
  f.store.preview=async()=>{
    await control.set([2,3]);
    return Buffer.from('must not return');
  };
  await rejects(f.submit('a','image',lease),409);
  f.store.preview=download;
  await control.set([1]);
  await f.submit('a','image',lease);
  f.advance(901000);
  await f.vote('b','yes');
  await f.vote('c','yes');
  await control.set([2]);
  assert.deepEqual(await f.submit('a','next'),{cursor:null});
  const independent=await tierControl(f,'d').set([2],true);
  assert.deepEqual(independent.tiers,[2]);
  const next=await f.lease('d');
  assert.equal(next.reviewTier,2);
  await rejects(f.call('d','next',{admin:true,batch:'00',version:1}));
});

test('only one concurrent edit wins and all nonempty combinations of review tiers are valid',async()=>{
  const f=await fixture();
  const a=tierControl(f);
  const {revision}=await a.status();
  const save=tiers=>a.read({action:'setTierAccess',revision,tiers});
  const simultaneous=await Promise.allSettled([save([1]),save([2])]);
  assert.equal(simultaneous.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(simultaneous.find(x=>x.status==='rejected')?.reason.status,409);
  for(const tiers of [[1],[2],[3],[2,1],[1,3],[2,3],[2,3,1]]) {
    const result=await a.set(tiers);
    assert.equal(result.visible,false);
    assert.deepEqual(result.tiers,[...tiers].sort());
    assert.deepEqual(await a.status(),result);
  }
});

async function feedbackControl(f,name='a') {
  const admin=db.doc('projectAdmins/'+f.uid('admin'));
  const {read}=tierControl(f,name);
  const status=async()=>(await read()).feedbackAccess;
  const set=async(visible,revision)=>
    read({action:'setFeedbackAccess',visible,revision:revision ?? (await status()).revision});
  const page=fields=>f.admin('feedback',{member:f.uid(name),...fields});
  await admin.update({canBrowseSiteMembers:true});
  return {admin,read,status,set,page};
}

test('feedback is operator-only by default, auditable and bound to the current approval and tutorial',async()=>{
  const f=await fixture();
  const member=f.uid('a');
  assert.equal((await tierControl(f).read()).feedbackAccess,undefined);
  await rejects(f.admin('feedback',{member}));
  await rejects(f.call('a','feedback'));
  const {admin,read,status,set,page}=await feedbackControl(f);
  const initial=await status();
  assert.equal(initial.visible,false);
  assert.equal(initial.tasks[0].id,'relevance');
  const fields={action:'setFeedbackAccess',visible:true,revision:initial.revision};
  await rejects(read(fields,'a'));
  await rejects(read({...fields,visible:'true'}),400);
  await rejects(read({...fields,extra:true}),400);
  await rejects(read({...fields,member:'not/a/member'}),400);
  await rejects(f.call('a','feedback',{admin:true,member}));
  await rejects(f.call('a','feedback',{member:f.uid('b')}));
  await admin.update({canBrowseSiteMembers:false});
  await rejects(read(fields));
  await rejects(page());
  await admin.update({canBrowseSiteMembers:true});
  const on=await set(true);
  assert.equal(on.visible,true);
  await rejects(set(false,initial.revision),409);
  assert.equal((await f.call('a','contributions')).feedbackAvailable,true);
  assert.equal((await f.call('b','contributions')).feedbackAvailable,undefined);
  await rejects(f.call('b','feedback'));
  await rejects(f.call('a','feedback',{member}));
  await rejects(f.call('a','feedback',{uid:member}),400);
  assert.deepEqual(await f.call('a','feedback'),{rows:[],next:null});
  await f.ref.update({reviewRequirements:{watchTutorial:{revision:1}}});
  assert.equal((await f.call('a','contributions')).feedbackAvailable,undefined);
  await rejects(f.call('a','feedback'));
  assert.equal((await page()).rows.length,0);
  await f.ref.update({reviewRequirements:{}});
  await f.application('a').update({revokedAt:new Date()});
  await rejects(page());
  await rejects(f.call('a','feedback'));
  await rejects(set(false,on.revision),409);
  await f.application('a').update({revokedAt:null,decidedAt:new Date(1)});
  assert.equal((await status()).visible,false);
  await rejects(f.call('a','feedback'));
  await rejects(set(true,on.revision),409);
  const changes=await f.ref.parent.parent.collection('memberFeedback').doc(member).collection('changes').get();
  assert.equal(changes.size,1);
  assert.equal(changes.docs[0].get('actor'),f.uid('admin'));
  assert.equal(changes.docs[0].get('after.visible'),true);
  assert.equal((await f.application('a').get()).get('feedbackAccess'),undefined);
});

test('finalized feedback serves only the selected member’s active decisions and rechecks image access during download',async()=>{
  const f=await fixture();
  await f.release();
  const {page,set}=await feedbackControl(f);
  await set(true);
  const first=await f.vote('a','yes');
  await f.vote('b','no');
  await f.vote('c','no');
  assert.equal((await page()).rows.length,0);
  const last=await f.vote('d','no');
  const [row]=(await page({filter:'sameTier'})).rows;
  assert.deepEqual(row.path.map(v=>[v.answer,v.selected]),[['yes',true],['no',false],['no',false],['no',false]]);
  assert.equal(row.sameTier,'no');
  assert.equal(row.final,'no');
  assert.equal(row.vote,first.vote);
  assert.equal((await page({filter:'higherTier'})).rows.length,0);
  const [personal]=(await f.call('a','feedback')).rows;
  assert.equal(personal.path,undefined);
  assert.deepEqual(Object.keys(personal).sort(),['answer','at','final','revision','sameTier','scope','vote']);
  assert.equal(personal.scope,'tier');
  assert.equal(personal.final,'no');
  assert(!JSON.stringify(row).includes(f.uid('d')));
  assert(!JSON.stringify(personal).includes(f.uid('a')));
  const pick={vote:row.vote,revision:row.revision};
  const image=()=>f.call('a','feedbackImage',pick);
  assert.equal((await image()).toString(),'fixture');
  const selectAdmin={...pick,member:f.uid('a')};
  assert.equal((await f.admin('feedbackImage',selectAdmin)).toString(),'fixture');
  await rejects(f.admin('feedbackImage',{...pick,member:f.uid('b')}),409);
  await rejects(f.call('a','feedbackImage',{...pick,batch:'01'}),400);
  await rejects(f.call('a','feedbackImage',{...pick,revision:hash('wrong')}),409);
  await rejects(f.call('a','feedback',{after:last.vote}),409);
  await rejects(f.call('a','feedback',{filter:'toString'}),400);
  await (await feedbackControl(f,'b')).set(true);
  await rejects(f.call('b','feedbackImage',pick),409);
  assert.equal((await f.call('b','feedback')).rows.length,0);
  const original=f.store.preview;
  f.store.preview=async()=>{ await set(false);return Buffer.from('never'); };
  await rejects(image());
  f.store.preview=original;
  await rejects(f.call('a','feedbackCheck',pick));
  assert.equal((await page()).rows.length,1);
  await set(true);
  assert.deepEqual(await f.call('a','feedbackCheck',pick),{current:true});
  await f.undo('d',last.vote);
  await rejects(image(),409);
  await rejects(f.admin('feedbackImage',selectAdmin),409);
  assert.equal((await page()).rows.length,0);
  assert.equal((await f.call('a','feedback')).rows.length,0);
});

test('sampled first-tier overturns wait for finalization and stay distinct from higher-tier differences',async()=>{
  const f=await fixture([100,0]);
  await f.release();
  const {page,set}=await feedbackControl(f);
  await set(true);
  for (const [name,answer] of [['a','no'],['b','yes'],['c','yes'],['d','yes']]) await f.vote(name,answer);
  assert.equal((await page()).rows.length,0);
  assert.equal((await f.call('a','feedback')).rows.length,0);
  await f.vote('resident','no');
  assert.equal((await page()).rows.length,0);
  await f.vote('attending','no');
  const [same]=(await page()).rows;
  assert.equal(same.answer,same.final);
  assert.equal(same.sameTier,'yes');
  assert.equal(same.higherTier,false);
  const [upper]=(await f.admin('feedback',{member:f.uid('b'),filter:'higherTier'})).rows;
  assert.equal(upper.final,'no');
  assert.equal(upper.answer,'yes');
  assert.equal(upper.sameTier,null);
  assert.equal(upper.higherTier,true);
  assert.equal(upper.path.length,6);
  assert.deepEqual(upper.path.map(entry=>entry.final || null),[null,null,null,'yes',null,'no']);
  assert.equal((await f.admin('feedback',{member:f.uid('resident')})).rows.length,0);
  // Both a and b voted in Tier 1, which decided Yes. The later No must
  // neither replace that result nor put b in the personal overturn list.
  const [own]=(await f.call('a','feedback',{filter:'all'})).rows;
  assert.deepEqual(own,{vote:same.vote,revision:same.revision,at:same.at,scope:'tier',
    answer:'no',final:'yes',sameTier:'yes'});
  await (await feedbackControl(f,'b')).set(true);
  for (const filter of ['all','sameTier']) {
    assert.deepEqual(await f.call('b','feedback',{filter}),{rows:[],next:null});
  }
  await rejects(f.call('b','feedback',{filter:'higherTier'}));
  await rejects(f.call('b','feedback',{after:upper.vote}),409);
  for (const action of ['feedbackCheck','feedbackImage'])
    await rejects(f.call('b',action,{vote:upper.vote,revision:upper.revision}),409);
  await f.ref.parent.parent.update({name:'Feedback project'});
  const chat=messaging(db,f.clock,{projects:f.projects,store:f.store});
  const share=async(name,{vote,revision})=>{
    const {entry}=await chat({uid:f.uid('admin'),email:'admin@example.test',email_verified:true},
      {action:'sendFeedback',project:f.project,peer:f.uid(name),requestId:randomUUID(),text:'Review',
        feedback:{task:'relevance',items:[{vote,revision}]}});
    const message={peer:f.uid('admin'),entry:entry.id};
    return (await f.call(name,'feedback',{message})).rows[0];
  };
  assert.deepEqual(await share('a',same),own);
  assert.deepEqual(await share('b',upper),{vote:upper.vote,revision:upper.revision,at:upper.at,
    scope:'tier',answer:'yes',final:'yes',sameTier:null});
  const [middle]=(await f.admin('feedback',{member:f.uid('resident'),filter:'no'})).rows;
  assert.equal((await share('resident',middle)).final,null);
  const [last]=(await f.admin('feedback',{member:f.uid('attending'),filter:'no'})).rows;
  assert.equal((await share('attending',last)).final,'no');
});

test('operator decision filters use the original answer, pin open paths and keep the member view scoped',async()=>{
  const f=await fixture([100,100]);
  await f.release();
  const {admin,page,set}=await feedbackControl(f);
  await set(true);
  const member=f.uid('a');
  const pick=row=>({vote:row.vote,revision:row.revision});
  const image=row=>f.admin('feedbackImage',{member,...pick(row)});
  for (const filter of ['photos','yes','no','unsure']) await rejects(f.call('a','feedback',{filter}));
  await f.vote('a','yes');
  const [open]=(await page({filter:'photos'})).rows;
  assert.equal(open.final,null);
  assert.deepEqual(open.path,[{tier:1,answer:'yes',selected:true}]);
  assert.deepEqual((await page({filter:'yes'})).rows,[open]);
  for (const filter of ['all','no','unsure']) assert.deepEqual((await page({filter})).rows,[]);
  assert.equal((await image(open)).toString(),'fixture');
  await rejects(f.call('a','feedbackImage',pick(open)),409);
  await rejects(page({filter:'no',after:open.vote}),409);
  await f.vote('b','yes');
  await rejects(image(open),409);
  const [sampled]=(await page({filter:'yes'})).rows;
  assert.equal(sampled.final,null);
  assert.equal(sampled.path[1].final,'yes');
  await f.vote('resident','yes');
  await f.vote('attending','yes');
  const [agreed]=(await page({filter:'photos'})).rows;
  assert.deepEqual(agreed.path.map(entry=>entry.final||null),[null,'yes','yes','yes']);
  assert.equal(agreed.final,'yes');
  assert.equal((await image(agreed)).toString(),'fixture');
  assert.equal((await f.call('a','feedback')).rows.length,0);
  await rejects(f.call('a','feedbackImage',pick(agreed)),409);
  await admin.update({canBrowseSiteMembers:false});
  await rejects(page({filter:'yes'}));
  await rejects(image(agreed));
});

test('operator decision history separates credit-only answers from tier results and shares only final selections',async()=>{
  const f=await fixture([0,0]);
  await f.ref.parent.parent.update({name:'Feedback project'});
  await f.release();
  const {page}=await feedbackControl(f);
  await f.vote('a','unsure');
  const late=await f.lease('c');
  await f.vote('b','unsure');
  await f.vote('c','no',late);
  const lateRows=async()=> (await f.admin('feedback',{member:f.uid('c'),filter:'no'})).rows;
  const [waiting]=(await page({filter:'unsure'})).rows;
  assert.equal(waiting.final,null);
  assert.ok(waiting.path.every(v=>!v.final));
  const chat=messaging(db,f.clock,{projects:f.projects,store:f.store});
  const attach=({vote,revision})=>chat({uid:f.uid('admin'),email:'admin@example.test',email_verified:true},
    {action:'sendFeedback',project:f.project,peer:f.uid('a'),requestId:randomUUID(),text:'Review',
      feedback:{task:'relevance',items:[{vote,revision}]}});
  await rejects(attach(waiting),409);
  await f.vote('resident','yes');
  const [credit]=await lateRows();
  assert.equal(credit.answer,'no');
  assert.equal(credit.creditOnly,true);
  assert.equal(credit.final,'yes');
  assert.ok(!credit.path.some(entry=>entry.selected));
  const [completed]=(await page({filter:'unsure'})).rows;
  assert.equal(completed.path.at(-1).final,'yes');
  await rejects(attach(waiting),409);
  const {entry}=await attach(completed);
  const message={peer:f.uid('admin'),entry:entry.id};
  const [personal]=(await f.call('a','feedback',{message})).rows;
  assert.equal(personal.answer,'unsure');
  assert.equal(personal.final,null);
  assert.equal(personal.scope,'tier');
  assert.equal(personal.higherTier,undefined);
  assert.equal(personal.path,undefined);
  const fields={vote:personal.vote,revision:personal.revision};
  assert.equal((await f.call('a','feedbackImage',{message,...fields})).toString(),'fixture');
  await rejects(f.call('a','feedbackImage',fields));
  await rejects(f.call('a','feedback',{message,filter:'photos'}),400);
});

test('feedback pages break timestamp ties and skip non-decisions and paused work without changing the queue',async()=>{
  const f=await fixture([0,0],18);
  const {page,set}=await feedbackControl(f);
  await set(true);
  await f.release();
  const batch=f.ref.collection('batches').doc('00');
  const {version,revision}= (await batch.get()).data();
  const ids=[];
  const write=db.batch();
  for(let i=0;i<18;i++) {
    const photo=hash('00-'+i);
    const votes=['a','b','c','d'].map((name,j)=>({id:hash(photo+name),uid:f.uid(name),
      tier:1,answer:j===0?'no':'yes'}));
    const id=votes[0].id;
    const final=i===16?null:'yes';
    write.update(batch.collection('items').doc(photo),{votes,tier:final?0:2,state:final?{tier:0,final}:{tier:2}});
    write.set(f.ref.collection('votes').doc(id),{
      ...votes[0],version,revision,photo,batch:'00',outcome:'overturned',final,sameTier:true,higherTier:false,
      decisionActions:votes.map(v=>v.id),overturns:[{kind:'same-tier',decision:'yes'}],at:new Date(2000),
      active:i!==14,counted:i!==15,answer:i===17?'unsure':'no',
    });
    if(i<14)ids.push(id);
  }
  await write.commit();
  const a=await page(),b=await page({after:a.next});
  assert(a.next);
  assert.equal(b.next,null);
  assert.deepEqual([...a.rows,...b.rows].map(v=>v.vote),ids.sort().reverse());
  const first=await page({filter:'no'}),second=await page({filter:'no',after:first.next});
  assert.equal(first.rows.length+second.rows.length,15);
  assert.equal(new Set([...first.rows,...second.rows].map(row=>row.vote)).size,15);
  assert.equal(second.next,null);
  const {vote,revision:rev}=a.rows[0];
  await f.admin('pause',{batch:'00'});
  assert.deepEqual((await f.call('a','feedback')).rows,[]);
  await rejects(f.call('a','feedbackImage',{vote,revision:rev}),409);
  assert.equal((await f.admin('feedbackImage',{member:f.uid('a'),vote,revision:rev})).toString(),'fixture');
  assert.equal((await batch.collection('participants').doc(f.uid('a')).get()).exists,false);
  assert.equal((await f.ref.collection('totals').doc(f.uid('a')).get()).exists,false);
});

test('Unsure can be zero, restored or priced independently for a whole contest without changing votes',async()=>{
  const f=await fixture();
  const p=f.schedule[0];
  Object.assign(p,{pointsPerPhoto:10,sameTierPenalty:100});
  await f.ref.parent.parent.update({privacy:'unlisted'});
  const votes=f.ref.collection('votes');
  const write=db.batch();
  const add=(id,uid,answer='yes',fields={})=>write.set(votes.doc(id),{
    uid:f.uid(uid),batch:'00',photo:id,at:new Date(),active:true,answer,final:'yes',decisionActions:[id],...fields});
  add('regular','a');
  add('abstain','a','unsure');
  add('late','a','unsure',{counted:false,photo:'closing',decisionActions:[],final:null});
  add('closing','b');
  add('pending','a','unsure',{final:null});
  add('normalPending','a','yes',{final:null});
  add('removed','a','unsure',{active:false});
  add('only','c','unsure');
  add('penalty','d','no',{sameTier:true});
  add('other','d','unsure');
  await write.commit();
  const board=async name=>(await f.call(name,'leaderboard')).leaderboard;
  const edit=async value=>{
    const {revision,periods:[s]}=await f.admin('contestCalendar');
    const {id,appearanceRevision,startDate,endDate,winners,prize,trophyRanks}=s;
    return f.admin('saveCompetition',{revision,period:id,appearanceRevision,startDate,endDate,winners,prize,trophyRanks,
      ...(value===undefined?{}:{unsurePoints:value})});
  };
  assert.deepEqual((await board('a')).personal,{score:30,pending:20,excluded:false});
  const before=(await votes.get()).docs.map(doc=>doc.data());
  await edit(0);
  const result=await board('a');
  assert.equal(result.unsurePoints,0);
  assert.deepEqual(result.breakdown,{earned:10,lost:0,regular:1,unsure:2});
  assert.deepEqual(result.personal,{score:10,pending:10,excluded:false});
  assert.deepEqual(result.leaders.map(x=>[x.rank,x.score]),[[1,10],[1,10]]);
  assert.equal((await board('c')).personal.score,0);
  assert.equal((await board('d')).personal.score,-100);
  const fields={project:f.project,task:'relevance'};
  const guest=await leaderboardPreview(db,{...fields,schedule:f.schedule})(fields);
  assert.deepEqual(guest.leaderboard.leaders.map(x=>[x.rank,x.score]),[[1,10],[1,10]]);
  assert.doesNotMatch(JSON.stringify(guest),/unsure|member|firstName/);
  assert.deepEqual((await board('admin')).leaders.find(r=>r.member===f.uid('a')).accuracy,{total:1,matches:1});
  const adminEstimate=async()=> (await board('admin')).leaders.find(r=>r.member===f.uid('a')).pending;
  assert.equal(await adminEstimate(),10);
  await edit();
  assert.equal((await board('a')).unsurePoints,0);
  await edit(5);
  assert.deepEqual((await board('a')).personal,{score:20,pending:15,excluded:false});
  assert.equal(await adminEstimate(),15);
  assert.equal((await f.admin('competitionMembers',{period:p.id})).members.find(r=>r.id===f.uid('a')).pending,15);
  await edit(10);
  assert.deepEqual((await board('a')).personal,{score:30,pending:20,excluded:false});
  await edit(25);
  assert.deepEqual((await board('a')).personal,{score:60,pending:35,excluded:false});
  assert.deepEqual((await votes.get()).docs.map(doc=>doc.data()),before);
  const changes=await f.ref.collection('leaderboards').doc(p.id).collection('changes').get();
  assert(changes.docs.some(doc=>doc.get('after.unsurePoints')===0));
});

test('old Unsure credits index once across pages, including pending, late and previously indexed photos',async()=>{
  const f=await fixture();
  const p=f.schedule[0];
  Object.assign(p,{pointsPerPhoto:10});
  const uid=f.uid('a');
  const index=f.ref.collection('leaderboardIndex').doc('finalized-v1');
  const score=f.ref.collection('leaderboards').doc(p.id).collection('participants').doc(uid);
  const pending=index.collection('pending').doc(uid);
  const write=db.batch();
  write.set(index,{created:{id:'prior',time:new Date(2000)},metricsReady:true});
  write.set(score,{score:155,unsure:1,penalties:1});
  write.set(pending,{score:1});
  for(let i=0;i<156;i++){
    const photo='p'+i;
    write.set(f.ref.collection('votes').doc(photo),{uid,active:true,answer:'unsure',at:new Date(1000),batch:'00',photo,counted:i!==1});
    write.set(index.collection('photos').doc('00-'+photo),{credits:[uid],bucket:i===0?'pending':p.id,
      ...(i===2?{unsure:[uid]}:{})});
  }
  write.set(f.ref.collection('votes').doc('withdrawn'),{uid,active:false,answer:'unsure',at:new Date(1000),batch:'00',photo:'p7'});
  await write.commit();
  const board=async()=>(await f.call('a','leaderboard')).leaderboard;
  assert.equal((await board()).personal.score,1550);
  assert.equal((await index.get()).get('unsureReady'),false);
  const edit={period:p.id,revision:0,appearanceRevision:0,startDate:'2000-01-01',endDate:p.endDate,
    winners:1,trophyRanks:[1],prize:'Gift',unsurePoints:0};
  await rejects(f.admin('saveCompetition',edit),409);
  const settings=await f.admin('contestCalendar');
  assert.equal(settings.periods[0].unsurePoints,10);
  assert.equal((await index.get()).get('unsureReady'),true);
  assert.deepEqual((await score.get()).data(),{score:155,unsure:155,penalties:1});
  assert.deepEqual((await pending.get()).data(),{score:1,unsure:1});
  await f.admin('saveCompetition',edit);
  const zero=await board();
  assert.equal(zero.personal.pending,0);
  assert.equal(zero.personal.score,0);
  assert.equal(zero.leaders.length,0);
  assert.equal((await score.get()).get('unsure'),155);
});

test('Unsure follows finalization to the next period and undo moves it back to pending at that period’s rate',async()=>{
  const f=await fixture();
  const schedule=periods([{...contests[0],project:f.project,unsurePoints:0},
    {...contests[0],project:f.project,startsAt:contests[0].endsBefore,endsBefore:'2027-03-01T00:00:00-05:00',unsurePoints:3}]);
  const boundary=contests[0].until;
  let now=boundary-1;
  const run=createService({db,projects:f.projects,store:f.store,schedule,clock:()=>now});
  const board=async()=>(await run({uid:f.uid('a'),email:'user@example.test',email_verified:true},
    {project:f.project,task:'relevance',action:'leaderboard'})).leaderboard;
  const votes=f.ref.collection('votes');
  const first=votes.doc('unsure'),last=votes.doc('final');
  await first.set({uid:f.uid('a'),batch:'00',photo:'one',answer:'unsure',at:new Date(now),active:true});
  assert.equal((await board()).personal.pending,0);
  now+=100;
  assert.equal((await board()).personal.pending,3);
  const final={decisionActions:['unsure','final'],final:'no'};
  await first.update(final);
  await last.set({uid:f.uid('b'),batch:'00',photo:'one',answer:'no',at:new Date(now),active:true,...final});
  assert.deepEqual((await board()).personal,{score:3,pending:0,excluded:false});
  await first.update({final:null,decisionActions:[]});
  await last.update({active:false,undoneAt:new Date(now+1)});
  assert.deepEqual((await board()).personal,{score:0,pending:3,excluded:false});
  await first.update({active:false,undoneAt:new Date(now+2)});
  assert.deepEqual((await board()).personal,{score:0,pending:0,excluded:false});
});

async function feedbackThread() {
  const f=await fixture([0,0],3);
  await f.ref.parent.parent.update({name:'Feedback project'});
  const {admin,page,status}=await feedbackControl(f);
  await f.release();
  const batch=f.ref.collection('batches').doc('00');
  const {version,revision}=(await batch.get()).data();
  const write=db.batch();
  for (let i=0;i<3;i++) {
    const photo=hash('00-'+i);
    const votes=['a','b','c','d'].map((name,j)=>({id:hash(photo+name),uid:f.uid(name),
      tier:1,answer:j===0?'no':'yes'}));
    write.update(batch.collection('items').doc(photo),{votes,tier:0,state:{tier:0,final:'yes'}});
    write.set(f.ref.collection('votes').doc(votes[0].id),{
      ...votes[0],version,revision,photo,batch:'00',outcome:'overturned',final:'yes',sameTier:true,higherTier:false,
      decisionActions:votes.map(v=>v.id),overturns:[{kind:'same-tier',decision:'yes'}],at:new Date(2000+i),
      active:true,counted:true,
    });
  }
  await write.commit();
  const rows=(await page()).rows;
  assert.equal(rows.length,3);
  const items=rows.map(({vote,revision})=>({vote,revision}));
  const task='relevance';
  const feedback={task,items:items.slice(0,2)};
  const run=messaging(db,f.clock,{projects:f.projects,store:f.store});
  const chat=(from,to,action,fields={})=>run({uid:f.uid(from),email:'fixture@example.org',email_verified:true},
    {project:f.project,peer:f.uid(to),action,...fields});
  const requestId=randomUUID();
  const text='Here are two decisions to compare.';
  const send=fields=>chat('admin','a','sendFeedback',{feedback,text,requestId,...fields});
  const message=entry=>({entry,peer:f.uid('admin')});
  return {f,items,task,feedback,send,chat,text,message,admin,status,requestId};
}

test('selected feedback is one private message with explicit scope, idempotent delivery and revocable access',async()=>{
  const {f,items,task,feedback,send,chat,text,message,admin,status,requestId}=await feedbackThread();
  await admin.update({canBrowseSiteMembers:false});
  await rejects(send());
  await admin.update({canBrowseSiteMembers:true});
  await rejects(chat('b','a','sendFeedback',{feedback,text,requestId}));
  await rejects(chat('admin','b','sendFeedback',{feedback,text,requestId}),409);
  await rejects(send({feedback:{task,items:[]}}),400);
  await rejects(send({feedback:{task,items:[items[0],items[0]]}}),400);
  await rejects(send({feedback:{task,items:Array(21).fill(items[0])}}),400);
  await rejects(send({feedback:{task,items:[{...items[0],url:'private'}]}}),400);
  await rejects(send({feedback:{task,items:[items[0],{...items[1],revision:hash('stale')}]}}),409);
  await rejects(send({feedback:{task:'other',items}}),400);
  await rejects(send({feedback:null}),400);
  assert.equal((await chat('a','admin','thread')).entries.length,0);
  const {entry}=await send();
  assert.deepEqual((await send()).entry,entry);
  await rejects(send({feedback:{task,items}}),409);
  await rejects(chat('admin','a','send',{text,requestId}),409);
  const thread=await chat('a','admin','thread');
  assert.equal(thread.unread,1);
  assert.equal(thread.entries.length,1);
  assert.deepEqual(thread.entries[0].feedback,{task,count:2,stopped:false});
  assert(!JSON.stringify(thread).includes(items[0].vote));
  assert.equal((await status()).visible,false);
  const options={message:message(entry.id)};
  await rejects(f.call('a','feedback'));
  const shared=await f.call('a','feedback',options);
  assert.deepEqual(shared.rows.map(x=>x.vote),feedback.items.map(x=>x.vote));
  assert(!JSON.stringify(shared).includes('path'));
  assert.equal(shared.next,null);
  assert.deepEqual(Object.keys(shared).sort(),['next','practice','rows']);
  assert.deepEqual(shared.practice.choices.map(x=>x.id),['no','yes','unsure']);
  assert.deepEqual(shared.practice.question,f.projects[f.project][0].question);
  await f.ref.update({displayQuestion:screeningQuestion});
  const practice=(await f.call('a','feedback',options)).practice;
  assert.deepEqual(practice.question,screeningQuestion);
  assert.deepEqual(Object.keys(practice).sort(),['choices','question']);
  await rejects(f.call('a','feedback',{...options,answer:'yes'}),400);
  await rejects(f.call('a','feedbackImage',{...options,...items[0],answer:'yes'}),400);
  assert.equal((await f.admin('feedback',{message:{entry:entry.id,peer:f.uid('a')}})).rows[0].path.length,4);
  await rejects(f.call('a','feedback',{...options,filter:'all'}),400);
  await rejects(f.call('a','feedback',{...options,member:f.uid('b')}),400);
  await rejects(f.call('a','feedbackImage',{...options,...items[2]}));
  await rejects(f.call('b','feedback',options));
  await rejects(f.call('a','feedback',{message:message(hash('other'))}));
  await rejects(f.call('a','feedback',{...options,admin:true}));
  const photo=()=>f.call('a','feedbackImage',{...options,...items[1]});
  assert.equal((await photo()).toString(),'fixture');
  await rejects(chat('a','admin','stopFeedback',{entry:entry.id}));
  await chat('a','admin','block',{blocked:true});
  await rejects(photo());
  await rejects(send({requestId:randomUUID()}),409);
  await chat('a','admin','block',{blocked:false});
  await admin.update({canBrowseSiteMembers:false});
  await rejects(photo());
  await admin.update({canBrowseSiteMembers:true});
  const stop=()=>chat('admin','a','stopFeedback',{entry:entry.id});
  f.store.preview=async()=>{await stop();return Buffer.from('never');};
  await rejects(photo());
  assert.deepEqual(await stop(),{stopped:true});
  await rejects(f.call('a','feedbackCheck',{...options,...items[0]}));
  await rejects(f.call('a','feedback',options));
  assert((await chat('a','admin','thread')).entries[0].feedback.stopped);
  assert.equal((await status()).visible,false);
});

test('shared feedback drops corrected and paused photos and expires on changed approval or unmet requirements',async()=>{
  const {f,send,items,message}=await feedbackThread();
  const {entry}=await send();
  const opts={message:message(entry.id)};
  const read=()=>f.call('a','feedback',opts);
  assert.equal((await read()).rows.length,2);
  await f.admin('pause',{batch:'00'});
  assert.equal((await read()).rows.length,0);
  await rejects(send({requestId:randomUUID()}),409);
  await f.admin('resume',{batch:'00'});
  await f.ref.collection('votes').doc(items[0].vote).update({active:false});
  assert.deepEqual((await read()).rows.map(x=>x.vote),[items[1].vote]);
  await rejects(f.call('a','feedbackImage',{...opts,...items[0]}),409);
  await f.ref.update({reviewRequirements:{unknown:true}});
  await rejects(read());
  await f.ref.update({reviewRequirements:{}});
  assert.equal((await read()).rows.length,1);
  await f.application('a').update({revokedAt:new Date()});
  await rejects(read());
  await f.application('a').update({revokedAt:null,decidedAt:new Date(Date.now()+8000)});
  await rejects(read());
});

test('online dots are scoped to approved members and active project competition settings, never guest previews',async()=>{
  const f=await fixture();
  await f.release();
  await f.vote('a','yes');
  await f.vote('b','yes');
  await f.ref.parent.parent.update({name:'Online status'});
  const state=db.collection('memberActivity').doc(f.uid('a'));
  await state.set({lastAt:new Date(f.clock()-1000)});
  const run=messaging(db,f.clock,{projects:f.projects,store:f.store});
  const targets=[{project:f.project,peer:f.uid('a')},{project:f.project,peer:f.uid('e')},
    {project:'other',peer:f.uid('a')}];
  const call=(name,action,data)=>run({uid:f.uid(name),email:'test@example.org',email_verified:true},{action,...data});
  const presence=name=>call(name,'online',{targets});
  const board=async name=>(await f.call(name,'leaderboard')).leaderboard.leaders.find(x=>x.firstName==='Test' &&
    (x.member===f.uid('a') || x.lastName==='A.'));
  const settings=async showOnline=>{
    const {revision,periods:[s]}=await f.admin('contestCalendar');
    const {id,appearanceRevision,startDate,endDate,winners,prize,trophyRanks}=s;
    return f.admin('saveCompetition',{revision,period:id,appearanceRevision,startDate,endDate,winners,prize,trophyRanks,showOnline});
  };
  const shown={online:[true,false,false]},hidden={online:[false,false,false]};
  assert.deepEqual(await presence('admin'),shown);
  assert.deepEqual(await presence('b'),hidden);
  assert.equal((await board('admin')).online,true);
  assert.equal((await board('b')).online,undefined);
  await rejects(settings('true'),400);
  await settings(true);
  const row=await board('b');
  assert.equal(row.online,true);
  assert.equal(row.member,undefined);
  assert.equal(row.lastActive,undefined);
  const fields={project:f.project,task:'relevance'};
  const guest=await leaderboardPreview(db,{...fields,schedule:f.schedule})(fields);
  assert.doesNotMatch(JSON.stringify(guest),/online|lastActive|lastAt/);
  assert.deepEqual(await presence('b'),shown);
  await rejects(call('b','online',{targets:Array(21).fill(targets[0])}),400);
  await rejects(call('b','online',{targets:[{project:'other',peer:'invalid/id'}]}),400);
  await f.application('b').update({revokedAt:new Date()});
  assert.deepEqual(await presence('b'),hidden);
  await f.application('b').update({revokedAt:null});
  await f.application('a').update({revokedAt:new Date()});
  assert.deepEqual(await presence('b'),hidden);
  assert.deepEqual(await presence('admin'),hidden);
  await f.application('a').update({revokedAt:null});
  const project=f.project,peer=f.uid('b');
  await call('a','send',{project,peer,text:'Test',requestId:randomUUID()});
  await call('a','block',{project,peer,blocked:true});
  assert.deepEqual(await presence('b'),hidden);
  assert.equal((await board('b')).online,undefined);
  await call('a','block',{project,peer,blocked:false});
  await state.update({signedOut:true});
  assert.deepEqual(await presence('b'),hidden);
  await state.update({signedOut:false});
  await settings(false);
  assert.deepEqual(await presence('b'),hidden);
  assert.deepEqual(await presence('admin'),shown);
  await settings(true);
  f.advance(121000);
  assert.deepEqual(await presence('b'),hidden);
  assert.equal((await board('admin')).online,undefined);
  const saved=(await f.ref.collection('leaderboardSettings').doc('calendar').get()).get('periods')[0];
  f.advance(saved.until-f.clock());
  await state.update({lastAt:new Date(f.clock()-10)});
  assert.deepEqual(await presence('b'),hidden);
  assert.deepEqual(await presence('admin'),shown);
});

async function desktopFixture(size = 3, sample = [0,0]) {
  const f = await fixture(sample, size);
  const grant = db.doc('projectAdmins/' + f.uid('a'));
  await grant.set({canBrowseSiteMembers:true});
  await f.release();
  await f.ack('a');
  const call = (action, fields = {}, device = 'computer') => f.call('a',action,
    { batch:'00', version:1, questionRevision:1, ...fields }, {activityDevice:device});
  const open = async () => {
    const first = await call('next');
    const { extras } = await call('openRow',first);
    const slots = [first,...extras];
    await Promise.all(slots.map(slot => call('image',slot)));
    return slots.map(({token}) => ({token,answer:'yes'}));
  };
  return {f, grant, call, open};
}

test('desktop three-photo rows enforce grants, expiry, served slots, order and idempotency',async()=>{
  const { f, grant, call } = await desktopFixture();
  assert.equal((await call('info')).threePhoto,true);
  assert.equal((await call('info',{},'iphone')).threePhoto,undefined);
  const lead = await call('next');
  await rejects(call('openRow',lead,'android'));
  await grant.update({canBrowseSiteMembers:false});
  await rejects(call('openRow',lead));
  await grant.update({canBrowseSiteMembers:true});
  const {extras} = await call('openRow',lead);
  assert.equal(extras.length,2);
  assert.deepEqual((await call('openRow',lead)).extras,extras);
  await rejects(call('image',extras[0],'iphone'));
  await rejects(call('image',{token:extras[0].token}),409);
  const slots = [lead,...extras];
  const fields = {requestId:randomUUID(),cards:slots.map(({token},i)=>({token,answer:['yes','no','unsure'][i]}))};
  await call('image',lead);
  await rejects(call('voteRow',fields),409);
  await Promise.all(extras.map(slot=>call('image',slot)));
  await rejects(call('voteRow',{...fields,cards:fields.cards.slice(1)}),409);
  await rejects(call('voteRow',{...fields,cards:fields.cards.toReversed()}),409);
  await rejects(call('voteRow',fields,'other'));
  assert.equal((await f.ref.collection('votes').get()).size,0);
  const result = await call('voteRow',fields);
  assert.deepEqual(await call('voteRow',fields),result);
  await rejects(call('voteRow',{...fields,cards:fields.cards.toReversed()}),409);
  const votes = await f.ref.collection('votes').get();
  assert.equal(votes.size,3);
  for(const doc of votes.docs) {
    const v=doc.data();
    assert.equal(v.reviewView,'three');
    assert.equal(v.answer,fields.cards[v.column-1].answer);
    const log = await db.collection('activityLog').doc(hash([f.project,'relevance',doc.id].join('/'))).get();
    assert.equal(log.get('reviewView'),'three');
    assert.equal(log.get('column'),v.column);
  }
  await grant.delete();
  await rejects(call('reopenRow',result.rows[0]));
  const tail = await desktopFixture(2);
  const cards = await tail.open();
  assert.equal(cards.length,2);
  tail.f.advance(901000);
  await rejects(tail.call('voteRow',{requestId:randomUUID(),cards}),409);
});

test('desktop row reopens with answers and locks and rechecks new locks without partial edits',async()=>{
  const { f, call, open } = await desktopFixture();
  const cards = await open();
  cards.forEach(c=>c.comment='Original');
  const submitted = await call('voteRow',{requestId:randomUUID(),cards});
  const prior = submitted.rows[0];
  const first = await call('reopenRow',prior);
  assert.deepEqual(first.cards.map(c=>c.answer),['yes','yes','yes']);
  assert.ok(first.cards.every(c=>!c.locked && c.comment==='Original'));
  await f.vote('b','yes');
  const locked = await call('reopenRow',prior);
  assert.equal(locked.cards.filter(c=>c.locked).length,1);
  assert.equal((await call('image',locked.cards.find(c=>c.locked))).toString(),'fixture');
  assert.deepEqual((await call('info')).accuracy,{threeJudged:1,threeMatches:1});
  const single = (await f.ref.collection('viewAccuracy').doc(f.uid('b')).get()).data();
  assert.deepEqual(single,{singleJudged:1,singleMatches:1});
  const edits = locked.cards.filter(c=>!c.locked).map(({column})=>({column,answer:'no',comment:'New'}));
  await f.vote('b','yes');
  const race = await call('editRow',{...prior,requestId:randomUUID(),cards:edits});
  assert.equal(race.refreshLocks,true);
  assert.equal((await f.ref.collection('votes').get()).size,5);
  const current = await call('reopenRow',prior);
  const target = current.cards.find(c=>!c.locked);
  const request = {...prior,requestId:randomUUID(),cards:edits.filter(c=>c.column===target.column)};
  const edited = await call('editRow',request);
  assert.deepEqual(await call('editRow',request),edited);
  const again = await call('reopenRow',edited.rows[0]);
  assert.equal(again.cards[target.column-1].answer,'no');
  assert.equal(again.cards[target.column-1].comment,'New');
  assert.equal((await call('info')).totals.count,3);
  assert.deepEqual((await call('info')).accuracy,{threeJudged:2,threeMatches:2});
  const replacement = (await f.ref.collection('votes').doc(edited.ids[target.column-1]).get()).data();
  assert.equal(replacement.replaces,submitted.ids[target.column-1]);
  await rejects(call('reopenRow',prior),409);
});

test('desktop three-photo correction can reopen its own consensus and recompute accuracy',async()=>{
  const {f,call,open} = await desktopFixture(1);
  await f.vote('b','yes');
  const cards = await open();
  assert.equal(cards.length,1);
  const submitted = await call('voteRow',{cards,requestId:randomUUID()});
  assert.equal((await call('info')).status,'complete');
  assert.equal((await call('reopenRow',submitted.rows[0])).cards[0].locked,false);
  await call('editRow',{...submitted.rows[0],cards:[{column:1,answer:'unsure'}],requestId:randomUUID()});
  const info = await call('info');
  assert.equal(info.status,'open');
  assert.deepEqual(info.accuracy,{threeJudged:0,threeMatches:0});
  assert.deepEqual((await f.ref.collection('viewAccuracy').doc(f.uid('b')).get()).data(),
    {singleJudged:0,singleMatches:0});
});

test('desktop late votes are recorded once, locked and excluded from accuracy',async()=>{
  const {f,call,open} = await desktopFixture(1);
  await f.vote('b','yes');
  const cards = await open();
  await f.vote('c','yes');
  const saved = await call('voteRow',{cards,requestId:randomUUID()});
  const vote = await f.ref.collection('votes').doc(saved.ids[0]).get();
  assert.equal(vote.get('counted'),false);
  assert.equal(vote.get('reviewView'),'three');
  assert.deepEqual((await call('info')).accuracy,{});
  assert.equal((await call('reopenRow',saved.rows[0])).cards[0].locked,true);
});

test('desktop rows yield to higher-tier decisions and count accuracy against the final answer',async()=>{
  const {f,call,open} = await desktopFixture(1,[100,0]);
  await f.vote('b','yes');
  const result = await call('voteRow',{requestId:randomUUID(),cards:await open()});
  assert.equal((await call('reopenRow',result.rows[0])).cards[0].locked,false);
  await f.vote('resident','no');
  assert.equal((await call('reopenRow',result.rows[0])).cards[0].locked,true);
  const change = await call('editRow',{...result.rows[0],requestId:randomUUID(),cards:[{column:1,answer:'no'}]});
  assert.equal(change.refreshLocks,true);
  assert.deepEqual((await call('info')).accuracy,{});
  await f.vote('attending','no');
  assert.deepEqual((await call('info')).accuracy,{threeJudged:1,threeMatches:0});
  assert.equal((await f.admin('history',{vote:result.ids[0]})).verified,true);
});

test('desktop preloads three, then returns to single review without losing or duplicating any answers',async()=>{
  const {f,call,open} = await desktopFixture(6);
  const cards = await open();
  const {previews} = await call('prefetch',{token:cards[0].token,limit:3});
  assert.equal(previews.length,3);
  const ready = await Promise.all(previews.map(async ticket=>
    (await call('preview',ticket)).subarray(-36).toString('utf8')));
  await call('voteRow',{requestId:randomUUID(),cards});
  const lead = await call('next',{ready});
  const {extras} = await call('openRow',{...lead,ready});
  assert.deepEqual([lead,...extras].map(e=>e.preview.id).sort(),previews.map(e=>e.id).sort());
  for (const slot of [lead,...extras]) {
    const assignment = await call('next');
    assert.equal(assignment.token,slot.token);
    await call('image',assignment);
    await call('vote',{token:assignment.token,answer:'yes',requestId:randomUUID(),reviewView:'three'});
  }
  const votes = await f.ref.collection('votes').get();
  assert.equal(votes.size,6);
  assert.equal(new Set(votes.docs.map(v=>v.get('photo'))).size,6);
  assert.equal(votes.docs.filter(v=>v.get('reviewView')==='single').length,3);
  assert.equal((await call('info')).totals.count,6);
});
