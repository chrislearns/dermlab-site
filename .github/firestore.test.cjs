const { test, before, after } = require('node:test');
const { readFileSync } = require('node:fs');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, setDoc, getDoc, getDocs, collection, deleteDoc, serverTimestamp } = require('firebase/firestore');

const assert = require('node:assert/strict');
const sdk = require('firebase/firestore');
const { updateDoc, query, limit } = sdk;
let service, admin;
let env;
const profile = () => ({
  country: 'US', state: 'MD', phone: '+12025550123',
  agreement:{version:2,acceptedAt:serverTimestamp()},
  firstName: 'Alex', lastName: 'Lee', institution: 'Lab', qualification: { type:'attending', specialty:'Dermatology', email:'a@lab.edu' }, updatedAt: serverTimestamp(),
});
const user = (uid, verified = true) => env.authenticatedContext(uid, {
  email: uid + '@example.test', email_verified: verified,
}).firestore();
const ref = (db, id) => doc(db, 'profiles', id);

before(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Run with the Firestore emulator');
  env = await initializeTestEnvironment({
    projectId: 'demo-dermlab',
    firestore: { rules: readFileSync('firestore.rules', 'utf8') },
  });
  const { projects } = await import('../account/projects.mjs');
  service = db => projects(db, sdk);
  await env.withSecurityRulesDisabled(async context => {
    const seed = context.firestore();
    await setDoc(doc(seed, 'approvalMail', 'settings'), { enabled:true, rejectionSince:new Date(1000) });
    await setDoc(doc(seed, 'projectAdmins', 'admin'), { createdAt: serverTimestamp() });
    for (const uid of ['admin','lead','reviewer','reader']) await setDoc(ref(seed,uid),profile());
  });
  admin = service(user('admin'));
});
after(async () => { if (env) await env.cleanup(); });

test('only verified owners get their own message signal and no client can access message contents', async () => {
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await setDoc(doc(db,'messageSignals/reader'), {unread:2,version:1});
    await setDoc(doc(db,'messageSignals/reader/inbox/thread'), {preview:'Private'});
    await setDoc(doc(db,'directThreads/thread/entries/id'), {text:'Private'});
    await setDoc(doc(db,'projects/lab/groupThreads/thread'), {participants:['reader']});
    await setDoc(doc(db,'projects/lab/groupThreads/thread/entries/id'), {text:'Private'});
  });
  const owner = user('reader');
  await assertSucceeds(getDoc(doc(owner,'messageSignals/reader')));
  for (const db of [user('admin'),user('reviewer'),user('reader',false),env.unauthenticatedContext().firestore(),owner]) {
    if (db !== owner) await assertFails(getDoc(doc(db,'messageSignals/reader')));
    await assertFails(getDocs(collection(db,'messageSignals')));
    await assertFails(setDoc(doc(db,'messageSignals/reader'),{unread:0}));
    for (const path of ['messageSignals/reader/inbox/thread','directThreads/thread','directThreads/thread/entries/id',
      'projects/lab/groupThreads/thread','projects/lab/groupThreads/thread/entries/id',
        'projects/project/projectAnnouncements/id','projects/project/projectAnnouncements/id/readers/key',
        'projects/project/memberFeedback/reader','projects/project/memberFeedback/reader/changes/change',
        'projects/project/memberTierAccess/reader','projects/project/memberTierAccess/reader/changes/change','announcementLimits/reader',
        'directBlocks/id','messageLimits/reader','messageHeartLimits/reader','messageNudges/id','messageNudgeLimits/reader']) {
      await assertFails(getDoc(doc(db,path)));
      await assertFails(setDoc(doc(db,path),{readAt:serverTimestamp()}));
    }
  }
});

test('verified owners can create, read and update, but cannot enumerate or delete', async () => {
  const db = user('owner');
  const own = ref(db, 'owner');
  await assertSucceeds(setDoc(own, profile()));
  await assertSucceeds(getDoc(own));
  await assertFails(updateDoc(own,{agreement:{version:2,acceptedAt:new Date(0)},updatedAt:serverTimestamp()}));
  await assertSucceeds(updateDoc(own, {institution:'New Lab',updatedAt:serverTimestamp()}));
  await assertFails(getDocs(collection(db, 'profiles')));
  await assertFails(deleteDoc(own));
});

test('anonymous, unverified and other users cannot read or write the profile', async () => {
  await assertSucceeds(setDoc(ref(user('alex'), 'alex'), profile()));
  for (const db of [env.unauthenticatedContext().firestore(), user('alex', false), user('other')]) {
    const target = ref(db, 'alex');
    await assertFails(getDoc(target));
    await assertFails(setDoc(target, profile()));
  }
});

test('physicians must select a listed specialty or enter a valid custom one, including updates',async()=>{
  const db=user('physician'), target=ref(db,'physician');
  const save=q=>setDoc(target,{...profile(),qualification:{email:'alex@lab.edu',...q}});
  for (const type of ['attending','resident']) {
    const q=type==='resident'?{type,month:5,year:2099}:{type};
    for(const fields of [{},{specialty:''},{specialty:'unknown'},{specialty:'Other'},
      {specialty:'Other',specialtyOther:'   '},{specialty:'Other',specialtyOther:'\u00a0'},
      {specialty:'Other',specialtyOther:'a'.repeat(101)},{specialty:'Other',specialtyOther:'mixed\nfield'},
      {specialty:'Dermatology',specialtyOther:'extra'}])
      await assertFails(save({...q,...fields}));
  }
  await assertFails(save({type:'medical',month:7,year:2099,specialty:'Dermatology'}));
  await assertSucceeds(save({type:'resident',month:7,year:2099,specialty:'Micrographic Dermatologic Surgery (Mohs)'}));
  const edit=qualification=>updateDoc(target,{qualification,updatedAt:serverTimestamp()});
  await assertFails(edit({type:'attending',email:'a@lab.edu'}));
  await assertSucceeds(edit({type:'attending',email:'a@lab.edu',specialty:'Other',specialtyOther:'Clinical Dermatoimmunology'}));
  await assertSucceeds(edit({type:'attending',email:'a@lab.edu',specialty:'Otolaryngology – Head and Neck Surgery'}));
});

test('phone is required on profile writes, private to the account, and excluded from applications', async () => {
  const db = user('phone-user'), target = ref(db, 'phone-user');
  const {phone, ...without} = profile();
  await assertFails(setDoc(target, without));
  for (const value of [null, 123, '12345678', '+00011234', '+44 2079460123', '+4420794601234567', '']) {
    await assertFails(setDoc(target, {...profile(), phone:value}));
  }
  await assertSucceeds(setDoc(target,{...profile(),phone:'+442079460123'}));
  await assertFails(getDoc(ref(user('admin'),'phone-user')));
  await assertFails(setDoc(target,without));
  await admin.create(projectData('phone-test'));
  await admin.update('phone-test',open);
  await service(db).apply('phone-test',identity('phone-user'));
  const application=(await admin.getApplication('phone-test','phone-user')).data();
  assert.equal(application.phone, undefined);
  assert.ok(!JSON.stringify(application).includes('442079460123'));
});

test('reject invalid, oversized, missing and additional fields or a forged timestamp', async () => {
  const target = ref(user('validation'), 'validation');
  const { institution, ...missing } = profile();
  for (const data of [
    missing, {...profile(),agreement:null}, {...profile(),agreement:{version:1,acceptedAt:serverTimestamp()}}, {...profile(),agreement:{version:3,acceptedAt:serverTimestamp()}}, { ...profile(), firstName: '   ' }, { ...profile(), lastName: 123 },
    { ...profile(), lastName: 'a'.repeat(81) }, { ...profile(), institution: 'a'.repeat(161) },
    { ...profile(), role: 'admin' }, { ...profile(), updatedAt: new Date(0) },
  ]) await assertFails(setDoc(target, data));
});

const identity = uid => ({ uid, email: uid + '@example.test' });
const projectData = id => ({ id, name: 'Research', type: 'clinical-review', description: 'Review images.',
  startDate: new Date('2027-03-01T00:00:00Z') });
const open = { status: 'active', privacy: 'public', applicationMethod: 'apply', eligibleUserTypes: ['attending'] };
const entry = (db, id, uid) => doc(db, 'projects', id, 'applications', uid);
const revoke = (db, id, uid, by) => updateDoc(entry(db,id,uid), {
  status:'revoked', revokedBy:by, revokedAt:serverTimestamp(),
});
async function revokedByService(id, uid) {
  await assertFails(revoke(user('admin'),id,uid,'admin'));
  await env.withSecurityRulesDisabled(context=>revoke(context.firestore(),id,uid,'admin'));
}
async function applicant(uid) {
  const db = user(uid);
  await setDoc(ref(db, uid), profile());
  return { db, api: service(db), who: identity(uid) };
}

test('only admins create and configure projects or delegate reviewers', async () => {
  const db = user('lead');
  const api = service(db);
  await assertFails(setDoc(doc(db, 'projectAdmins', 'lead'), { createdAt: serverTimestamp() }));
  await assertFails(setDoc(doc(user('admin'), 'projectAdmins', 'lead'), { createdAt: serverTimestamp() }));
  await assertFails(api.create(projectData('forged')));
  await assertFails(admin.create({ ...projectData('bad-name'), name: ' ' }));
  await assertFails(admin.assignReviewer('missing', 'lead'));
  await admin.create(projectData('delegation'));
  const draft = (await admin.get('delegation')).data();
  assert.deepEqual([draft.status, draft.privacy, draft.applicationMethod], ['draft', 'private', 'closed']);
  await assertFails(api.get('delegation'));
  await assertFails(api.assignReviewer('delegation', 'lead'));
  await admin.assignReviewer('delegation', 'lead');
  await assertSucceeds(api.get('delegation'));
  await assertFails(api.assignReviewer('delegation', 'peer'));
  await assertFails(api.invite('delegation', 'peer'));
  await assertFails(api.update('delegation', open));
  for (const changes of [{ privacy: 'everyone' }, { status: 'other' }, { applicationMethod: 'auto' },
    { questions: ['  '] }, { questions: Array(7).fill('Question') }, { createdAt: new Date(0) },
    { metadata: { secret: true } }]) await assertFails(admin.update('delegation', changes));
  await admin.removeReviewer('delegation', 'lead');
  await assertFails(api.get('delegation'));
  await assertFails(deleteDoc(doc(user('admin'), 'projects', 'delegation')));
});

test('discovery requires verified identity, active public filters and bounded pages', async () => {
  await admin.create(projectData('hidden'));
  await admin.create(projectData('listed'));
  await admin.update('listed', open);
  for (const db of [env.unauthenticatedContext().firestore(), user('admin', false)]) {
    await assertFails(service(db).get('listed'));
    await assertFails(service(db).discover());
    await assertFails(service(db).update('listed', { privacy: 'private' }));
  }
  const db = user('reader');
  assert.equal((await getDoc(doc(user('admin'), 'projectAdmins', 'admin'))).exists(), true);
  assert.equal((await getDoc(doc(db, 'projectAdmins', 'reader'))).exists(), false);
  await assertFails(getDoc(doc(db, 'projectAdmins', 'admin')));
  await assertFails(service(db).list());
  assert.ok((await admin.list()).docs.some(d => d.id === 'hidden'));
  const result = await service(db).discover();
  assert.equal(result.docs.some(d => d.id === 'listed'), true);
  assert.equal(result.docs.some(d => d.id === 'hidden'), false);
  assert.equal((await service(db).discover(result.docs.at(-1))).size, 0);
  await assertFails(getDocs(query(collection(db, 'projects'), limit(50))));
  await assertFails(getDocs(collection(user('admin'), 'projects')));
});

test('private invitations gate submission and accepted membership is independent of invitations', async () => {
  const id = 'invited';
  await admin.create(projectData(id));
  const { db, api, who } = await applicant('invited-person');
  await admin.invite(id, who.uid);
  await assertFails(api.get(id));
  await assertFails(api.apply(id, who));
  await admin.update(id, { status: 'active' });
  await assertSucceeds(api.get(id));
  await assertFails(api.apply(id, who));
  await admin.update(id, { applicationMethod: 'invite_only', eligibleUserTypes: ['attending'] });
  const stranger = await applicant('stranger');
  await assertFails(stranger.api.get(id));
  await assertFails(stranger.api.apply(id, stranger.who));
  await api.apply(id, who);
  await admin.cancelInvite(id, who.uid);
  await assertFails(api.get(id));
  await assertFails(api.decide(id, who.uid, who, 'accepted', 1));
  await admin.decide(id, who.uid, identity('admin'), 'accepted', 1);
  await assertSucceeds(api.get(id));
  await assertFails(api.applications(id));
  await assertFails(getDoc(doc(db, 'photos', 'example')));
  await revokedByService(id, who.uid);
  await assertFails(api.get(id));
  const outcome = (await api.getApplication(id, who.uid)).data();
  assert.equal(outcome.status, 'revoked');
  assert.equal(outcome.decidedBy, 'admin');
  await assertFails(api.apply(id, who));
});

test('submissions require real profiles, a matching form, verified identity and server time', async () => {
  const id = 'survey';
  const questions = ['Why?', 'Experience?'];
  await admin.create({ ...projectData(id), questions });
  await admin.update(id, open);
  const { db, api, who } = await applicant('writer');
  const answers = ['One\ntwo', 'Three'];
  const submission = { ...who, firstName: 'Alex', lastName: 'Lee', institution: 'Lab', qualification: { type:'attending', specialty:'Dermatology', email:'a@lab.edu' },
    attempt: 1, status: 'pending', submittedAt: serverTimestamp(), questions, answers };
  delete submission.uid;
  const target = entry(db, id, who.uid);
  await assertFails(setDoc(entry(user('none'), id, 'none'), { ...submission, email: 'none@example.test' }));
  await assertFails(setDoc(entry(user(who.uid, false), id, who.uid), submission));
  await assertFails(setDoc(entry(user('other'), id, who.uid), submission));
  for (const changes of [{ email: 'fake' }, { firstName: 'Fake' }, { status: 'accepted' },
    { role: 'admin' }, { submittedAt: new Date(0) }, { questions: ['A', 'B'] },
    { answers: ['x'] }, { answers: ['x', {}] }, { answers: ['a', ' '] },
    { answers: ['x'.repeat(3001), 'y'] }]) await assertFails(setDoc(target, { ...submission, ...changes }));
  await api.apply(id, who, questions, answers);
  await assertFails(api.apply(id, who, questions, answers));
  await assertFails(deleteDoc(target));
  await assertFails(updateDoc(target, { answers: ['edited', 'after'] }));
  await admin.update(id, { questions: [] });
  assert.deepEqual((await getDoc(target)).data().questions, questions);
  await assertFails(getDoc(entry(user('other'), id, who.uid)));
  await assertFails(api.applications(id));
});

test('each project has independent reviewers, decisions and membership. Stale reviews cannot overwrite', async () => {
  const { api, who } = await applicant('multi');
  const db = user('reviewer');
  const review = service(db);
  const reviewer = identity('reviewer');
  for (const id of ['first', 'second']) {
    await admin.create(projectData(id));
    await admin.update(id, open);
    await api.apply(id, who);
  }
  await admin.assignReviewer('first', reviewer.uid);
  await assertFails(review.applications('second'));
  await assertFails(review.getApplication('second', who.uid));
  await assertFails(review.decide('second', who.uid, reviewer, 'accepted', 1));
  await assertFails(getDoc(ref(db, who.uid)));
  assert.equal((await review.applications('first')).size, 1);
  await assertFails(getDocs(query(collection(db, 'projects', 'first', 'applications'), limit(51))));
  await admin.assignReviewer('first', who.uid);
  await assertFails(api.decide('first', who.uid, who, 'accepted', 1));
  await assertFails(review.decide('first', who.uid, identity('admin'), 'accepted', 1));
  await assertFails(revoke(db, 'first', who.uid, reviewer.uid));
  const decision = { status: 'accepted', decidedAt: serverTimestamp(), decidedBy: reviewer.uid };
  for (const changes of [{ decidedAt: new Date(0) }, { institution: 'other' }, { status: 'joined' }])
    await assertFails(updateDoc(entry(db, 'first', who.uid), { ...decision, ...changes }));
  await review.decide('first', who.uid, reviewer, 'accepted', 1);
  await assertFails(admin.decide('first', who.uid, identity('admin'), 'rejected', 1));
  await admin.update('second', { status: 'archived' });
  await assertFails(admin.decide('second', who.uid, identity('admin'), 'accepted', 1));
  await admin.update('second', { status: 'active', applicationMethod: 'closed' });
  await admin.decide('second', who.uid, identity('admin'), 'accepted', 1);
  assert.equal((await api.getApplication('first', who.uid)).data().status, 'accepted');
  assert.equal((await api.getApplication('second', who.uid)).data().status, 'accepted');
  await assertFails(revoke(db, 'first', who.uid, reviewer.uid));
  await admin.removeReviewer('first', reviewer.uid);
  await assertFails(revoke(db, 'first', who.uid, reviewer.uid));
});

test('reapplication requires continued eligibility, an exact archive and a fresh review', async () => {
  const id = 'public-invite';
  const { api, who } = await applicant('declined');
  await admin.create(projectData(id));
  await admin.update(id, { ...open, applicationMethod: 'invite_only', eligibleUserTypes: ['attending'] });
  await assertSucceeds(api.get(id));
  await assertFails(api.apply(id, who));
  await admin.invite(id, who.uid);
  await api.apply(id, who);
  await admin.decide(id, who.uid, identity('admin'), 'rejected', 1, false,
    {templateId:3,projectName:'Research',reason:'Please confirm your training.'});
  const db = user(who.uid);
  const target = entry(db, id, who.uid);
  const prior = (await getDoc(target)).data();
  const archived = doc(target, 'history', '1');
  const { decidedBy, decidedAt, rejectionEmail, ...submitted } = prior;
  const next = { ...submitted, status: 'pending', attempt: 2, submittedAt: serverTimestamp() };
  await assertFails(setDoc(target, next));
  await assertFails(setDoc(archived, prior));
  const tamper = sdk.writeBatch(db);
  tamper.set(archived, { ...prior, decidedBy: 'different' });
  tamper.set(target, next);
  await assertFails(tamper.commit());
  await admin.cancelInvite(id, who.uid);
  await assertFails(api.apply(id, who));
  await admin.invite(id, who.uid);
  await api.apply(id, who);
  assert.deepEqual((await getDoc(archived)).data(), prior);
  await assertFails(deleteDoc(archived));
  await assertFails(service(user('unrelated')).history(id, who.uid));
  await assertFails(admin.decide(id, who.uid, identity('admin'), 'accepted', 1));
  await admin.decide(id, who.uid, identity('admin'), 'rejected', 2, false,
    {templateId:3,projectName:'Research',reason:''});
  await api.apply(id, who);
  assert.equal((await admin.history(id, who.uid)).size, 2);
  await admin.decide(id, who.uid, identity('admin'), 'accepted', 3);
  await assertFails(api.apply(id, who));
});

test('only the assigned reviewer or admin can attach an immutable applicant-facing reason to a rejection', async () => {
  const id = 'rejection-mail';
  const {api,who} = await applicant('rejection-person');
  await admin.create(projectData(id));
  await admin.update(id, open);
  await api.apply(id, who);
  const db = user('reviewer');
  const target = entry(db, id, who.uid);
  const notice = {templateId:3, projectName:'Research', reason:'Thank you.\nPlease update your role & reapply.'};
  const decision = {status:'rejected',decidedBy:'reviewer',decidedAt:serverTimestamp(),rejectionEmail:notice};
  await assertFails(updateDoc(target,decision));
  await admin.assignReviewer(id,'reviewer');
  for (const extra of [{reason:'x'.repeat(601)}, {reason:'\u202echo'}, {reason:'one\rheader'},
    {reason:'https://example.test'}, {reason:'name@example.test'}, {reason:1}, {projectName:'Other'},
    {templateId:1}, {to:'elsewhere@example.test'}, {actionUrl:'https://example.test'}])
    await assertFails(updateDoc(target,{...decision,rejectionEmail:{...notice,...extra}}));
  await assertFails(updateDoc(target,{...decision,status:'accepted'}));
  await assertFails(updateDoc(target,{...decision,email:'someone@example.test'}));
  await assertFails(updateDoc(target,{...decision,decidedBy:'admin'}));
  await assertFails(updateDoc(target,{...decision,attempt:2}));
  await assertFails(service(db).decide(id,who.uid,identity('reviewer'),'rejected',1));
  await assertFails(updateDoc(entry(user(who.uid),id,who.uid),{...decision,decidedBy:who.uid}));
  await assertSucceeds(updateDoc(target,decision));
  assert.deepEqual((await api.getApplication(id,who.uid)).get('rejectionEmail'),notice);
  await assertFails(getDoc(entry(user('reader'),id,who.uid)));
  await assertFails(updateDoc(target,{'rejectionEmail.reason':'Edit'}));
  await api.apply(id,who);
  assert.equal((await getDoc(target)).get('rejectionEmail'),undefined);
  assert.deepEqual((await getDoc(doc(target,'history','1'))).get('rejectionEmail'),notice);
});

test('project schedules are calendar days and require a start date', async () => {
  const id = 'schedule';
  const startDate = new Date('2028-02-29T00:00:00Z');
  const endDate = new Date('2028-04-03T00:00:00Z');
  await assertFails(admin.create({ id, name: 'No start', description: 'Missing date' }));
  await admin.create({ id, startDate, name: 'New study', description: 'First line.\nSecond line.' });
  const draft = (await admin.get(id)).data();
  assert.equal(draft.type, 'general');
  assert.equal(draft.startDate.toDate().toISOString(), startDate.toISOString());
  assert.equal(draft.endDate, null);
  for (const invalid of [{ startDate: null }, { startDate: null, endDate }, { startDate: '2028-02-29' },
    { startDate: new Date('2028-02-29T00:10:00Z') }, { startDate, endDate: new Date(0) },
    { startDate, endDate: '2028-04-01' }, { description: '  ' }]) {
    await assertFails(admin.update(id, invalid));
  }
  await admin.update(id, { startDate, endDate: startDate });
  await admin.update(id, { ...open, endDate });
  await assertFails(admin.update(id, { startDate: null, endDate: null }));
  await assertFails(service(user('reader')).update(id, { name: 'Replaced' }));
  await admin.update(id, { name: 'Updated', endDate: null });
  const saved = (await admin.get(id)).data();
  assert.equal(saved.name, 'Updated');
  assert.equal(saved.startDate.toDate().toISOString(), startDate.toISOString());
  assert.equal(saved.endDate, null);
  assert.equal(saved.privacy, 'public');
  assert.equal(saved.status, 'active');
  assert.equal(saved.applicationMethod, 'apply');
});

test('anonymous discovery and project links expose only active anyone projects, never applications', async () => {
  const guest = service(env.unauthenticatedContext().firestore());
  await admin.create(projectData('open-web'));
  await admin.update('open-web', { privacy: 'anyone', applicationMethod: 'apply', eligibleUserTypes: ['attending'] });
  await assertFails(guest.get('open-web'));
  await admin.update('open-web', { status: 'active' });
  await assertSucceeds(guest.get('open-web'));
  await assertFails(guest.get('listed'));
  const results = (await guest.discover(undefined, false)).docs;
  assert.deepEqual(results.map(d => d.id), ['open-web']);
  await assertFails(guest.discover());
  const { api, who } = await applicant('public-applicant');
  await assertFails(guest.apply('open-web', who));
  assert.ok((await api.discover()).docs.some(d => d.id === 'open-web'));
  await api.apply('open-web', who);
  await assertFails(guest.getApplication('open-web', who.uid));
  await assertFails(guest.applications('open-web'));
  await admin.update('open-web', { status: 'archived' });
  await assertFails(guest.get('open-web'));
  assert.equal((await guest.discover(undefined, false)).size, 0);
});

test('account activity is owner-only, tracks assignments and cannot be forged or orphaned', async () => {
  const id = 'my-study';
  const { db, api, who } = await applicant('activity');
  const other = service(user('peer'));
  await admin.create(projectData(id));
  await admin.update(id, { status: 'active', applicationMethod: 'invite_only', eligibleUserTypes: ['attending'] });
  for (const group of ['projectApplications', 'projectInvitations', 'projectReviews']) {
    await assertFails(setDoc(doc(db, 'profiles', who.uid, group, id), {}));
    await assertFails(other.activity(who.uid, group));
    await assertFails(getDocs(collection(db, 'profiles', who.uid, group)));
  }
  await assertFails(setDoc(doc(user('admin'), 'projects', id, 'invitations', who.uid), { createdAt: serverTimestamp() }));
  await admin.invite(id, who.uid);
  assert.equal((await api.activity(who.uid, 'projectInvitations')).docs[0].id, id);
  await admin.assignReviewer(id, who.uid);
  assert.equal((await api.activity(who.uid, 'projectReviews')).size, 1);
  await admin.removeReviewer(id, who.uid);
  assert.equal((await api.activity(who.uid, 'projectReviews')).size, 0);
  await api.apply(id, who);
  await admin.cancelInvite(id, who.uid);
  assert.equal((await api.activity(who.uid, 'projectInvitations')).size, 0);
  const links = await api.activity(who.uid, 'projectApplications');
  assert.equal(links.docs[0].id, id);
  assert.deepEqual(links.docs[0].data(), { name: 'Research' });
  await assertFails(deleteDoc(links.docs[0].ref));
  await assertFails(api.get(id));
});

test('synopses are optional, single-line and editable only by admins', async () => {
  const id = 'synopsis';
  const synopsis = 'Find unrelated photographs.';
  await admin.create({ ...projectData(id), synopsis });
  assert.equal((await admin.get(id)).data().synopsis, synopsis);
  for (const invalid of [null, 12, '  ', 'x'.repeat(181), 'a\nb']) {
    await assertFails(admin.update(id, { synopsis: invalid }));
  }
  await assertFails(service(user('reader')).update(id, { synopsis: 'Changed.' }));
  await admin.update(id, { synopsis: 'x'.repeat(180) });
  await admin.update(id, { synopsis: '' });
  assert.equal((await admin.get(id)).data().synopsis, '');
  await admin.update(id, { synopsis: sdk.deleteField() });
  assert.equal((await admin.get(id)).data().synopsis, undefined);
});

test('only a verified admin with the protected account flag can accept their own pending application', async () => {
  const id = 'own-approval';
  const { api, db, who } = await applicant('flagged');
  const role = doc(db, 'projectAdmins', who.uid);
  const grant = value => env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), 'projectAdmins', who.uid), { canApproveOwnApplications: value });
  });
  const approve = () => api.decide(id, who.uid, who, 'accepted', 1);
  await admin.create(projectData(id));
  await admin.update(id, open);
  await api.apply(id, who);
  await admin.assignReviewer(id, who.uid);
  await assertFails(approve());
  await grant(false);
  await assertFails(approve());
  await assertFails(updateDoc(role, { canApproveOwnApplications: true }));
  await assertFails(updateDoc(role, { canModerateMembers: true }));
  for (const collection of ['memberActions', 'memberModeration']) {
    const job = doc(db, 'projects', id, collection, 'target');
    await assertFails(getDoc(job));
    await assertFails(setDoc(job, {finished:true}));
  }
  await assertFails(updateDoc(ref(db, who.uid), { canApproveOwnApplications: true, updatedAt: serverTimestamp() }));
  await grant(true);
  await assertFails(service(user(who.uid, false)).decide(id, who.uid, who, 'accepted', 1));
  await assertFails(api.decide(id, who.uid, who, 'rejected', 1));
  await assertFails(api.decide(id, who.uid, who, 'accepted', 2));
  await assertFails(api.decide(id, who.uid, identity('admin'), 'accepted', 1));
  await admin.update(id, { status: 'archived' });
  await assertFails(approve());
  await admin.update(id, { status: 'active' });
  await grant(false);
  await assertFails(approve());
  await grant(true);
  await approve();
  const saved = (await api.getApplication(id, who.uid)).data();
  assert.equal(saved.status, 'accepted');
  assert.equal(saved.decidedBy, who.uid);
  assert.ok(saved.decidedAt);
  await assertFails(approve());
  await assertFails(revoke(user(who.uid), id, who.uid, who.uid));
});

test('role requirements, eligibility, frozen applications and server-only tasks', async () => {
  const {db, api, who} = await applicant('trainee');
  const save = qualification => updateDoc(ref(db, who.uid), {updatedAt:serverTimestamp(), qualification});
  const medical = {type:'medical', email:'a@hospital.org', month:6, year:new Date().getUTCFullYear()+2};
  for (const q of [{}, {type:'other',other:' '}, {type:'other',other:'x'.repeat(26)},
    {type:'medical',year:medical.year,email:medical.email}, {...medical,month:0}, {...medical,month:13},
    {...medical,month:1.5}, {...medical,month:'May'}, {...medical,year:2000}, {...medical,type:'admin'}, {...medical,email:'a@gmail.com'},
    {type:'resident',email:medical.email}, {...medical,type:'attending'}, {...medical,email:'a@none'}])
    await assertFails(save(q));
  await save({type:'other',other:'Researcher'});
  await save({...medical,type:'undergraduate'});
  await save({...medical,type:'resident',specialty:'Dermatology'});
  await save(medical);
  const id = 'screening';
  await admin.create(projectData(id));
  for (const eligibleUserTypes of [[],['admin'],['resident','resident']])
    await assertFails(admin.update(id, {...open,eligibleUserTypes}));
  await admin.update(id,open);
  await assertFails(api.apply(id,who));
  await admin.update(id,{eligibleUserTypes:['medical']});
  await api.apply(id,who);
  await save(profile().qualification);
  await assertFails(updateDoc(entry(db,id,who.uid),{qualification:profile().qualification}));
  await admin.decide(id,who.uid,identity('admin'),'accepted',1);
  assert.deepEqual((await api.getApplication(id,who.uid)).data().qualification,medical);
  for (const client of [db,user('admin')]) {
    const target = doc(client,'projects',id,'tasks','relevance');
    await assertFails(getDoc(target));
    await assertFails(setDoc(target,{active:'00'}));
  }
});

const nonClinical = ['ai_researcher', 'ai_engineer', 'researcher', 'data_scientist', 'software_engineer'];

test('research and engineering roles require verification and explicit project eligibility', async () => {
  const { types } = await import('../account/qualification.mjs');
  const id = 'model-evaluation';
  await admin.create(projectData(id));
  await admin.update(id, open);
  for (const type of nonClinical) {
    const who = identity('user-' + type);
    const db = user(who.uid);
    const data = { ...profile(), institution: 'Independent', qualification: { type } };
    await assertFails(setDoc(ref(user(who.uid, false), who.uid), data));
    await assertFails(setDoc(ref(db, who.uid), { ...data, qualification: { type, email: 'fake@lab.edu' } }));
    await assertFails(setDoc(ref(db, who.uid), { ...data, qualification: { type, admin: true } }));
    await assertSucceeds(setDoc(ref(db, who.uid), data));
    await assertFails(service(db).apply(id, who));
    await assertFails(getDoc(doc(db, 'projects', 'derm1m-review', 'tasks', 'relevance')));
  }
  await admin.update(id, { eligibleUserTypes: Object.keys(types) });
  for (const type of nonClinical) {
    const who = identity('user-' + type);
    const api = service(user(who.uid));
    await assertSucceeds(api.apply(id, who));
    const saved = (await api.getApplication(id, who.uid)).data();
    assert.equal(saved.status, 'pending');
    assert.deepEqual(saved.qualification, { type });
    assert.equal(saved.email, who.email);
  }
});

test('legacy pending attempts require a signed profile, an exact archive and a fresh decision', async () => {
  const id = 'derm1m-review';
  const who = identity('legacy');
  const db = user(who.uid);
  const api = service(db);
  const old = {
    email: who.email, firstName: 'Alex', lastName: 'Lee', institution: 'Lab',
    questions: [], answers: [], status: 'pending', attempt: 1, submittedAt: new Date(1000),
  };
  await admin.create(projectData(id));
  for (const type of ['other', 'undergraduate', ...nonClinical]) {
    await assertFails(admin.update(id, { ...open, eligibleUserTypes: ['medical', type] }));
  }
  await admin.update(id, { ...open, eligibleUserTypes: ['medical', 'resident', 'attending'] });
  await env.withSecurityRulesDisabled(async context => {
    const seed = context.firestore();
    await setDoc(entry(seed, id, who.uid), old);
    await setDoc(ref(seed, who.uid), { firstName: 'Alex', lastName: 'Lee', institution: 'Lab' });
  });
  const engineer = identity('clinical-check');
  const nonMember = user(engineer.uid);
  await setDoc(ref(nonMember, engineer.uid), { ...profile(), qualification: { type: 'ai_engineer' } });
  await assertFails(service(nonMember).apply(id, engineer));
  const accept = attempt => admin.decide(id, who.uid, identity('admin'), 'accepted', attempt);
  await assertFails(accept(1));
  const values = profile();
  await assertFails(setDoc(ref(db, who.uid), { ...values, agreement: { version: 2, acceptedAt: new Date(0) } }));
  await setDoc(ref(db, who.uid), values);
  const signed = (await getDoc(ref(db, who.uid))).data().agreement;
  await assertFails(updateDoc(ref(db, who.uid), { 'agreement.version': 3, updatedAt: serverTimestamp() }));
  await assertFails(setDoc(entry(db, id, who.uid), {
    ...old, attempt: 2, qualification: values.qualification, submittedAt: serverTimestamp(),
  }));
  const original = (await api.getApplication(id, who.uid)).data();
  await api.apply(id, who);
  assert.deepEqual((await api.history(id, who.uid)).docs[0].data(), original);
  const updated = (await api.getApplication(id, who.uid)).data();
  assert.equal(updated.status, 'pending');
  assert.equal(updated.attempt, 2);
  await assertFails(api.apply(id, who));
  await assertFails(accept(1));
  await admin.update(id, { eligibleUserTypes: ['medical'] });
  await assertFails(accept(2));
  await admin.update(id, { eligibleUserTypes: ['attending'] });
  await accept(2);
  assert.deepEqual((await getDoc(ref(db, who.uid))).data().agreement, signed);
});

test('task assignments, decisions, counters and archives are server-only, including for client admins', async () => {
  for (const db of [env.unauthenticatedContext().firestore(), user('legacy'), user('admin')]) {
    for (const path of ['', '/versions/1', '/votes/test', '/batches/00/items/photo', '/batches/00/queue/0',
      '/batches/00/participants/legacy', '/totals/legacy', '/exclusions/photo',
      '/batchAnnouncements/00', '/batchAnnouncements/00/pages/0', '/batchAnnouncements/00/receipts/test',
      '/batchAnnouncements/00/addresses/test',
      '/leaderboards/winter', '/leaderboards/winter/participants/legacy',
      '/leaderboardIndex/finalized-v1/pending/legacy', '/leaderboards/winter/changes/log', '/leaderboards/winter/uncredited/receipt',
      '/acknowledgements/legacy', '/tutorialProgress/legacy/versions/demo']) {
      const target = doc(db, 'projects/derm1m-review/tasks/relevance' + path);
      await assertFails(getDoc(target));
      await assertFails(setDoc(target, { status: 'open' }));
    }
  }
});

test('a year-only pending submission needs a month and keeps its original signed receipt and history', async () => {
  const id = 'legacy-month';
  const {db,api,who} = await applicant('year-only');
  await admin.create(projectData(id));
  await admin.update(id, {...open,eligibleUserTypes:['resident']});
  const qualification = {type:'resident',email:'resident@hospital.org',year:2090};
  const saved = (await getDoc(ref(db,who.uid))).data();
  const {agreement,updatedAt,...details} = saved;
  const pending = {...details,qualification,email:who.email,status:'pending',attempt:1,
    submittedAt:updatedAt,questions:[],answers:[]};
  await env.withSecurityRulesDisabled(async context=>{
    const seed = context.firestore();
    await updateDoc(ref(seed,who.uid),{qualification});
    await setDoc(entry(seed,id,who.uid),pending);
  });
  await assertFails(admin.decide(id,who.uid,identity('admin'),'accepted',1));
  await assertFails(api.apply(id,who));
  await updateDoc(ref(db,who.uid),{qualification:{...qualification,month:12,specialty:'Family Medicine'},updatedAt:serverTimestamp()});
  await api.apply(id,who);
  assert.deepEqual((await api.history(id,who.uid)).docs[0].data(), pending);
  assert.deepEqual((await getDoc(ref(db,who.uid))).data().agreement,agreement);
  assert.equal((await api.getApplication(id,who.uid)).data().qualification.month,12);
  await admin.decide(id,who.uid,identity('admin'),'accepted',2);
});

test('reauthorization preserves the exact earlier signature and requires a new server timestamp', async () => {
  const uid = 'signed-earlier';
  const db = user(uid);
  const own = ref(db,uid);
  const history = doc(own,'agreementHistory','1');
  const previous = {version:1,acceptedAt:sdk.Timestamp.fromMillis(123000)};
  await env.withSecurityRulesDisabled(async context=>{
    await setDoc(ref(context.firestore(),uid),{...profile(),agreement:previous});
  });
  await assertFails(service(db).get('listed'));
  await assertFails(service(db).apply('listed',identity(uid)));
  await assertFails(setDoc(own,profile()));
  await assertFails(setDoc(history,previous));
  const upgrade = (old,agreement=profile().agreement)=>{
    const batch = sdk.writeBatch(db);
    batch.set(history,old);
    batch.set(own,{...profile(),agreement});
    return batch.commit();
  };
  await assertFails(upgrade({...previous,acceptedAt:new Date(0)}));
  await assertFails(upgrade(previous,{version:2,acceptedAt:new Date(0)}));
  await assertFails(upgrade(previous,{version:3,acceptedAt:serverTimestamp()}));
  await upgrade(previous);
  await assertSucceeds(service(db).get('listed'));
  assert.deepEqual((await getDoc(history)).data(),previous);
  const current = (await getDoc(own)).data().agreement;
  assert.equal(current.version,2);
  assert.ok(current.acceptedAt.toMillis()>previous.acceptedAt.toMillis());
  await assertFails(updateDoc(history,{version:2}));
  await assertFails(deleteDoc(history));
  await assertFails(getDoc(doc(ref(user('admin'),uid),'agreementHistory','1')));
  await assertFails(setDoc(own,{...profile(),agreement:previous}));
  await assertFails(upgrade(previous));
  await updateDoc(own,{institution:'New Lab',updatedAt:serverTimestamp()});
  assert.deepEqual((await getDoc(own)).data().agreement,current);
});

test('independent applications require an explicit reviewer check before acceptance', async () => {
  const id = 'technical-study';
  await admin.create(projectData(id));
  await admin.update(id, {...open, eligibleUserTypes:['ai_engineer']});
  const {db,who,api} = await applicant('builder');
  await updateDoc(ref(db, who.uid), {institution:'Independent', qualification:{type:'ai_engineer'}, updatedAt:serverTimestamp()});
  await api.apply(id, who);
  await assertFails(admin.decide(id,who.uid,identity('admin'),'accepted',1));
  await assertFails(api.decide(id,who.uid,who,'accepted',1,true));
  await assertSucceeds(admin.decide(id,who.uid,identity('admin'),'accepted',1,true));
  assert.equal((await api.getApplication(id,who.uid)).data().independentReview, true);
});

test('collaboration proposals are atomic, profile-bound and private with per-admin read receipts', async () => {
  const { proposals } = await import('../account/proposals.mjs');
  const { randomUUID } = require('node:crypto');
  const {db,who} = await applicant('proposer');
  const send = proposals(db,sdk);
  const id = randomUUID();
  const index = 'collaborationProposals';
  const key = index + '/' + id;
  const body = key + '/private/submission';
  const title = 'Joint study';
  const message = 'We can compare methods.\nWhat would be useful?';
  const header = {title,submittedAt:serverTimestamp()};
  const author = {uid:who.uid,email:who.email,firstName:'Alex',lastName:'Lee',institution:'Lab',role:'attending',message};
  const a = user('admin');
  await env.withSecurityRulesDisabled(async context => {
    const seed=context.firestore();
    await setDoc(doc(seed,'projectAdmins','coadmin'),{createdAt:serverTimestamp()});
    await setDoc(ref(seed,'coadmin'),profile());
    await setDoc(ref(seed,'old-member'),{...profile(),agreement:{version:1,acceptedAt:serverTimestamp()}});
  });
  await assertFails(setDoc(doc(db,key),header));
  await assertFails(setDoc(doc(db,body),author));
  for (const changes of [{email:'other@example.test'},{firstName:'Morgan'},{role:'admin'},{uid:'another'},
      {institution:'Other'},{message:'  \n'},{message:'x'.repeat(901)},{attachment:'forbidden'}]) {
    const batch=sdk.writeBatch(db);
    batch.set(doc(db,key),header);
    batch.set(doc(db,body),{...author,...changes});
    await assertFails(batch.commit());
  }
  for(const title of ['  ', 'x'.repeat(101)]) await assertFails(send.submit(id,who,profile(),title,message));
  for(const uid of ['old-member','unregistered'])
    await assertFails(proposals(user(uid),sdk).submit(id,identity(uid),profile(),title,message));
  await assertFails(proposals(user(who.uid,false),sdk).submit(id,who,profile(),title,message));
  await assertFails(proposals(env.unauthenticatedContext().firestore(),sdk).submit(id,who,profile(),title,message));
  await assertSucceeds(send.submit(id,who,profile(),title,message));
  await assertFails(send.submit(id,who,profile(),title,message));
  const inbox=proposals(a,sdk);
  const second=proposals(user('coadmin'),sdk);
  for (const peer of [db,user('reviewer'),user('admin',false),env.unauthenticatedContext().firestore()]) {
    await assertFails(getDoc(doc(peer,key)));
    await assertFails(getDoc(doc(peer,body)));
    await assertFails(getDocs(query(collection(peer,index),limit(20))));
    await assertFails(sdk.getCountFromServer(collection(peer,index)));
    await assertFails(proposals(peer,sdk).markRead('admin',id));
    await assertFails(proposals(peer,sdk).markUnread('admin',id));
    await assertFails(getDoc(doc(peer,'projectAdmins/admin/proposalInbox/lastUnread')));
  }
  await assertFails(getDocs(collection(a,key+'/private')));
  await assertFails(updateDoc(doc(a,body),{message:'replacement'}));
  await assertFails(deleteDoc(doc(a,key)));
  assert.deepEqual(await inbox.read(id),author);
  const list = (await inbox.page('admin')).rows;
  assert.equal(list.length,1);
  assert.equal(list[0].unread,true);
  assert.equal(list[0].message,undefined);
  assert.equal(list[0].email,undefined);
  await assertFails(inbox.markRead('admin', randomUUID()));
  await assertFails(inbox.markRead('coadmin', id));
  await assertFails(setDoc(doc(a,'projectAdmins/admin/readProposals/'+id),{readAt:new Date(0)}));
  await assertSucceeds(inbox.markRead('admin', id));
  assert.equal((await inbox.page('admin')).rows[0].unread,false);
  assert.equal((await second.page('coadmin')).rows[0].unread,true);
  await assertFails(second.page('admin'));
  const notifications = [];
  let stop;
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('No live notification')),7000);
    stop=second.watch('coadmin',(unread,total)=>{
      notifications.push(unread);
      if(total===1&&unread===1&&notifications.length===1)second.markRead('coadmin',id).catch(reject);
      if(total===1&&unread===0){clearTimeout(timer);resolve();}
    },()=>{});
  }).finally(()=>stop?.());
  assert.deepEqual([...new Set(notifications)],[1,0]);
  const signal='projectAdmins/admin/proposalInbox/lastUnread';
  await assertFails(inbox.markUnread('coadmin',id));
  await assertFails(second.markUnread('admin',id));
  await assertFails(getDoc(doc(user('coadmin'),signal)));
  await assertFails(setDoc(doc(a,signal),{unreadAt:new Date(0)}));
  await assertFails(setDoc(doc(a,signal),{unreadAt:serverTimestamp(),extra:'invalid'}));
  await assertFails(deleteDoc(doc(a,'projectAdmins/admin/readProposals/'+id)));
  await assertFails(deleteDoc(doc(a,body)));
  const recent=randomUUID();
  await assertSucceeds(send.submit(recent,who,profile(),'Another proposal',message));
  await assertSucceeds(inbox.markRead('admin',recent));
  // Changing an older receipt must reach the badge even when the top read receipt is unchanged.
  let sent=false;
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('No unread notification for an older receipt')),8000);
    stop=inbox.watch('admin',(unread,total)=>{
      if(total===2 && unread===0 && !sent){
        sent=true;
        inbox.markUnread('admin',id).catch(reject);
      }
      if(sent && total===2 && unread===1){clearTimeout(timer);resolve();}
    },()=>{});
  }).finally(()=>stop?.());
  const rows=(await inbox.page('admin')).rows;
  assert.equal(rows.find(row=>row.id===id).unread,true);
  assert.equal(rows.find(row=>row.id===recent).unread,false);
  assert.equal((await second.page('coadmin')).rows.find(row=>row.id===id).unread,false);
  assert.deepEqual(await inbox.read(id),author);
  assert.deepEqual(Object.keys((await getDoc(doc(a,signal))).data()),['unreadAt']);
  await assertSucceeds(inbox.markRead('admin',id));
  assert.equal((await inbox.page('admin')).rows.some(row=>row.unread),false);
  await env.withSecurityRulesDisabled(async context=>{
    await deleteDoc(doc(context.firestore(),'projectAdmins/coadmin'));
  });
  await assertFails(second.markUnread('coadmin',id));
});

test('unlisted active projects allow one guest lookup, signed-in discovery, and no anonymous enumeration', async () => {
  const id='link-only';
  const db=env.unauthenticatedContext().firestore();
  const guest=service(db);
  await admin.create(projectData(id));
  await admin.update(id,{ privacy:'unlisted' });
  await assertFails(guest.get(id));
  await admin.update(id,{...open,privacy:'unlisted'});
  assert.equal((await guest.get(id)).data().privacy, 'unlisted');
  assert.ok(!(await guest.discover(undefined,false)).docs.some(d=>d.id===id));
  await assertFails(getDocs(query(collection(db,'projects'),sdk.where('privacy','==','unlisted'),
    sdk.where('status','==','active'),limit(1))));
  await assertFails(guest.discover());
  await assertFails(guest.getApplication(id,'reader'));
  await assertFails(guest.applications(id));
  await assertFails(getDoc(doc(db,'projects',id,'tasks','relevance')));
  const {api,who}=await applicant('signed-user');
  assert.ok((await api.discover()).docs.some(d=>d.id===id));
  await assertFails(guest.apply(id,who));
  await api.apply(id,who);
  assert.equal((await api.getApplication(id,who.uid)).data().status,'pending');
  await assertFails(guest.getApplication(id,who.uid));
  await admin.update(id,{status:'archived'});
  await assertFails(guest.get(id));
  assert.ok(!(await api.discover()).docs.some(d=>d.id===id));
});

test('profile thumbnail is owner-readable after consent and service-writable only',async()=>{
  const id='photo-member';
  const owner=user(id);
  const photo=db=>doc(db,'profiles',id,'media','avatar');
  const data={thumbnail:sdk.Bytes.fromUint8Array(new Uint8Array([1,2,3])),version:'sample'};
  await env.withSecurityRulesDisabled(async ctx=>setDoc(photo(ctx.firestore()),data));
  await assertFails(getDoc(photo(owner)));
  await setDoc(ref(owner,id),profile());
  await assertSucceeds(getDoc(photo(owner)));
  for(const client of [env.unauthenticatedContext().firestore(),user('admin'),user('reader'),user(id,false),owner]){
    if(client!==owner) await assertFails(getDoc(photo(client)));
    await assertFails(getDocs(collection(client,'profiles',id,'media')));
    await assertFails(setDoc(photo(client),data));
    await assertFails(deleteDoc(photo(client)));
    await assertFails(setDoc(doc(client,'profiles',id,'photoCleanup','sample'),{after:0}));
  }
});

test('a referral is private and can be attributed only once with a brand new application',async()=>{
  const id='friends-only';
  await admin.create(projectData(id));
  await admin.update(id,{...open,privacy:'unlisted'});
  const invitee=await applicant('invited-contributor');
  const code='a'.repeat(32);
  const by=await applicant('friend-creator');
  await by.api.apply(id,by.who);
  await admin.decide(id,by.who.uid,identity('admin'),'accepted',1);
  const link='projects/'+id+'/referralLinks/'+code;
  const receipt='projects/'+id+'/referrals/'+invitee.who.uid;
  await env.withSecurityRulesDisabled(async ctx=>{
    await setDoc(doc(ctx.firestore(),link),{uid:by.who.uid});
  });
  const data={code,at:serverTimestamp()};
  await assertFails(setDoc(doc(invitee.db,receipt),data));
  await assertFails(setDoc(doc(by.db,link),{uid:by.who.uid}));
  const invalid=sdk.writeBatch(invitee.db);
  invalid.set(doc(invitee.db,receipt),{code:'x'.repeat(32),at:serverTimestamp()});
  await assertFails(invalid.commit());
  await invitee.api.apply(id,invitee.who,[],[],undefined,code);
  await env.withSecurityRulesDisabled(async ctx=>{
    const read=await getDoc(doc(ctx.firestore(),receipt));
    assert.equal(read.data().code,code);
  });
  for(const db of [by.db,invitee.db,user('admin'),env.unauthenticatedContext().firestore()]){
    await assertFails(getDoc(doc(db,receipt)));
    await assertFails(getDoc(doc(db,link)));
    await assertFails(setDoc(doc(db,receipt),data));
  }
  assert.equal((await invitee.api.getApplication(id,invitee.who.uid)).data().status,'pending');
  await revokedByService(id,by.who.uid);
  const another=await applicant('revoked-referral');
  await another.api.apply(id,another.who,[],[],undefined,code);
  await env.withSecurityRulesDisabled(async ctx=>{
    assert.equal((await getDoc(doc(ctx.firestore(),'projects/'+id+'/referrals/'+another.who.uid))).exists(),false);
  });
});

test('location is enforced on the profile and review entry, independently from phone country',async()=>{
  const db=user('address'),target=ref(db,'address');
  const {country,state,...rest}=profile();
  for (const extra of [{},{country:'ZZ'},{country:'US'},{country:'US',state:'XX'},{country:'GB',state:'NY'},
       {country:'US',state:34},{country:'CA',city:' '},{country:'GB',city:'a'.repeat(101)},{country:'CA',city:123}]){
    await assertFails(setDoc(target,{...rest,...extra}));
  }
  await env.withSecurityRulesDisabled(async context=>setDoc(ref(context.firestore(),'address'),rest));
  await assertFails(service(db).discover());
  await assertSucceeds(setDoc(target,{...rest,country:'GB',city:'London',agreement:(await getDoc(target)).data().agreement}));
  await assertSucceeds(service(db).discover());
  await assertSucceeds(updateDoc(target,{country:'US',state:'DC',updatedAt:serverTimestamp()}));
  await assertSucceeds(setDoc(target,{...rest,country:'CA',agreement:(await getDoc(target)).data().agreement}));
  assert.equal((await getDoc(target)).data().state,undefined);
});

test('pending badges use a bounded server count and preserve application permissions',async()=>{
  const id='badge-test';
  await admin.create(projectData(id));
  await admin.update(id,open);
  const db=user('badge-applicant');
  await setDoc(ref(db,'badge-applicant'),profile());
  await service(db).apply(id,identity('badge-applicant'));
  assert.equal(await admin.pendingCount(id,'admin'),'1');
  await assertFails(service(db).pendingCount(id,null));
  await assertFails(service(user('reader')).pendingCount(id,null));
  await admin.decide(id,'badge-applicant',identity('admin'),'accepted',1);
  assert.equal(await admin.pendingCount(id,'admin'),'');
});

test('approval sender settings, quotas and private receipts are inaccessible even to site admins', async () => {
  for (const db of [env.unauthenticatedContext().firestore(), user('reader'), user('admin')]) {
    for (const name of ['settings','quota','a'.repeat(64)]) {
      const target = doc(db,'approvalMail',name);
      await assertFails(getDoc(target));
      await assertFails(setDoc(target,{enabled:true,status:'queued'}));
    }
    await assertFails(getDocs(query(collection(db,'approvalMail'),limit(5))));
  }
});

test('approval template inputs are bounded plain text and only editable by admins',async()=>{
 const id='custom-approval';
 const config={templateId:1,welcome:'Welcome!',instructions:'Watch the tutorial.'};
 await admin.create({...projectData(id),approvalEmail:config});
 assert.deepEqual((await admin.get(id)).data().approvalEmail,config);
 await assertFails(service(user('reader')).update(id,{approvalEmail:config}));
 for(const unsafe of [{templateId:2},{to:'test'},{welcome:'www.fake.org'},{instructions:'https://fake.org'},{instructions:'x'.repeat(361)},{welcome:'Hello\r\nBcc'}])
  await assertFails(admin.update(id,{approvalEmail:{...config,...unsafe}}));
 await assertSucceeds(admin.update(id,{approvalEmail:{...config,welcome:'Thank you.'}}));
});

test('clients cannot see or forge mail and activity logs, including event history',async()=>{
 for(const db of [env.unauthenticatedContext().firestore(),user('reader'),user('admin')]){
  for(const path of ['emailLog','emailLog/example/events','activityLog','memberActivity']){
    const target=doc(db,path+'/example');
    await assertFails(getDoc(target));
    await assertFails(setDoc(target,{action:'signIn'}));
    await assertFails(getDocs(query(collection(db,path),limit(5))));
  }
 }
});

test('the directory grant cannot be created or self-assigned in the browser',async()=>{
 for(const db of [user('admin'), user('reader')]){
  for(const uid of ['admin','reader'])await assertFails(setDoc(doc(db,'projectAdmins',uid),{canBrowseSiteMembers:true},{merge:true}));
 }
});
