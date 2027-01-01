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
    { id: 'ben', firstName: 'ben', lastName: 'Private', admin: false },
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
  assert.equal(first.readAt, undefined);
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
  assert.ok(initial.entries.every((row) => !Object.hasOwn(row,'readAt')));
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
  const originalSignal=await signal('a');
  const [one, two] = await Promise.all([ack(), ack()]);
  assert.equal(one.read + two.read, 1);
  assert.equal((await signal('b')).unread, 1);
  const { entries } = await call('a', 'thread', fromA);
  assert.deepEqual(await signal('a'),originalSignal);
  assert.deepEqual(entries[0],first);
  assert.equal(entries.find((row) => row.id === second.id).readAt, undefined);
  assert.deepEqual((await post('a', 'b', 'trials', first.text, key)).entry,first);
  assert.equal((await call('b','thread',fromB)).entries[0].seen,true);
  await call('b', 'read', { ...fromB, ids: [second.id] });
  assert.equal((await signal('b')).unread, 0);
  assert.equal((await signal('a')).unread, 1);
});

test('hearts are scoped to a conversation, retry-safe, and separate from unread counts and receipts', async () => {
  const project = 'hearts';
  await seed(project, 'heartA', 'heartB', 'heartC');
  const {entry} = await post('heartA','heartB',project,'Hello');
  const request = {project, peer:'heartA', entry:entry.id, active:true};
  const react = (overrides={}) => call('heartB','heart',{...request,...overrides});
  const thread = () => call('heartA','thread',{project,peer:'heartB'});
  assert.equal((await thread()).canHeart,true);
  for (const bad of [{peer:'../other'}, {uid:'heartA'}, {active:'true'}, {entry:'../bad'}, {count:99}])
    await assert.rejects(react(bad),{status:400});
  await assert.rejects(call('heartC','heart',request),{status:409});
  await assert.rejects(react({entry:'f'.repeat(64)}),{status:409});
  assert.deepEqual(await react({active:false}),{changed:false,hearts:{count:0,mine:false,version:0}});
  const results = await Promise.all([react(), react()]);
  assert.equal(results.filter(r=>r.changed).length,1);
  for (const result of results) assert.deepEqual(result.hearts,{count:1,mine:true,version:1});
  assert.deepEqual(await signal('heartA'),{unread:0,version:2});
  assert.deepEqual(await signal('heartB'),{unread:1,version:2});
  const received = (await thread()).entries[0];
  assert.deepEqual(received.hearts,{count:1,mine:false,version:1});
  assert.equal(received.readAt,undefined);
  assert.equal((await call('heartB','thread',{project,peer:'heartA'})).entries[0].seen,false);
  assert.equal((await call('heartB','inbox')).threads[0].preview,'Hello');
  assert.deepEqual((await react({active:false})).hearts,{count:0,mine:false,version:2});
  await db.doc('messageHeartLimits/heartB').set({times:Array(30).fill(now)});
  await assert.rejects(react(),{status:429});
  await post('heartB','heartA',project,'Still able to send');
  await call('heartA','block',{project,peer:'heartB',blocked:true});
  assert.equal((await thread()).canHeart,false);
  await assert.rejects(react(),{status:409});
  await call('heartA','block',{project,peer:'heartB',blocked:false});
  await application(project,'heartA').update({revokedAt:new Date()});
  await assert.rejects(react(),{status:409});
});

test('group hearts combine concurrent reactions without sharing identities or crossing access boundaries',async()=>{
  const project='group-hearts';
  const members=['reactOne','reactTwo'];
  await seed(project,...members,'reactOutside');
  const {id,entry}=await call('admin','createGroup',{project,members,title:'Team',text:'Welcome',requestId:randomUUID()});
  const react=(uid,active=true)=>call(uid,'heartGroup',{project,id,entry:entry.id,active});
  const inspect=()=>call('admin','groupThread',{project,id});
  await assert.rejects(react('reactOutside'),{status:403});
  await assert.rejects(call('reactOne','heartGroup',{project,id,entry:entry.id,active:1}),{status:400});
  await Promise.all(members.map(uid=>react(uid)));
  const group=await inspect();
  assert.equal(group.canHeart,true);
  assert.deepEqual(group.entries[0].hearts,{count:2,mine:false,version:2});
  assert.equal(group.entries[0].readCount,0);
  assert.equal((await signal('reactOne')).unread,1);
  assert.deepEqual((await react('reactOne',false)).hearts,{count:1,mine:false,version:3});
  await post('reactOne','reactTwo',project,'Hi');
  await call('reactOne','block',{project,peer:'reactTwo',blocked:true});
  await assert.rejects(react('reactTwo',false),{status:409});
  await call('reactOne','leaveGroup',{project,id});
  await assert.rejects(react('reactOne'),{status:403});
  await application(project,'reactTwo').update({revokedAt:new Date()});
  await assert.rejects(react('reactTwo',false),{status:403});
  assert.equal((await inspect()).entries[0].hearts.count,1);
});

test('only a current admin sender receives read timestamps on thread loads and retries',async()=>{
  const project='admin-reads';
  await seed(project,'manager','reader');
  const grant=db.doc('projectAdmins/manager');
  await grant.set({createdAt:new Date()});
  const key=randomUUID();
  const send=()=>post('manager','reader',project,'Hello',key);
  const {entry}=await send();
  const inspect=()=>call('manager','thread',{peer:'reader',project});
  await call('reader','read',{peer:'manager',project,ids:[entry.id]});
  const page=await inspect();
  assert.equal(page.canSeeReceipts,true);
  assert.ok(page.entries[0].readAt>0);
  assert.deepEqual((await send()).entry,page.entries[0]);
  await grant.delete();
  assert.equal((await inspect()).canSeeReceipts,undefined);
  assert.equal((await inspect()).entries[0].readAt,undefined);
  assert.equal((await send()).entry.readAt,undefined);
});

test('only the current operator can preview their own outgoing receipts across message types', async () => {
  const project = 'operator-receipts', owner = 'receiptOperator', peer = 'receiptPeer';
  const admin = db.doc('projectAdmins/' + owner);
  await seed(project, owner, peer, 'receiptOther');
  await admin.set({createdAt:new Date()});
  const {entry} = await post(owner, peer, project, 'Direct');
  const {id,entry:group} = await call(owner, 'createGroup', {project, members:[peer,'receiptOther'],
    title:'Conversation', text:'Group', requestId:randomUUID()});
  const draft = {project, group:'members', text:'News', requestId:randomUUID()};
  const {confirm} = await call(owner,'previewAnnouncement',draft);
  const notice = await call(owner,'sendAnnouncement',{...draft,confirm});
  const receipts = async () => {
    const {threads} = await call(owner,'inbox');
    return threads.sort((a,b) => a.preview.localeCompare(b.preview)).map(row=>row.receipt);
  };
  assert.deepEqual(await receipts(),[undefined,undefined,undefined]);
  await admin.update({canBrowseSiteMembers:true});
  assert.deepEqual(await receipts(),[{readAt:null},{readCount:0},{readCount:0,total:2}]);
  await call(peer,'read',{project,peer:owner,ids:[entry.id]});
  await call(peer,'readGroup',{project,id,ids:[group.id]});
  const prev = await signal(owner);
  await call(peer,'readAnnouncement',{project,id:notice.id});
  await call(peer,'readAnnouncement',{project,id:notice.id});
  assert.deepEqual(await signal(owner),{unread:prev.unread,version:prev.version+1});
  const at = (await call(owner,'thread',{project,peer})).entries[0].readAt;
  assert.ok(at>0);
  assert.deepEqual(await receipts(),[{readAt:at},{readCount:1},{readCount:1,total:2}]);
  assert.ok((await call(peer,'inbox')).threads.every(row=>row.receipt===undefined));
  await assert.rejects(call(peer,'inbox',{canPreviewReceipts:true}),{status:400});
  await call(peer,'block',{project,peer:owner,blocked:true});
  assert.equal((await receipts())[0],undefined);
  await call(peer,'block',{project,peer:owner,blocked:false});
  await post(peer,owner,project,'New reply');
  assert.ok((await call(owner,'inbox')).threads.find(row=>row.peer===peer).receipt===undefined);
  await post(owner,peer,project,'Another reply');
  await application(project,peer).update({revokedAt:new Date()});
  assert.equal((await receipts())[0],undefined);
  await db.doc('projects/'+project).update({status:'archived'});
  assert.deepEqual(await receipts(),[undefined,undefined,undefined]);
  await admin.delete();
});

test('direct receipt and heart names require current operator access and a matching message',async()=>{
  const project = 'direct-people', owner = 'ownerD', peer = 'peerD';
  await seed(project,owner,peer,'thirdD');
  const admin = db.doc('projectAdmins/'+owner);
  await admin.set({canBrowseSiteMembers:true});
  const {entry} = await post(owner,peer,project,'Hello');
  const reply = await post(peer,owner,project,'Reply');
  const args = {project,peer,entry:entry.id,kind:'read'};
  const details = (change={})=>call(owner,'messagePeople',{...args,...change});
  assert.equal((await call(owner,'thread',{project,peer})).canSeeMessagePeople,true);
  assert.deepEqual(await details(),{people:[]});
  await assert.rejects(details({entry:reply.entry.id}),{status:403});
  await assert.rejects(details({entry:'../invalid'}),{status:400});
  await assert.rejects(details({kind:'all'}),{status:400});
  await assert.rejects(details({uid:peer}),{status:400});
  await assert.rejects(details({peer:'thirdD'}),{status:403});
  await call(peer,'read',{project,peer:owner,ids:[entry.id]});
  await call(peer,'heart',{project,peer:owner,entry:entry.id,active:true});
  await call(owner,'heart',{project,peer,entry:entry.id,active:true});
  assert.deepEqual(await details(),{people:['peerD Private']});
  assert.deepEqual(await details({kind:'heart'}),{people:['You','peerD Private']});
  await assert.rejects(call(peer,'messagePeople',{...args,kind:'heart',peer:owner}),{status:403});
  await call(peer,'block',{project,peer:owner,blocked:true});
  await assert.rejects(details(),{status:403});
  await call(peer,'block',{project,peer:owner,blocked:false});
  await admin.update({canBrowseSiteMembers:false});
  await assert.rejects(details({kind:'heart'}),{status:403});
  assert.equal((await call(owner,'thread',{project,peer})).canSeeMessagePeople,undefined);
  await admin.delete();
});

test('group details only return eligible names for readers of your own posts and hearts on visible posts',async()=>{
  const project='group-people', owner='ownerG', members=['zaraG','adaG','bobG','deeG'];
  await seed(project,owner,...members,'outsiderG');
  const admin=db.doc('projectAdmins/'+owner);
  await admin.set({canBrowseSiteMembers:true});
  const {id,entry}=await call(owner,'createGroup',{project,members,title:'Group',text:'Hello',requestId:randomUUID()});
  const target={project,id};
  const args={...target,entry:entry.id,kind:'read'};
  const details=(change={})=>call(owner,'groupMessagePeople',{...args,...change});
  assert.equal((await call(owner,'inbox')).threads[0].receiptEntry,entry.id);
  for(const member of members) await call(member,'readGroup',{...target,ids:[entry.id]});
  const {entry:reply}=await call(members[0],'sendGroup',{...target,text:'Hi',requestId:randomUUID()});
  await call(members[1],'heartGroup',{...target,entry:reply.id,active:true});
  await call(owner,'heartGroup',{...target,entry:reply.id,active:true});
  assert.deepEqual(await details(),{people:['adaG Private','bobG Private','deeG Private','zaraG Private'],unavailableCount:0});
  assert.deepEqual(await details({entry:reply.id,kind:'heart'}),{people:['You','adaG Private'],unavailableCount:0});
  await assert.rejects(details({entry:reply.id}),{status:403});
  await assert.rejects(details({entry:'0'.repeat(64)}),{status:409});
  await assert.rejects(call('zaraG','groupMessagePeople',{...args,kind:'heart'}),{status:403});
  await db.doc('projectAdmins/outsiderG').set({canBrowseSiteMembers:true});
  await assert.rejects(call('outsiderG','groupMessagePeople',args),{status:403});
  await call('zaraG','leaveGroup',target);
  await application(project,'deeG').update({revokedAt:new Date()});
  await post('bobG',owner,project,'DM');
  await call('bobG','block',{project,peer:owner,blocked:true});
  assert.deepEqual(await details(),{people:['adaG Private'],unavailableCount:3});
  await admin.update({canBrowseSiteMembers:false});
  await assert.rejects(details(),{status:403});
  await db.doc('projectAdmins/outsiderG').delete();
  await admin.delete();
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

test('contacts sort all approved profiles and admins before pagination and search beyond page one', async () => {
  const project = 'az';
  const members = Array.from({ length: 46 }, (_, i) => 'alphabet' + String(i).padStart(2, '0'));
  await seed(project, 'viewer', ...members);
  const batch = db.batch();
  for (const [i, id] of members.entries())
    batch.update(db.doc('profiles/' + id), {
      firstName: i === 0 ? 'Zoe' : i === 45 ? 'Áaron' : 'Taylor',
      lastName: i === 0 ? 'Díaz' : i === 45 ? 'Zhao' : i < 8 ? 'Young' : 'Adams',
    });
  await batch.commit();
  const get = (params) => call('viewer', 'contacts', { project, ...params });
  const p1 = await get();
  assert.equal(p1.people.length, 40);
  assert.deepEqual(
    p1.people.slice(0, 2).map((person) => person.id),
    ['alphabet45', 'admin'],
  );
  assert.equal(p1.next, 'alphabet01');
  const p2 = await get({ after: p1.next });
  assert.equal(p2.next, null);
  assert.deepEqual(
    [...p1.people, ...p2.people].map((p) => p.id),
    ['alphabet45', 'admin', ...members.slice(8, 45), ...members.slice(1, 8), 'alphabet00'],
  );
  const result = await get({ query: '   zoE    diaZ ' });
  assert.deepEqual(result.people, [{ id: 'alphabet00', firstName: 'Zoe', lastName: 'Díaz', admin: false }]);
  assert.equal((await get({ query: 'young' })).people.length, 7);
  assert.deepEqual((await get({ query: '@example.test' })).people, []);
  await assert.rejects(get({ query: 'x'.repeat(81) }), { status: 400 });
  await assert.rejects(get({ query: 3 }), { status: 400 });
  await assert.rejects(get({ after: 'someoneElse' }), { status: 400 });
  await application(project, 'alphabet00').update({ revokedAt: new Date() });
  assert.equal((await get({ query: 'diaz' })).people.length, 0);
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

test('nudges are explicit, admin-only, private, idempotent and checked again before delivery', async (t) => {
  const { queueNudge, deliverNudge } = await import('./nudge-mail.mjs');
  const { taskDefinition, mailWorker } = await import('./mail-worker.mjs');
  const config = db.doc('approvalMail/settings');
  await config.set({ enabled: true, messageNudgesEnabled: true });
  const api = messaging(db);
  const sender = user('admin');
  const project = 'reminder';
  await seed(project, 'target', 'member', 'later', 'blocked', 'left', 'sleep', 'independent');
  const thread = (u, peer) => api(user(u), { action: 'thread', project, peer });
  assert.equal((await thread('admin', 'target')).canNudge, true);
  assert.equal((await thread('member', 'target')).canNudge, undefined);
  const send = async (uid, peer) =>
    (
      await api(user(uid), {
        action: 'send',
        project,
        peer,
        text: 'private contents',
        requestId: randomUUID(),
      })
    ).entry.id;
  const nudge = (uid, peer, entry, extra = {}) =>
    api(user(uid), { action: 'nudge', project, peer, entry, ...extra });
  const first = await send('admin', 'target');
  const incoming = await send('target', 'admin');
  assert.equal((await db.collection('messageNudges').get()).size, 0);
  await assert.rejects(nudge('target', 'admin', incoming), { status: 403 });
  await assert.rejects(nudge('admin', 'target', incoming), { status: 409 });
  await assert.rejects(nudge('admin', 'target', first, { email: 'other@example.test' }), { status: 400 });
  await config.update({ messageNudgesEnabled: false });
  await assert.rejects(nudge('admin', 'target', first), { status: 409 });
  await config.update({ messageNudgesEnabled: true });
  for (let i = 0; i < 2; i++) assert.equal((await nudge('admin', 'target', first)).queued, true);
  const rows = await db.collection('messageNudges').get();
  assert.equal(rows.size, 1);
  assert.equal((await thread('admin', 'target')).entries[0].nudged, true);
  assert.equal((await thread('target', 'admin')).entries[0].nudged, undefined);
  const statusOf = async()=> (await thread('admin','target')).entries[0].nudgeStatus;
  assert.equal(await statusOf(),'queued');
  const again = await send('admin', 'target');
  await assert.rejects(nudge('admin', 'target', again), { status: 429 });
  const jobs = [];
  const enqueue = (id, job) => jobs.push(taskDefinition(id, job).httpRequest);
  const row = rows.docs[0];
  const workerServices = { enqueue };
  const http = mailWorker(db, workerServices);
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => http.close(resolve)));
  const postJob = async (path, headers, body = '') =>
    (await fetch('http://127.0.0.1:' + http.address().port + path, { method: 'POST', headers, body })).status;
  const creation = {
    'ce-type': 'google.cloud.firestore.document.v1.created',
    'ce-project': 'dermlab-223b5',
    'ce-database': '(default)',
    'ce-document': row.ref.path,
  };
  assert.equal(
    await postJob('/nudge-event', { ...creation, 'ce-type': 'google.cloud.firestore.document.v1.updated' }),
    400,
  );
  assert.equal(
    await postJob('/nudge-event', { ...creation, 'ce-document': 'projects/reminder/applications/target' }),
    204,
  );
  assert.equal(jobs.length, 0);
  assert.equal(await postJob('/nudge-event', creation), 204);
  assert.equal(await queueNudge(db, row.ref.path, enqueue), 'ignored');
  assert.equal(await queueNudge(db, 'projects/foo/applications/bar', enqueue), 'ignored');
  assert.equal(jobs.length, 1);
  const task = jobs[0];
  assert.ok(task.url.endsWith('/nudge-send'));
  const body = JSON.parse(Buffer.from(task.body, 'base64').toString());
  assert.deepEqual(body, { nudge: row.id });
  const delivered = [];
  const services = {
    lookup: async (uid) => ({ uid, email: uid + '@example.test', emailVerified: true }),
    submit: async (id, address, study, message) => {
      delivered.push({ id, address, message });
      return { status: 'submitted', providerId: randomUUID() };
    },
  };
  Object.assign(workerServices, services);
  const headers = { 'x-cloudtasks-queuename': 'dermlab-approvals', 'x-cloudtasks-taskname': row.id };
  assert.equal(await postJob('/nudge-send', {}, JSON.stringify(body)), 403);
  assert.equal(await postJob('/nudge-send', headers, JSON.stringify({ ...body, uid: 'someoneElse' })), 400);
  assert.equal(
    await postJob('/nudge-send', { ...headers, 'x-cloudtasks-taskname': 'other' }, JSON.stringify(body)),
    400,
  );
  assert.equal(delivered.length, 0);
  assert.equal(await postJob('/nudge-send', headers, JSON.stringify(body)), 204);
  assert.equal(await deliverNudge(db, body, services), 'ignored');
  assert.equal(delivered.length, 1);
  const { address, message } = delivered[0];
  assert.equal(address, 'target@example.test');
  assert.doesNotMatch(JSON.stringify(message), /private contents|target@example|Project reminder/);
  assert.match(message.html, /href="https:\/\/dermlab\.ai\/messages\/"/);
  assert.ok(message.text.includes('Open messages\nhttps://dermlab.ai/messages/'));
  const audit = (await db.doc('emailLog/' + row.id).get()).data();
  assert.equal(audit.kind, 'message-nudge');
  assert.equal(audit.templateId, 4);
  assert.equal(audit.actionUrl, 'https://dermlab.ai/messages/');
  assert.equal(await statusOf(),'sent');
  for (const [deliveryStatus,status] of [['delivery_delayed','delayed'],['delivered','delivered'],
    ['bounced','failed'],['suppressed','failed'],['failed','failed']]) {
    await db.doc('emailLog/'+row.id).update({deliveryStatus});
    assert.equal(await statusOf(),status);
  }
  assert.equal((await thread('target','admin')).entries[0].nudgeStatus,undefined);
  assert.doesNotMatch(JSON.stringify(await thread('admin','target')),/target@example|providerId|nudgeId|deliveryStatus/);
  const read = (uid, entry) => api(user(uid), { action: 'read', project, peer: 'admin', ids: [entry] });
  const readFirst = await send('admin', 'member');
  await read('member', readFirst);
  await assert.rejects(nudge('admin', 'member', readFirst), { status: 409 });
  for (const peer of ['later', 'blocked', 'left', 'sleep', 'independent']) {
    const entry = await send('admin', peer);
    await nudge('admin', peer, entry);
    const event = (await db.collection('messageNudges').where('entry', '==', entry).get()).docs[0];
    if (peer === 'later') await read(peer, entry);
    if (peer === 'blocked') await api(user(peer), { action: 'block', project, peer: 'admin', blocked: true });
    if (peer === 'left') await application(project, peer).update({ status: 'revoked' });
    if (peer === 'sleep') await event.ref.update({ queuedAt: new Date(0) });
    if (peer === 'independent') await db.doc('projectAdmins/' + sender.uid).delete();
    assert.equal(await deliverNudge(db, { nudge: event.id }, services), 'suppressed');
    if (peer==='later') assert.equal((await thread('admin',peer)).entries[0].nudgeStatus,'skipped');
    if (peer==='independent') assert.equal(await statusOf(),undefined);
  }
  assert.equal(delivered.length, 1);
});

test('one-way announcements require a live admin, exact recipient preview and a private inbox grant', async () => {
  const project = 'notices';
  await db.doc('projectAdmins/admin').set({ createdAt: new Date() });
  await seed(project, 'one', 'two', 'staffuser', 'pendingnotice', 'removednotice');
  await application(project, 'one').update({ 'qualification.type': 'resident' });
  await application(project, 'two').update({ 'qualification.type': 'medical' });
  await application(project, 'pendingnotice').update({ status: 'pending' });
  await application(project, 'removednotice').update({ revokedAt: new Date() });
  await db.doc('projects/notices/reviewers/staffuser').set({ createdAt: new Date() });
  await db.doc('projects/notices/reviewers/one').set({ createdAt: new Date() });
  await db.doc('projects/notices/reviewers/outsidestaff').set({ createdAt: new Date() });
  const args = { project, group:'project', text:'A private update to the project', requestId:randomUUID() };
  const preview = fields => call('admin','previewAnnouncement',{ ...args,...fields });
  assert.equal((await call('admin','inbox')).canAnnounce,true);
  assert.equal((await call('one','inbox')).canAnnounce,undefined);
  await assert.rejects(call('one','previewAnnouncement',args),{ status:403 });
  await assert.rejects(preview({group:'arbitrary'}),{ status:400 });
  await assert.rejects(preview({text:'  '}),{ status:400 });
  await assert.rejects(preview({text:'a'.repeat(1601)}),{ status:400 });
  await assert.rejects(preview({uids:['one']}),{ status:400 });
  assert.equal((await preview({group:'members'})).total,3);
  assert.equal((await preview({group:'resident'})).total,1);
  assert.equal((await preview({group:'staff'})).total,3);
  const initial = await preview();
  assert.equal(initial.total,4);
  assert.equal(await signal('one'),undefined);
  assert.equal((await call('one','inbox')).threads.length,0);
  const send = fields => call('admin','sendAnnouncement',{ ...args,confirm:initial.confirm,...fields });
  await assert.rejects(send({group:'members'}),{ status:409 });
  await assert.rejects(send({text:'Change'}),{ status:409 });
  await assert.rejects(call('one','sendAnnouncement',{...args,confirm:initial.confirm}),{ status:403 });
  await application(project,'pendingnotice').update({status:'accepted'});
  await assert.rejects(send(),{ status:409 });
  const {confirm} = await preview();
  const result = await send({confirm});
  assert.equal(result.total,5);
  assert.deepEqual(await send({confirm}),result);
  assert.equal((await signal('one')).unread,1);
  assert.equal((await signal('outsidestaff')).unread,1);
  assert.equal(await signal('removednotice'),undefined);
  const item = (await call('two','inbox')).threads[0];
  assert.equal(item.announcement,true);
  assert.equal(item.preview,'Project update');
  await db.doc('messageSignals/two/inbox/'+item.id).update({preview:'Project update · Read receipts on'});
  assert.equal((await call('two','inbox')).threads[0].preview,'Project update');
  assert.equal(item.peer,undefined);
  assert.equal(item.id,result.id);
  const target = { project, id:item.id };
  const readers = () => call('admin','announcementReaders',target);
  assert.deepEqual(await readers(),{read:0,total:5,readers:[],next:null});
  assert.equal((await call('admin','readAnnouncement',target)).read,0);
  await assert.rejects(call('two','announcementReaders',target),{status:403});
  await assert.rejects(call('removednotice','announcementReaders',target),{status:403});
  await assert.rejects(call('admin','announcementReaders',{...target,uid:'one'}),{status:400});
  await assert.rejects(call('admin','announcementReaders',{...target,project:'lab'}),{status:403});
  await assert.rejects(call('admin','announcementReaders',{...target,after:'0'.repeat(64)}),{status:400});
  const notice = await call('two','announcement',target);
  assert.equal(notice.allowed,false);
  assert.equal(notice.receipts,undefined);
  assert.equal(notice.entries[0].text,args.text);
  assert.doesNotMatch(JSON.stringify(notice),/staffuser|outsidestaff|pendingnotice|sender|confirm/);
  await assert.rejects(call('removednotice','announcement',target),{status:403});
  await assert.rejects(call('removednotice','readAnnouncement',target),{status:403});
  await assert.rejects(call('two','send',{...target,requestId:randomUUID(),text:'No reply'}),{status:400});
  await assert.rejects(call('two','nudge',{project,peer:'one',entry:item.id}),{status:403});
  assert.equal((await readers()).read,0, 'loading the inbox and fetching the body do not mark it read');
  const ack=()=>call('two','readAnnouncement',target);
  const seen=await Promise.all([ack(),ack()]);
  assert.equal(seen[0].read+seen[1].read,1);
  const first=await readers();
  assert.equal(first.read,1);
  const receipt=(await db.doc('messageSignals/two/inbox/'+item.id).get()).get('readAt').toMillis();
  assert.deepEqual(first.readers,[{name:'two Private',readAt:receipt}]);
  assert.deepEqual((await call('admin','announcement',target)).receipts,{read:1,total:5});
  assert.equal((await call('two','readAnnouncement',target)).read,0);
  assert.equal((await signal('two')).unread,0);
  await application(project,'two').update({revokedAt:new Date()});
  assert.doesNotMatch(JSON.stringify(await call('two','announcement',target)),/A private update/);
  assert.equal((await call('admin','announcement',target)).entries[0].mine,true);
  await application(project,'pendingnotice').update({revokedAt:new Date()});
  assert.equal((await call('pendingnotice','readAnnouncement',target)).read,0);
  assert.equal((await signal('pendingnotice')).unread,0);
  assert.deepEqual(await readers(),first);
  await db.doc('projectAdmins/staffuser').set({createdAt:new Date()});
  await assert.rejects(call('staffuser','announcementReaders',target),{status:403});
  await db.doc('projectAdmins/admin').delete();
  await assert.rejects(readers(),{status:403});
  assert.equal((await call('admin','announcement',target)).receipts,undefined);
});

test('reader pages are private, newest first, and preserve ties without exposing profile or inbox IDs',async()=>{
  const project='reading', sender='author';
  await seed(project,sender);
  await db.doc('projectAdmins/'+sender).set({createdAt:new Date()});
  const target={project,id:'e'.repeat(64)};
  const ref=db.doc('projects/'+project+'/projectAnnouncements/'+target.id);
  const batch=db.batch();
  batch.set(db.doc('messageSignals/'+sender+'/inbox/'+target.id),{project,announcement:true,mine:true,unread:0});
  batch.set(ref,{sender,group:'members',total:45});
  for(let i=0;i<43;i++){
    const uid='private-user-'+i;
    batch.set(ref.collection('readers').doc(String(i).padStart(64,'0')),{uid,readAt:new Date(3000+Math.floor(i/3))});
    batch.set(db.doc('profiles/'+uid),{firstName:'Reader',lastName:String(i),email:'private@example.test'});
  }
  await batch.commit();
  const page=after=>call(sender,'announcementReaders',{...target,after});
  const top=await page();
  assert.equal(top.read,43);
  assert.equal(top.total,45);
  assert.equal(top.readers.length,40);
  assert.equal(top.readers[0].name,'Reader 42');
  assert.ok(top.next);
  const last=await page(top.next);
  assert.equal(last.next,null);
  assert.equal(last.readers.length,3);
  const rows=top.readers.concat(last.readers);
  assert.equal(new Set(rows.map(r=>r.name)).size,43);
  assert.ok(rows.every((r,i)=>!i||r.readAt<=rows[i-1].readAt));
  assert.doesNotMatch(JSON.stringify([top,last]),/@|private-user|uid|email|phone/);
  await ref.parent.parent.update({status:'archived'});
  await assert.rejects(page(top.next),{status:403});
});

test('a group chat belongs to the selected project participants only, with independent receipts and retries', async () => {
  const project = 'group-chat';
  const members = ['olive', 'owen'];
  await db.doc('projectAdmins/groupfounder').set({createdAt:new Date()});
  await seed(project,'groupfounder', ...members, 'uninvited', 'pendingchat', 'otheradmin');
  await application(project, 'pendingchat').update({status:'pending'});
  await application(project, 'olive').update({qualification:{type:'resident'}});
  await db.doc('projectAdmins/otheradmin').set({createdAt:new Date()});
  const args = {project, title:'Peer review', members, text:'Hello group', requestId:randomUUID()};
  const create = (changes = {}) => call('groupfounder', 'createGroup', {...args, ...changes});
  assert.equal((await call('groupfounder','inbox')).canCreateGroup, true);
  assert.equal((await call('olive','inbox')).canCreateGroup, undefined);
  await assert.rejects(call('olive','groupContacts',{project}), {status:403});
  const options = await call('groupfounder','groupContacts',{project});
  assert.equal(options.people.find(p => p.id === 'olive').role, 'resident');
  assert.ok(!options.people.some(p => ['groupfounder','pendingchat'].includes(p.id)));
  assert.doesNotMatch(JSON.stringify(options), /phone|email|agreement|decidedAt/);
  await assert.rejects(call('uninvited','createGroup',args), {status:403});
  for (const changes of [{members:['olive']},{members:['olive','olive']},{members:['olive','groupfounder']},
    {members:['olive','../bad']},{title:' '},{title:'Hi\nthere'},{title:'t'.repeat(81)},
    {members:Array.from({length:240},(_,i)=>'p'+i)},{text:' '},{sender:'otheradmin'}])
    await assert.rejects(create(changes), {status:400});
  for (const other of ['pendingchat','stranger'])
    await assert.rejects(create({members:['olive',other]}), {status:409});
  const sent = await create();
  assert.deepEqual(await create({members:[...members].reverse()}), sent);
  await assert.rejects(create({title:'Something else'}), {status:409});
  await assert.rejects(create({members:['olive','uninvited']}), {status:409});
  const target = {project,id:sent.id};
  const inspect = uid => call(uid,'groupThread',target);
  const reply = (uid, text, requestId = randomUUID()) => call(uid,'sendGroup',{...target,text,requestId});
  const read = uid => call(uid,'readGroup',{...target,ids:[sent.entry.id]});
  for (const outsider of ['uninvited','otheradmin']) {
    await assert.rejects(inspect(outsider), {status:403});
    await assert.rejects(reply(outsider,'Hi'), {status:403});
    await assert.rejects(read(outsider), {status:403});
  }
  await assert.rejects(call('olive','groupThread',{...target,project:'staff'}), {status:403});
  await assert.rejects(call('olive','sendGroup',{...target,text:'Hi',requestId:randomUUID(),members}), {status:400});
  const box = (await call('olive','inbox')).threads[0];
  assert.equal(box.group,true);
  assert.equal(box.firstName,args.title);
  assert.equal(box.unread,1);
  assert.equal(box.size,3);
  const page = await inspect('olive');
  assert.equal(page.entries[0].author, 'groupfounder Private');
  assert.equal(page.participants.filter(p => p.me).length,1);
  assert.doesNotMatch(JSON.stringify([page,box]), /grant|decidedAt|phone|email|readBy|sender|uid|audience/);
  assert.equal((await signal('olive')).unread,1);
  assert.deepEqual(await read('olive'),{read:1});
  assert.deepEqual(await read('olive'),{read:0});
  assert.equal((await signal('olive')).unread,0);
  assert.equal((await signal('owen')).unread,1);
  assert.equal((await inspect('owen')).entries[0].seen,false);
  assert.equal((await inspect('groupfounder')).entries[0].readCount,1);
  assert.equal((await inspect('groupfounder')).canSeeReceipts,true);
  await assert.rejects(read('groupfounder'), {status:409});
  const request = randomUUID();
  const [a,b] = await Promise.all([reply('olive','One',request),reply('owen','Two')]);
  assert.deepEqual(await reply('olive','One',request), a);
  assert.deepEqual([a.entry.seq,b.entry.seq].sort(),[2,3]);
  const senderSignal=await signal('olive');
  await call('groupfounder','readGroup',{...target,ids:[a.entry.id]});
  assert.deepEqual(await signal('olive'),senderSignal);
  assert.equal((await inspect('olive')).canSeeReceipts,undefined);
  assert.equal((await inspect('olive')).entries.find(e=>e.mine).readCount,undefined);
  assert.equal((await reply('olive','One',request)).entry.readCount,undefined);
  assert.equal((await inspect('groupfounder')).entries.length,3);
  assert.equal((await signal('owen')).unread,2);
  await call('owen','leaveGroup',target);
  await call('owen','leaveGroup',target);
  assert.equal((await signal('owen')).unread,0);
  await assert.rejects(inspect('owen'), {status:403});
  await assert.rejects(reply('owen','I left'), {status:403});
  await reply('olive','Third');
  assert.equal((await call('owen','inbox')).threads.length,0);
  assert.equal((await inspect('olive')).participants.length,2);
  assert.equal((await call('olive','groupThread',{...target,before:3})).entries.length,2);
});

test('group chats honor blocks, current approvals and revoked access even after readmission', async () => {
  const project = 'group-privacy';
  const members = ['rose','rio'];
  await db.doc('projectAdmins/privatefounder').set({createdAt:new Date()});
  await seed(project,'privatefounder',...members);
  const args = {project, title:'Private title', members, text:'Private body', requestId:randomUUID()};
  await post('rose','rio',project,'DM');
  const block = blocked => call('rose','block',{project,peer:'rio',blocked});
  await block(true);
  await assert.rejects(call('privatefounder','createGroup',args), {status:409});
  await block(false);
  const {id} = await call('privatefounder','createGroup',args);
  const target = {project,id};
  const reply = uid => call(uid,'sendGroup',{...target,text:'Reply',requestId:randomUUID()});
  await block(true);
  await assert.rejects(reply('rio'), {status:409});
  await assert.rejects(reply('rose'), {status:409});
  await block(false);
  await application(project,'rio').update({revokedAt:new Date()});
  await assert.rejects(reply('rio'), {status:403});
  await application(project,'rio').update({revokedAt:null,decidedAt:new Date(123456789)});
  await assert.rejects(call('rio','groupThread',target), {status:403});
  const row = (await call('rio','inbox')).threads.find(t => t.group);
  assert.equal(row.unavailable,true);
  assert.doesNotMatch(JSON.stringify(row),/Private title|Private body/);
  await reply('rose');
  assert.ok(!(await call('rio','inbox')).threads.some(t => t.group));
  assert.equal((await signal('rio')).unread,1); // The direct message remains unread.
  assert.equal((await call('rose','groupThread',target)).participants.length,2);
  await db.doc('projects/'+project).update({status:'archived'});
  await assert.rejects(reply('rose'), {status:409});
  await assert.rejects(call('privatefounder','groupThread',target), {status:409});
});

test('a full group chat is delivered as one roster without copying its content into activity logs', async t => {
  const project = 'large-group';
  const owner = 'largeowner';
  const members = Array.from({length:239}, (_,i) => 'participant' + String(i).padStart(26, '0'));
  await seed(project,owner,...members.slice(0,120));
  await seed(project,...members.slice(120));
  await db.doc('projectAdmins/'+owner).set({createdAt:new Date()});
  const logs = [];
  const http = server(async () => user(owner), null, null, null, null, {
    messaging:run, activity:{service:(_user, ...args) => logs.push(args)},
  });
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
  t.after(() => http.close());
  const post = data => fetch('http://127.0.0.1:' + http.address().port + '/messages', {
    method:'POST', headers:{'Content-Type':'application/json',Authorization:'Bearer fixture'}, body:JSON.stringify(data),
  });
  const args = {action:'createGroup',project,members,requestId:randomUUID(),title:'Private group',text:'Private text'};
  assert.ok(JSON.stringify(args).length > 8192);
  assert.equal((await post({...args,action:'sendGroup'})).status,413);
  const response = await post(args);
  assert.equal(response.status,200);
  const {id} = await response.json();
  assert.deepEqual(logs,[['createGroup',project]]);
  assert.equal((await call(members.at(-1),'groupThread',{project,id})).participants.length,240);
  await call(members[0],'sendGroup',{project,id,text:'Reply',requestId:randomUUID()});
  assert.equal((await signal(members.at(-1))).unread,2);
  const row = (await call(members.at(-1),'inbox')).threads[0];
  assert.equal(row.preview,'Reply');
  assert.equal(row.size,240);
});

test('a profile shortcut can only look up active projects with a current site directory grant', async () => {
  await seed('profile-active','profile-peer','profile-operator','profile-member');
  await seed('profile-pending','profile-peer');
  await seed('profile-archived','profile-peer');
  await seed('profile-revoked','profile-peer');
  await application('profile-pending','profile-peer').update({status:'pending'});
  await application('profile-revoked','profile-peer').update({revokedAt:new Date()});
  await db.doc('projects/profile-archived').update({status:'archived'});
  const peer = {peer:'profile-peer'};
  const grant = db.doc('projectAdmins/profile-operator');
  await assert.rejects(call('profile-member','projects',peer),{status:403});
  await assert.rejects(call('admin','projects',peer),{status:403});
  await grant.set({canBrowseSiteMembers:true});
  try {
    for (const bad of ['profile-operator','../profile-peer','',null])
      await assert.rejects(call('profile-operator','projects',{peer:bad}),{status:400});
    assert.deepEqual(await call('profile-operator','projects',peer),
      {projects:[{id:'profile-active',name:'Project profile-active'}],next:null});
    const target = {...peer,project:'profile-active'};
    const thread = await call('profile-operator','thread',target);
    assert.equal(thread.allowed,true);
    assert.equal(thread.exists,false);
    assert.equal(await signal('profile-peer'),undefined);
    await application('profile-active','profile-peer').update({revokedAt:new Date()});
    assert.deepEqual((await call('profile-operator','projects',peer)).projects,[]);
    await assert.rejects(post('profile-operator',peer.peer,target.project,'Hello'),{status:409});
    await grant.update({canBrowseSiteMembers:false});
    await assert.rejects(call('profile-operator','projects',peer),{status:403});
  } finally {
    await grant.delete();
  }
});
