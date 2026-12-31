import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { Webhook } from 'svix';
import { mailEvents, webhookSecret } from './mail-events.mjs';
import { server } from './server.mjs';
import { activity, activityDevice } from './activity.mjs';

assert.ok(
  process.env.FIRESTORE_EMULATOR_HOST?.startsWith('127.0.0.1:') ||
    process.env.FIRESTORE_EMULATOR_HOST?.startsWith('localhost:'),
);
const app = initializeApp({ projectId: 'demo-dermlab-events' });
const db = getFirestore(app);
after(() => deleteApp(app));

async function serve(t, user) {
  const secret = 'whsec_' + randomBytes(32).toString('base64');
  const signer = new Webhook(secret);
  const verify = webhookSecret({ getAccessToken: async () => ({ access_token: 'test' }) }, async (url) => {
    assert.ok(url.endsWith('dermlab-mail-events/versions/latest:access'));
    return { ok: true, json: async () => ({ payload: { data: Buffer.from(secret).toString('base64') } }) };
  });
  const http = server(
    async (token) => {
      if (token !== 'verified') throw Error();
      return user;
    },
    null,
    null,
    null,
    null,
    { mailEvents: mailEvents(db, verify), activity: activity(db) },
  );
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
  t.after(() => http.close());
  const post = async (path, body, headers = {}) =>
    (
      await fetch('http://127.0.0.1:' + http.address().port + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body,
      })
    ).status;
  const send = (payload, id = 'msg_' + randomUUID(), tamper = false, date = new Date()) => {
    const body = JSON.stringify(payload);
    const headers = {
      'svix-id': id,
      'svix-timestamp': String(Math.floor(date.getTime() / 1000)),
      'svix-signature': signer.sign(id, date, body),
    };
    return post('/mail-events', body + (tamper ? ' ' : ''), headers);
  };
  return { post, send };
}

test('signed delivery events are private, idempotent, order independent and linked to the send', async (t) => {
  const { send, post } = await serve(t);
  const id = randomBytes(32).toString('hex');
  const doc = db.doc('emailLog/' + id);
  const email_id = randomUUID();
  const at = Date.now();
  const recipient = 'approved@example.test';
  const data = {
    from: 'DermLab <notifications@dermlab.ai>',
    to: [recipient],
    subject: 'Welcome',
    email_id,
    tags: { dermlab_id: id },
    raw: 'do not save',
  };
  const event = (status, offset = 0) => ({
    type: 'email.' + status,
    created_at: new Date(at + offset).toISOString(),
    data,
  });
  await doc.create({ kind: 'approval', subject: data.subject, recipient });
  assert.equal(await post('/mail-events', '{}'), 401);
  assert.equal(await send(event('delivered'), undefined, true), 401);
  assert.equal(await send(event('delivered'), undefined, false, new Date(at - 400000)), 401);
  assert.equal(await send(event('opened')), 204);
  assert.equal((await doc.get()).data().deliveryStatus, undefined);
  const key = 'msg_' + randomUUID();
  for (let i = 0; i < 2; i++) assert.equal(await send(event('delivered'), key), 204);
  assert.equal(await send(event('sent', -1000)), 204);
  const record = (await doc.get()).data();
  assert.equal(record.providerId, email_id);
  assert.equal(record.deliveryStatus, 'delivered');
  assert.equal(record.needsAttention, false);
  assert.equal((await doc.collection('events').get()).size, 2);
  assert.equal(await send(event('complained', 1000)), 204);
  assert.equal((await doc.get()).data().needsAttention, true);
  assert.doesNotMatch(JSON.stringify((await doc.get()).data()), /do not save/);
});

test('only a changed, verified nudge delivery wakes its sender without changing unread counts', async t=>{
  const {send}=await serve(t);
  const signal=db.doc('messageSignals/nudger');
  await signal.set({version:3,unread:5});
  const id=randomBytes(32).toString('hex');
  const email_id=randomUUID();
  await db.doc('emailLog/'+id).create({kind:'message-nudge',requestedBy:'nudger',providerId:email_id});
  const event={type:'email.delivered',created_at:new Date().toISOString(),data:{
    from:'DermLab <notifications@dermlab.ai>',email_id,tags:{dermlab_id:id,requestedBy:'other'},
  }};
  assert.equal(await send(event,undefined,true),401);
  assert.equal(await send(event),204);
  assert.equal(await send(event),204);
  assert.equal(await send({...event,type:'email.sent'}),204);
  assert.deepEqual((await signal.get()).data(),{version:4,unread:5});
  assert.equal((await db.doc('messageSignals/other').get()).exists,false);
});

for (const kind of ['batch-announcement', 'rejection', 'member-email'])
test('early delivery notifications attach to the ' + kind + ' receipt before the provider response arrives', async t => {
  const {send}=await serve(t);
  const id=randomBytes(32).toString('hex');
  const email_id=randomUUID();
  const doc=db.doc('emailLog/'+id);
  const recipient='one@example.test';
  const subject=kind==='rejection'?'An update on your DermLab application':'New photos for Derm1M Review';
  await doc.create({kind,recipient,subject});
  const event={type:'email.delivered',created_at:new Date().toISOString(),data:{
    from:'DermLab <notifications@dermlab.ai>',to:[recipient],subject,email_id,tags:{dermlab_id:id},
  }};
  assert.equal(await send(event),204);
  const receipt=(await doc.get()).data();
  assert.equal(receipt.providerId,email_id);
  assert.equal(receipt.deliveryStatus,'delivered');
  assert.equal((await db.doc('emailLog/resend-'+email_id).get()).exists,false);
});

test('direct provider sends can be found by receipt and bounce reason without storing raw details', async (t) => {
  const { send } = await serve(t);
  const email_id = randomUUID();
  const data = {
    from: 'notifications@dermlab.ai',
    to: ['a@example.test'],
    email_id,
    bounce: { type: 'Permanent', subType: 'Suppressed', message: 'provider details' },
  };
  const date = new Date().toISOString();
  assert.equal(await send({ type: 'email.bounced', created_at: date, data }), 204);
  const entry = (await db.doc('emailLog/resend-' + email_id).get()).data();
  assert.equal(entry.deliveryStatus, 'bounced');
  assert.equal(entry.bounceType, 'Permanent');
  assert.doesNotMatch(JSON.stringify(entry), /provider details/);
});

test('device estimates distinguish phones from computers without treating all Linux or Apple clients alike', () => {
  for (const [ua, expected] of [
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Mobile/15E148 Safari/604.1', 'iphone'],
    ['Mozilla/5.0 (Linux; Android 10; K) Chrome/131.0.0.0 Mobile Safari/537.36', 'android'],
    ['Mozilla/5.0 (Linux; Android 12; Tablet)', 'android'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'computer'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15', 'computer'],
    ['Mozilla/5.0 (X11; CrOS x86_64 15000.0.0)', 'computer'],
    ['Mozilla/5.0 (X11; Linux x86_64)', 'computer'],
    ['Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X)', 'other'],
    ['Mozilla/5.0 (iPod touch; CPU iPhone OS 15 like Mac OS X)', 'other'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X) Mobile/15E148 Safari', 'other'],
    ['Mozilla/5.0 (Windows Phone 10.0; Android 6.0)', 'other'],
    ['unrecognized', 'other'], ['', 'other'],
  ]) assert.equal(activityDevice({'user-agent':ua}),expected);
  assert.equal(activityDevice({}), 'other');
  assert.equal(activityDevice({'sec-ch-ua-platform':'"Android"','user-agent':'Mozilla/5.0 (X11; Linux)'}), 'android');
  assert.equal(activityDevice({'sec-ch-ua-platform':'"macOS"'}), 'computer');
  assert.equal(activityDevice({'sec-ch-ua-platform':'"iOS"'}), 'other');
});

test('each activity uses its own request device without storing headers or changing verified claims', async t => {
  const user=Object.freeze({uid:randomUUID(), auth_time:Math.floor(Date.now()/1000), activityDevice:'untrusted'});
  const {post}=await serve(t,user);
  const call=(action,agent)=>post('/activity',JSON.stringify({action}),
    {Authorization:'Bearer verified', 'User-Agent':'Mozilla/5.0 ('+agent+') example-private-123'});
  assert.equal(await call('session','iPhone'),204);
  assert.deepEqual(await Promise.all([
    call('session','X11; Linux x86_64'),call('directory','Linux; Android 13'),call('admin','iPad'),
  ]),[204,204,204]);
  const rows=(await db.collection('activityLog').where('uid','==',user.uid).get()).docs.map(d=>d.data());
  assert.deepEqual(rows.map(r=>r.action+' '+r.device).sort(),[
    'admin other','directory android','session computer','session iphone','signIn iphone',
  ]);
  assert.doesNotMatch(JSON.stringify(rows),/Mozilla|example-private|untrusted|x86|Android 13|iPad/);
  assert.equal(user.activityDevice,'untrusted');
});

test('verified login is counted once across restored sessions and browsers cannot forge service activity', async (t) => {
  const user = { uid: randomUUID(), auth_time: Math.floor(Date.now() / 1000), email: 'private@example.test' };
  const { post } = await serve(t, user);
  const call = (input) => post('/activity', JSON.stringify(input), { Authorization: 'Bearer verified' });
  assert.equal(await post('/activity', '{}'), 401);
  for (const invalid of [
    { action: 'signIn' },
    { action: 'vote' },
    { action: 'session', uid: 'x' },
    { action: 'session', device: 'iphone' },
    { action: 'session', activityDevice: 'iphone' },
    { action: 'project', project: '/?secret' },
    { action: 'session', text: 'comment' },
  ])
    assert.equal(await call(invalid), 400);
  assert.equal(await call({ action: 'session' }), 204);
  assert.equal(await call({ action: 'session' }), 204);
  assert.equal(await call({ action: 'project', project: 'study' }), 204);
  const actions = async () =>
    (await db.collection('activityLog').where('uid', '==', user.uid).get()).docs.map((d) => d.data());
  assert.equal((await actions()).filter((x) => x.action === 'signIn').length, 1);
  user.auth_time -= 3600;
  await call({ action: 'session' });
  assert.equal((await actions()).filter((x) => x.action === 'signIn').length, 1);
  user.auth_time += 3599;
  await call({ action: 'session' });
  assert.equal((await actions()).filter((x) => x.action === 'signIn').length, 2);
  assert.doesNotMatch(JSON.stringify(await actions()), /private@example/);
});
test('guest previews only accept website origins without credentials and never call the private handler', async (t) => {
  let requests = 0;
  const http = server(
    async () => assert.fail(),
    async () => assert.fail(),
    null,
    null,
    null,
    {
      leaderboardPreview: async () => {
        requests++;
        return { leaderboard: null };
      },
    },
  );
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
  t.after(() => http.close());
  const url = 'http://127.0.0.1:' + http.address().port + '/leaderboard-preview';
  const Origin = 'https://dermlab.ai';
  for (const [headers, status] of [
    [{}, 403],
    [{ Origin: 'https://example.org' }, 403],
    [{ Origin, Authorization: 'Bearer fake' }, 403],
    [{ Origin }, 200],
  ]) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: '{}',
    });
    assert.equal(res.status, status);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
  }
  assert.equal(requests, 1);
});
