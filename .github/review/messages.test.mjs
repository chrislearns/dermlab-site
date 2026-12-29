import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { messaging } from './messages.mjs';
import { server } from './server.mjs';

assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(localhost|127\.0\.0\.1):\d+$/);
const app = initializeApp({ projectId: 'demo-dermlab-messages' });
const db = getFirestore(app);
let now = 1800000000000;
const run = messaging(db, () => now);
const user = (uid) => ({ uid, email: uid + '@example.test', email_verified: true });
const call = (uid, action, args = {}) => run(user(uid), { action, ...args });
const post = (uid, peer, project, text, requestId = randomUUID()) =>
  call(uid, 'send', { project, peer, text, requestId });
const signal = async (uid) => (await db.doc('messageSignals/' + uid).get()).data();
const application = (project, uid) => db.doc('projects/' + project + '/applications/' + uid);
async function seed(project, ...members) {
  const batch = db.batch();
  batch.set(db.doc('projects/' + project), { name: 'Project ' + project, status: 'active' });
  for (const uid of members) {
    batch.set(db.doc('profiles/' + uid), {
      firstName: uid,
      lastName: 'Private',
      country: 'US',
      state: 'MD',
      phone: '+12025550123',
      qualification: { type: 'medical' },
      agreement: { version: 2, acceptedAt: new Date() },
    });
    batch.set(db.doc('profiles/' + uid + '/projectApplications/' + project), { name: project });
    batch.set(application(project, uid), { status: 'accepted', decidedAt: new Date() });
  }
  await batch.commit();
}
before(async () => {
  await seed('staff', 'admin');
  await db.doc('projectAdmins/admin').set({ createdAt: new Date() });
});
after(() => deleteApp(app));

test('contacts are scoped to active shared projects and return only display fields', async () => {
  await seed('lab', 'alex', 'ben', 'pending', 'rejected', 'revoked', 'incomplete');
  await application('lab', 'pending').update({ status: 'pending' });
  await application('lab', 'rejected').update({ status: 'rejected' });
  await application('lab', 'revoked').update({ revokedAt: new Date() });
  await db.doc('profiles/incomplete').update({ phone: '' });
  assert.deepEqual((await call('alex', 'projects')).projects, [{ id: 'lab', name: 'Project lab' }]);
  assert.deepEqual((await call('rejected', 'projects')).projects, []);
  assert.ok((await call('admin', 'projects')).projects.some((row) => row.id === 'lab'));
  const people = (await call('alex', 'contacts', { project: 'lab' })).people;
  assert.deepEqual(
    people.find((row) => row.id === 'ben'),
    { id: 'ben', firstName: 'ben', lastName: 'P', admin: false },
  );
  assert.ok(people.some((row) => row.id === 'admin' && row.admin));
  for (const peer of ['pending', 'rejected', 'revoked', 'stranger']) {
    assert.ok(!people.some((row) => row.id === peer));
    await assert.rejects(call(peer, 'contacts', { project: 'lab' }));
    await assert.rejects(post('alex', peer, 'lab', 'Hello'), { status: 409 });
  }
  await assert.rejects(call('incomplete', 'inbox'), { status: 403 });
  await assert.rejects(run({ ...user('ben'), email_verified: false }, { action: 'inbox' }), { status: 403 });
  await assert.rejects(call('alex', 'contacts', { project: 'staff' }), { status: 409 });
  await assert.rejects(post('alex', 'alex', 'lab', 'Hello'), { status: 400 });
  await assert.rejects(call('alex', 'thread', { project: 'lab', peer: 'ben', admin: true }), { status: 400 });
  await assert.rejects(call('alex', 'thread', { project: 'lab', peer: '../ben' }), { status: 400 });
  await assert.rejects(call('alex', 'constructor'), { status: 400 });
  for (const bad of ['  ', 'a'.repeat(1601), 'Hi\u0000', 'spoof\u202e'])
    await assert.rejects(post('alex', 'ben', 'lab', bad), { status: 400 });
  await assert.rejects(post('alex', 'ben', 'lab', 'Hello', 'forged'), { status: 400 });
  assert.equal(await signal('alex'), undefined);
  await post('admin', 'alex', 'lab', 'Welcome!');
  assert.equal((await call('alex', 'inbox')).threads[0].peer, 'admin');
});

test('two-way messaging, lost acknowledgements, concurrent sends and per-message read receipts', async () => {
  await seed('trials', 'a', 'b', 'c');
  const fromA = { project: 'trials', peer: 'b' },
    fromB = { project: 'trials', peer: 'a' };
  const key = randomUUID();
  const [{ entry: first }, retry] = await Promise.all(
    [1, 2].map(() => post('a', 'b', 'trials', '  First\n🙂 ', key)),
  );
  assert.deepEqual(first, retry.entry);
  assert.equal(first.text, 'First\n🙂');
  assert.equal(first.readAt, null);
  assert.deepEqual(await signal('b'), { unread: 1, version: 1 });
  await assert.rejects(post('a', 'b', 'trials', 'Modified', key), { status: 409 });
  const [{ entry: second }, { entry: reply }] = await Promise.all([
    post('a', 'b', 'trials', 'Second'),
    post('b', 'a', 'trials', 'Reply'),
  ]);
  const list = (await call('b', 'inbox')).threads;
  assert.equal(list.length, 1);
  assert.equal(list[0].unread, 2);
  assert.equal(list[0].peer, 'a');
  assert.equal((await signal('a')).unread, 1);
  const initial = await call('b', 'thread', fromB);
  assert.deepEqual(
    initial.entries.map((row) => row.seq),
    [1, 2, 3],
  );
  assert.equal(initial.entries[0].mine, false);
  assert.equal(initial.entries.find((row) => row.id === reply.id).mine, true);
  assert.ok(initial.entries.every((row) => row.readAt === null));
  for (const uid of ['c', 'admin']) {
    const outside = await call(uid, 'thread', fromB);
    assert.deepEqual(outside.entries, []);
    assert.notEqual(outside.id, initial.id);
    await assert.rejects(call(uid, 'read', { ...fromB, ids: [first.id] }), { status: 409 });
    assert.ok(!(await call(uid, 'inbox')).threads.some((row) => row.id === initial.id));
  }
  await assert.rejects(call('a', 'read', { ...fromA, ids: [first.id] }), { status: 409 });
  await assert.rejects(call('b', 'read', { ...fromB, ids: [first.id, reply.id] }), { status: 409 });
  await assert.rejects(call('b', 'read', { ...fromB, ids: [first.id, first.id] }), { status: 400 });
  const ack = () => call('b', 'read', { ...fromB, ids: [first.id] });
  const [one, two] = await Promise.all([ack(), ack()]);
  assert.equal(one.read + two.read, 1);
  assert.equal((await signal('b')).unread, 1);
  const { entries } = await call('a', 'thread', fromA);
  assert.ok(entries[0].readAt > 0);
  assert.equal(entries.find((row) => row.id === second.id).readAt, null);
  assert.equal((await post('a', 'b', 'trials', first.text, key)).entry.readAt, entries[0].readAt);
  await call('b', 'read', { ...fromB, ids: [second.id] });
  assert.equal((await signal('b')).unread, 0);
  assert.equal((await signal('a')).unread, 1);
});

test('mutual block spans projects, removal closes sending, histories remain private', async () => {
  await seed('one', 'dee', 'em');
  await seed('two', 'dee', 'em');
  const args = { project: 'one', peer: 'em' };
  await post('dee', 'em', 'one', 'Hello');
  await call('em', 'block', { project: 'one', peer: 'dee', blocked: true });
  assert.equal((await call('dee', 'thread', args)).allowed, false);
  assert.equal((await call('dee', 'thread', args)).blocked, false);
  await call('dee', 'block', { ...args, blocked: false });
  await assert.rejects(post('dee', 'em', 'two', 'Blocked'), { status: 409 });
  await assert.rejects(post('em', 'dee', 'one', 'Blocked'), { status: 409 });
  await call('em', 'block', { project: 'one', peer: 'dee', blocked: false });
  await post('em', 'dee', 'one', 'Hi');
  await application('one', 'em').update({ revokedAt: new Date() });
  await assert.rejects(post('dee', 'em', 'one', 'Revoked'), { status: 409 });
  await assert.rejects(post('em', 'dee', 'one', 'Revoked'), { status: 409 });
  const past = await call('dee', 'thread', args);
  assert.equal(past.allowed, false);
  assert.equal(past.entries.length, 2);
  await db.doc('projects/one').delete();
  assert.equal((await call('em', 'thread', { project: 'one', peer: 'dee' })).entries.length, 2);
  assert.equal((await call('dee', 'thread', { project: 'two', peer: 'em' })).entries.length, 0);
});

test('pagination is stable with identical timestamps and limits are enforced across projects', async () => {
  const members = Array.from({ length: 44 }, (_, i) => 'member' + i);
  await seed('many', 'writer', ...members);
  await seed('other', 'writer', members[0]);
  const first = await call('writer', 'contacts', { project: 'many' });
  const next = await call('writer', 'contacts', { project: 'many', after: first.next });
  assert.equal(next.next, null);
  assert.equal(new Set([...first.people, ...next.people].map((p) => p.id)).size, members.length + 1);
  const args = { project: 'many', peer: members[0] };
  for (let i = 0; i < 30; i++) await post('writer', args.peer, args.project, 'Line ' + i);
  await assert.rejects(post('writer', args.peer, 'other', 'Limit'), { status: 429 });
  now += 60001;
  for (let i = 30; i < 42; i++) await post('writer', args.peer, args.project, 'Line ' + i);
  const newest = await call('writer', 'thread', args);
  assert.equal(newest.entries.length, 40);
  assert.equal(newest.before, 3);
  const earlier = await call('writer', 'thread', { ...args, before: newest.before });
  assert.deepEqual(
    earlier.entries.map((row) => row.seq),
    [1, 2],
  );
  assert.equal(earlier.before, null);
});

test('only the inbox owner can page their conversations and missing accounts are unavailable', async () => {
  const members = Array.from({ length: 42 }, (_, i) => 'caller' + i);
  await seed('inbox', 'recipient', 'observer', ...members);
  for (const member of members) await post(member, 'recipient', 'inbox', 'Hello');
  const first = await call('recipient', 'inbox');
  assert.equal(first.threads.length, 40);
  assert.ok(first.next);
  const next = await call('recipient', 'inbox', { after: first.next });
  assert.equal(next.next, null);
  assert.equal(new Set([...first.threads, ...next.threads].map((row) => row.peer)).size, 42);
  await assert.rejects(call('observer', 'inbox', { after: first.next }), { status: 409 });
  await db.doc('profiles/caller1').delete();
  await assert.rejects(call('observer', 'thread', { project: 'inbox', peer: 'caller1' }), { status: 409 });
  const past = await call('recipient', 'thread', { project: 'inbox', peer: 'caller1' });
  assert.equal(past.allowed, false);
  assert.equal(past.entries.length, 1);
});

test('messages route enforces authentication, no-store, explicit origin and no activity logging', async (t) => {
  await seed('route', 'api');
  const logs = [];
  const http = server(
    async (token) => {
      assert.equal(token, 'fixture');
      return user('api');
    },
    null,
    null,
    null,
    null,
    { messaging: run, activity: { service: (...args) => logs.push(args) } },
  );
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
  t.after(() => http.close());
  const get = (headers = {}) =>
    fetch('http://127.0.0.1:' + http.address().port + '/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ action: 'inbox' }),
    });
  assert.equal((await get()).status, 401);
  assert.equal((await get({ Authorization: 'Bearer fixture', origin: 'https://example.test' })).status, 403);
  const result = await get({ Authorization: 'Bearer fixture', origin: 'https://dermlab.ai' });
  assert.equal(result.status, 200);
  assert.match(result.headers.get('cache-control'), /no-store/);
  assert.deepEqual(await result.json(), { threads: [], next: null });
  assert.deepEqual(logs, []);
});
