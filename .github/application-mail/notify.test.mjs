import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { getApps, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { applicationReceipt } from './index.mjs';
import { notify, sendReceipt } from './notify.mjs';

assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(localhost|127\.0\.0\.1):\d+$/);
const db = getFirestore();
after(async () => { await db.terminate(); await Promise.all(getApps().map(deleteApp)); });

async function fixture() {
  const uid = randomUUID(), project = randomUUID();
  const study = db.collection('projects').doc(project);
  const ref = study.collection('applications').doc(uid);
  await study.set({ status:'active', privacy:'private', name:'Private project' });
  const inbox = new Map();
  const user = {uid, emailVerified:true, email:'verified@example.test'};
  const deps = {
    lookup: async id => { assert.equal(id,uid); return user; },
    send: async (key, payload) => {
      if (inbox.has(key)) assert.deepEqual(inbox.get(key),payload);
      inbox.set(key,payload);
    },
  };
  async function write(status, attempt=1) {
    const before = await ref.get();
    if (!status) await ref.delete();
    else await ref.set({status,attempt,answers:['secret answer'],email:'old@example.test',
      qualification: {email:'institution@example.test'}});
    return { data:{ before, after:await ref.get() }, params:{uid,project} };
  }
  return {write, user, inbox, deps, study};
}

test('trigger only handles application writes, with no public route', () => {
  const e=applicationReceipt.__endpoint;
  assert.equal(e.eventTrigger.eventFilterPathPatterns.document,'projects/{project}/applications/{uid}');
  assert.equal(e.eventTrigger.retry,true);
  assert.equal(e.httpsTrigger, undefined);
  assert.equal(e.secretEnvironmentVariables[0].key,'DERMLAB_APPLICATION_SENDER');
});

test('idempotent submission and approval go to the current verified login only', async () => {
  const { write, deps, inbox, user } = await fixture();
  const submitted = await write('pending');
  await Promise.all([notify(submitted, deps), notify(submitted, deps)]);
  assert.equal(inbox.size,1);
  const accepted = await write('accepted');
  assert.equal(await notify(submitted,deps),'superseded');
  assert.equal(await notify(accepted,deps),'sent');
  assert.equal(inbox.size,2);
  const [one,two] = [...inbox.values()];
  assert.match(one.subject,/received/);
  assert.match(two.subject,/approved/);
  for (const message of inbox.values()) {
    assert.deepEqual(message.to,[user.email]);
    assert.match(message.text,/https:\/\/dermlab\.ai\/account\/#home/);
    assert.doesNotMatch(JSON.stringify(message),/old@|institution@|Private project|secret answer/);
    assert.ok(!JSON.stringify(message).includes(user.uid));
  }
  await write('revoked');
  assert.equal(await notify(accepted,deps),'superseded');
});

test('reapplications have independent keys, other edits and deletes never send', async () => {
  const { write, deps, inbox } = await fixture();
  for (const [status,attempt,expected] of [
    ['pending',1,'sent'],['pending',1,'ignored'],['rejected',1,'ignored'],['pending',2,'sent'],
    ['pending',3,'sent'],['accepted',3,'sent'],['accepted',3,'ignored'],['revoked',3,'ignored'],[null,3,'ignored'],
  ]) assert.equal(await notify(await write(status,attempt),deps),expected);
  assert.equal(inbox.size,4);
});

test('disabled, deleted, mismatched or unverified users and stale applications cannot receive messages', async () => {
  const { write, user, deps, inbox, study } = await fixture();
  const event = await write('pending');
  for (const invalid of [{emailVerified:false},{disabled:true},{uid:'someone-else'},{email:'one@a.co,two@b.co'}]) {
    assert.equal(await notify(event,{...deps,lookup:async()=>({...user,...invalid})}),'unavailable');
  }
  assert.equal(await notify(event,{...deps,lookup:async()=>{throw {code:'auth/user-not-found'}}}),'unavailable');
  assert.equal(await notify(event,{...deps,now:()=>Date.now()+24*3600000}),'expired');
  await study.update({status:'archived'});
  assert.equal(await notify(event,deps),'superseded');
  assert.equal(inbox.size,0);
});

test('delivery retries use the same key, reject redirects and redact failed responses', async () => {
  const { write, deps } = await fixture();
  const event = await write('pending');
  const keys = [];
  const transport = async (url,options) => {
    assert.equal(url,'https://api.resend.com/emails');
    assert.equal(options.redirect,'error');
    assert.equal(options.headers.Authorization,'Bearer fixture');
    assert.deepEqual(JSON.parse(options.body).to,['verified@example.test']);
    keys.push(options.headers['Idempotency-Key']);
    return keys.length===1 ? new Response('private details',{status:503}) : Response.json({id:'fixture'});
  };
  deps.send = (id,message)=>sendReceipt('fixture',id,message,transport);
  await assert.rejects(notify(event,deps),{message:'Email delivery request failed'});
  await notify(event,deps);
  assert.equal(keys.length,2);
  assert.equal(keys[0],keys[1]);
  assert.match(keys[0],/^application\/[a-f0-9]{64}$/);
});
