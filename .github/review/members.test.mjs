import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { projectMembers, siteMembers } from './members.mjs';
import { server } from './server.mjs';

assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(localhost|127\.0\.0\.1):\d+$/);
const app = initializeApp({ projectId: 'demo-dermlab' });
const db = getFirestore(app);
after(() => deleteApp(app));

async function fixture() {
  const project = randomUUID(), uid = randomUUID(), member = randomUUID();
  const user = {uid, email_verified:true, email:'admin@example.test'};
  const root = db.doc('projects/' + project);
  const grant = db.doc('projectAdmins/' + uid);
  const account = db.doc('profiles/' + uid);
  const profile = db.doc('profiles/' + member);
  const entry = root.collection('applications').doc(member);
  const current = {country:'GB',city:'London',phone:'+442079460123', agreement:{version:2, acceptedAt:new Date()}};
  const batch = db.batch();
  batch.set(root,{status:'active'}).set(grant,{}).set(account,current)
    .set(profile,{...current, firstName:'Current', lastName:'Name', institution:'Research Lab',
      qualification:{type:'resident',email:'member@lab.edu',specialty:'Other',specialtyOther:'Teledermatology',month:7,year:2090}})
    .set(profile.collection('media').doc('avatar'),{thumbnail:Buffer.from('test-image'),version:'private-id',original:'never expose'})
    .set(entry,{status:'accepted',firstName:'Old',qualification:{type:'medical'},decidedAt:new Date(2000),
      email:'member@example.test',answers:['sensitive'],decidedBy:'hidden'});
  await batch.commit();
  const service = projectMembers(db);
  return { user, project, grant, account, root, member, entry, service,
    request: (fields={}, actor=user) => service(actor,{project,...fields}) };
}

test('member lists and individual profiles verify admin privileges and exact project membership on each call', async () => {
  const {user, project, root, request, grant, member, account, entry} = await fixture();
  const outsider = randomUUID();
  const otherProject = randomUUID();
  await db.doc('projects/'+otherProject).set({status:'active'});
  await root.collection('reviewers').doc(member).set({});
  await root.collection('applications').doc(outsider).set({status:'pending'});
  const denied = (promise,status=403) => assert.rejects(promise,e=>e.status===status);
  for (const payload of [{}, {member}, {portraits:[member]}]) {
    await denied(request(payload,{...user,uid:member}));
    await denied(request(payload,{...user,email_verified:false}));
  }
  await denied(request({member,project:otherProject}),404);
  await denied(request({member:outsider}),404);
  for (const data of [{project:'a/b'},{member:'a/b'},{after:''},{portraits:[]},{portraits:[member, member]},
    {portraits:Array.from({length:51},()=>randomUUID())},{member,after:member},{member,original:true}])
    await denied(request(data),400);
  const rows = await request();
  assert.equal(rows.members.length,1);
  assert.deepEqual(rows.members[0],{id:member, firstName:'Current',lastName:'Name',institution:'Research Lab',
    role:'resident',other:'',inUS:false,joinedAt:2000,thumbnail:Buffer.from('test-image').toString('base64')});
  const details = await request({member});
  assert.equal(details.country,'GB');
  assert.equal(details.city,'London');
  assert.equal(details.phone,'+442079460123');
  assert.equal(details.approvedRole,'medical');
  assert.equal(details.institutionalEmail,'member@lab.edu');
  assert.equal(details.graduationMonth,7);
  assert.equal(details.specialty,'Teledermatology');
  assert.equal(details.joinedAt,2000);
  assert.doesNotMatch(JSON.stringify(details),/sensitive|private-id|never expose|hidden|agreement/);
  assert.deepEqual((await request({portraits:[member,outsider]})).portraits,[{id:member,thumbnail:details.thumbnail}]);
  await entry.update({status:'revoked',revokedAt:new Date()});
  await denied(request({member}),404);
  assert.deepEqual((await request()).members,[]);
  assert.deepEqual((await request({portraits:[member]})).portraits,[]);
  await account.update({phone:''});
  await denied(request());
  await account.update({phone:'+12025550111'});
  await grant.delete();
  await denied(request());
});

test('project activity needs the separate directory permission and active project membership on every page',async()=>{
  const {request,member,entry,grant}=await fixture();
  await db.doc('memberActivity/'+member).set({lastAt:new Date(8100)});
  const log=db.collection('activityLog');
  await log.add({uid:member,at:new Date(8100),action:'vote',source:'service',device:'android',answer:'yes',comment:'private-text'});
  const timeline=()=>request({member,activity:'all'});
  const denied=(promise,status=403)=>assert.rejects(promise,e=>e.status===status);
  await grant.update({canApproveOwnApplications:true});
  assert(!Object.hasOwn((await request()).members[0],'lastActive'));
  assert(!Object.hasOwn(await request({member}),'lastActive'));
  await denied(timeline());
  await grant.update({canBrowseSiteMembers:true});
  assert.equal((await request()).members[0].lastActive,8100);
  assert.equal((await request({member})).lastActive,8100);
  const page=await timeline();
  assert.equal(page.events[0].at,8100);
  assert.equal(page.events[0].device,'android');
  assert.doesNotMatch(JSON.stringify(page), /answer|private-text/);
  await denied(request({activity:'all'}),400);
  await denied(request({member:randomUUID(),activity:'all'}),404);
  await grant.update({canBrowseSiteMembers:false});
  await denied(timeline());
  await grant.update({canBrowseSiteMembers:true});
  await entry.update({status:'revoked'});
  await denied(timeline(),404);
});

test('accepted directory paginates without skipping or duplicating members and supports missing profiles',async()=>{
  const {request,root}=await fixture();
  const batch=db.batch();
  for(let n=0;n<46;n++)batch.set(root.collection('applications').doc('sample-'+n),{
    status: n===0?'rejected':'accepted',firstName:'Sample',lastName:String(n)});
  await batch.commit();
  const first=await request();
  assert.equal(first.members.length,40);
  const second=await request({after:first.next});
  assert.equal(second.members.length,6);
  assert.equal(second.next,null);
  const all=[...first.members,...second.members];
  assert.equal(new Set(all.map(m=>m.id)).size,46);
  assert.equal(all.find(m=>m.id==='sample-1').thumbnail,null);
  assert.equal(all.find(m=>m.id==='sample-1').inUS,null);
  assert.equal(all.find(m=>m.id==='sample-1').joinedAt,null);
  assert.equal((await request({member:'sample-1'})).phone,'');
});

test('the project roster distinguishes US, international and unknown without sharing addresses', async()=>{
  const {request,member}=await fixture();
  for (const [country, expected] of [['US',true],['CA',false],['GB',false],['',null],['XX',null]]) {
    await db.doc('profiles/'+member).update({country});
    const [row]=(await request()).members;
    assert.equal(row.inUS,expected);
    for(const key of ['country','state','city','phone','email']) assert.ok(!(key in row));
  }
});

test('the member endpoint is private, POST only, and rejects anonymous and cross-origin requests', async t=>{
  const {service,user,project}=await fixture();
  const api=server(async token=>{assert.equal(token,'fixture');return user},()=>assert.fail(),null,service);
  await new Promise(resolve=>api.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(r=>api.close(r)));
  const url='http://127.0.0.1:'+api.address().port+'/project-members';
  for(const [method,token,origin,status] of [['OPTIONS',false,'https://dermlab.ai',204],['GET',true,'https://dermlab.ai',405],
    ['POST',false,'https://dermlab.ai',401],['POST',true,'https://example.test',403],['POST',true,'https://dermlab.ai',200]]){
    const r=await fetch(url,{method,headers:{Origin:origin,'Content-Type':'application/json',...(token?{Authorization:'Bearer fixture'}:{})},
      body:method==='POST'?JSON.stringify({project}):undefined});
    assert.equal(r.status,status);
    assert.equal(r.headers.get('cache-control'),'private, no-store');
    if(status===200) assert.equal((await r.json()).members.length,1);
    else await r.body?.cancel();
  }
});

test('site membership needs an explicit current grant for both the list and each profile',async()=>{
 const {user,grant,account,member}=await fixture();
 const list=siteMembers(db);
 const denied=async(p,status=403)=>assert.rejects(p,e=>e.status===status);
 await grant.update({canApproveOwnApplications:true});
 await denied(list(user,{}));
 await denied(list(user,{member}));
 await denied(list(user,{canBrowseSiteMembers:true}),400);
 await grant.update({canBrowseSiteMembers:true});
 await denied(list({...user,email_verified:false},{}));
 for(const input of [{member:'x/y'},{after:'x/y'},{project:'anything'},{member,after:member},{sort:'id'},{private:true}])await denied(list(user,input),400);
 const stranger=randomUUID();
 await db.doc('profiles/'+stranger).set({firstName:'New',lastName:'Contributor',country:'CA',city:'Toronto',
   institution:'Example Lab',qualification:{type:'researcher',email:'hidden@example.org'},phone:'+12025550123'});
 await db.doc('memberActivity/'+stranger).set({lastAt:new Date(3000)});
 const found=await list(user,{member:stranger});
 assert.equal(found.lastActive,3000);
 assert.equal(found.city,'Toronto');
 assert.doesNotMatch(JSON.stringify(found),/email|phone|hidden|agreement|answer|token|private/i);
 const details=await list(user,{member});
 assert.equal(details.graduationMonth,7);
 assert.equal(details.thumbnail,Buffer.from('test-image').toString('base64'));
 const root=db.collection('profiles');
 const batch=db.batch();
 const start='zz'+randomUUID();
 for(let i=0;i<43;i++)batch.set(root.doc(start+'-'+i),{firstName:'Contributor',lastName:String(i)});
 await batch.commit();
 const page=await list(user,{after:start});
 assert.equal(page.members.length,40);
 assert.ok(page.next);
 assert.doesNotMatch(JSON.stringify(page),/email|phone|hidden|agreement|answer|token|private/i);
 const another=await list(user,{after:page.next});
 assert.equal(another.members.filter(x=>x.id.startsWith(start)).length,3);
 await grant.update({canBrowseSiteMembers:false});
 await denied(list(user,{after:page.next}));
 await denied(list(user,{member:stranger}));
 await grant.update({canBrowseSiteMembers:true});
 await account.update({country:''});
 await denied(list(user,{}));
 await grant.delete();
 await denied(list(user,{}));
});

test('approved member progress uses compatible tutorial receipts and independent submitted reviews across pages', async () => {
  const { user, project, root, grant, member, entry } = await fixture();
  const read = projectMembers(db, { [project]: [{id:'relevance'}] });
  const list = (fields={}) => read(user, {project, ...fields});
  const ref = root.collection('tasks').doc('relevance');
  const media = 'a'.repeat(64);
  const previous = 'b'.repeat(64);
  const tutorialUrl = 'gs://dermlab-223b5-derm1m-archive/tutorials/' + project + '/relevance/' + media + '.mp4';
  const receipt = id => ref.collection('acknowledgements').doc(id);
  const count = id => ref.collection('totals').doc(id);
  const completed = hash => ({ requirements:{watchTutorial:{
    mediaHash:hash, revision:1, watchedMs:10000, durationMs:10000, completedAt:new Date(),
  }}});
  await ref.set({tutorialUrl, tutorialCompatibility:{tutorialUrl,completedMedia:[previous]}});
  await receipt(member).set({version:1, revision:1});
  await ref.collection('tutorialProgress').doc(member).collection('versions').doc(media).set({watchedMs:5000});
  const status = async () => {
    const {tracking,members} = await list();
    assert.equal(tracking,true);
    assert.doesNotMatch(JSON.stringify(members), /mediaHash|watchedMs|completedAt|requirements|count|private-id/);
    return [members[0].onboarded,members[0].reviewed];
  };
  assert.deepEqual(await status(), [false,false]);
  await count(member).set({count:2});
  assert.deepEqual(await status(), [false,true]);
  await receipt(member).set(completed(previous));
  assert.deepEqual(await status(), [true,true]);
  await ref.update({tutorialCompatibility:null});
  assert.deepEqual(await status(), [false,true]);
  await receipt(member).set(completed(media));
  await count(member).set({count:0});
  assert.deepEqual(await status(), [true,false]);
  await receipt(member).update({'requirements.watchTutorial.watchedMs':400});
  assert.deepEqual(await status(), [false,false]);
  const batch = db.batch();
  for (let i=0; i<42; i++) {
    const id='person-'+String(i).padStart(2,'0');
    batch.set(root.collection('applications').doc(id),{status:'accepted'});
    batch.set(receipt(id),completed(media));
    if (i%2) batch.set(count(id),{count:i});
  }
  batch.set(entry,{status:'accepted',revokedAt:new Date()});
  await batch.commit();
  const first = await list();
  const second = await list({after:first.next});
  const people = [...first.members,...second.members];
  assert.equal(people.length,42);
  assert.equal(people.filter(person=>person.onboarded).length,42);
  assert.equal(people.filter(person=>person.reviewed).length,21);
  assert(!people.some(person=>person.id===member));
  await grant.delete();
  await assert.rejects(list({after:first.next}), error=>error.status===403);
});

test('activity history isolates members, paginates equal timestamps and applies action and day filters before limiting',async()=>{
  const {user,member,grant,account,request}=await fixture();
  const denied=(promise,status=403)=>assert.rejects(promise,e=>e.status===status);
  const other=randomUUID();
  const log=db.collection('activityLog');
  const load=(input={},actor=user)=>siteMembers(db)(actor,{member,activity:'all',...input});
  await denied(load());
  await denied(request({member,activity:'all'}));
  await grant.update({canBrowseSiteMembers:true});
  await denied(load({}, {...user,email_verified:false}));
  await denied(load({member:other}),404);
  await denied(siteMembers(db)(user,{activity:'all'}),400);
  for (const input of [{after:'../secrets'},{from:0},{until:8000},{from:-1,until:3000},
    {from:0,until:999999999},{from:4000,until:3000},{activity:'constructor'},
    {activity:['signins']},{activity:null},{uid:other},{limit:5000}]) await denied(load(input),400);
  assert.deepEqual(await load(),{events:[],next:null});
  const batch=db.batch();
  const create=(id,fields)=>batch.create(log.doc(id),{uid:member,at:new Date(5000),source:'service',action:'vote',
    project:'derm1m-review',userEmail:'hidden@example.test',photo:'secret',answer:'yes',comment:'private',...fields});
  // 32 entries with a single timestamp straddle the page boundary.
  for(let i=0;i<32;i++)create(member+'-'+String(i).padStart(2,'0'),{commented:i===31});
  create(member+'-late',{at:new Date(4500),action:'lateVote'});
  create(member+'-undo',{at:new Date(4000),action:'undo'});
  create(member+'-signin',{at:new Date(3000),source:'firebase',action:'signIn',device:'iphone',project:null});
  create(member+'-browser',{at:new Date(2500),source:'browser',action:'session',project:null});
  create(member+'-unknown',{at:new Date(2000),action:'private',device:'hidden@example.test',project:'../secret'});
  create(other,{uid:other,at:new Date(7000)});
  await batch.commit();
  const first=await load();
  assert.equal(first.events.length,30);
  assert.equal(first.next,member+'-02');
  assert.deepEqual(first.events[0],{at:5000,source:'service',label:'Reviewed a photo',commented:true,project:'derm1m-review'});
  await log.doc().set({uid:member,source:'browser',action:'home',at:new Date(5100)});
  const second=await load({after:first.next});
  assert.equal(second.next,null);
  assert.deepEqual(second.events.map(x=>x.at),[5000,5000,4500,4000,3000,2500,2000]);
  assert.equal(second.events.at(-1).label,'Other activity');
  assert.doesNotMatch(JSON.stringify([first,second]),/hidden@example|secret|private|userEmail|answer|token/);
  assert.deepEqual((await load({activity:'signins'})).events,[{at:3000,source:'firebase',device:'iphone',label:'Signed in'}]);
  assert.deepEqual((await load({activity:'account'})).events.map(x=>x.at),[5100,2500]);
  assert.deepEqual((await load({activity:'reviews',from:4000,until:5000})).events.map(x=>x.at),[4500,4000]);
  assert.deepEqual((await load({from:2000,until:4000})).events.map(x=>x.at),[3000,2500,2000]);
  assert.equal((await load({activity:'admin'})).events.length,0);
  const adminEvents=db.batch();
  for(let i=0;i<35;i++)adminEvents.create(log.doc(member+'-admin-'+String(i).padStart(2,'0')),
    {uid:member,at:new Date(8000),source:'service',action:['memberProfile','processMap','admin'][i%3]});
  await adminEvents.commit();
  const admins=await load({activity:'admin',from:8000,until:9000});
  assert.equal(admins.next,member+'-admin-05');
  assert.equal(admins.events[0].label,'Viewed the photo review process map');
  const last=await load({activity:'admin',after:admins.next});
  assert.equal(last.events.length,5);
  assert.equal(last.next,null);
  await denied(load({after:other}),400);
  await denied(load({after:randomUUID()}),400);
  await denied(load({after:first.next,activity:'signins'}),400);
  await denied(load({after:first.next,from:0,until:4800}),400);
  await grant.update({canBrowseSiteMembers:false});
  await denied(load({after:first.next}));
  await grant.update({canBrowseSiteMembers:true});
  await account.update({country:''});
  await denied(load());
});

test('member history requires the site grant, logs the read and stays private over HTTP',async t=>{
  const {user,member,grant}=await fixture();
  const {activity}=await import('./activity.mjs');
  const api=server(async()=>user,null,null,null,null,{siteMembers:siteMembers(db),activity:activity(db)});
  await new Promise(resolve=>api.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(r=>api.close(r)));
  const url='http://127.0.0.1:'+api.address().port+'/site-members';
  const read=async(origin,auth,expected)=>{
    const response=await fetch(url,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json','User-Agent':'Mozilla/5.0 (Windows NT 10.0)',
      ...(auth?{Authorization:'Bearer test'}:{})},body:JSON.stringify({member,activity:'all'})});
    assert.equal(response.status,expected);
    assert.equal(response.headers.get('Cache-Control'),'private, no-store');
    if(expected===200)assert.deepEqual(await response.json(),{events:[],next:null});
    else await response.body.cancel();
  };
  await read('https://dermlab.ai',false,401);
  await read('https://dermlab.ai',true,403);
  await grant.update({canBrowseSiteMembers:true});
  await read('https://example.test',true,403);
  await read('https://dermlab.ai',true,200);
  const recorded=await db.collection('activityLog').where('uid','==',user.uid).get();
  assert.deepEqual(recorded.docs.map(doc=>doc.get('action')),['siteMemberActivity']);
  assert.equal(recorded.docs[0].get('device'),'computer');
  assert(!JSON.stringify(recorded.docs[0].data()).includes(member));
});

test('online status uses recent server timestamps, expires and signs out without creating pulse history', async()=>{
  const {user,grant,request,member,account} = await fixture();
  const {activity}=await import('./activity.mjs');
  let now = Date.now();
  const client=activity(db,()=>now);
  const person={uid:member,auth_time:Math.floor(now/1000)};
  const own=db.doc('memberActivity/'+member);
  const site=siteMembers(db,()=>now);
  const poll = (fields={})=>site(user,{presence:true,...fields});
  const denied=(p,status=403)=>assert.rejects(p,e=>e.status===status);
  await denied(poll());
  for (const invalid of [{uid:user.uid},{project:'test'},{lastAt:now},{device:'iphone'}])
    await denied(client.client(person,{action:'presence',...invalid}),400);
  await client.client(person,{action:'presence'});
  assert.equal((await request({member})).online,undefined);
  await grant.update({canBrowseSiteMembers:true});
  assert.equal((await request({member})).online,true);
  assert.equal((await site(user,{member})).online,true);
  await denied(poll({member}),400);
  await denied(poll({after:'a/b'}),400);
  const at=(await own.get()).get('lastAt');
  const find = async()=> (await poll()).online.find(p=>p.id===member);
  now=at.toMillis()+5000;
  await client.client(person,{action:'presence'});
  assert((await own.get()).get('lastAt').isEqual(at));
  assert.equal((await db.collection('activityLog').where('uid','==',member).get()).size,0);
  assert.deepEqual(await find(),{id:member,lastActive:at.toMillis()});
  now=at.toMillis()+120000;
  assert.equal(await find(),undefined);
  now=at.toMillis()+2000;
  await client.client(person,{action:'signOutRequested'});
  assert.equal(await find(),undefined);
  assert.equal((await request({member})).online,undefined);
  await account.update({phone:''});
  await denied(poll());
});

test('online pages limit reads and preserve timestamp ties across cursors',async()=>{
  const {grant,user}=await fixture();
  await grant.update({canBrowseSiteMembers:true});
  const now=Date.UTC(2090,7,22);
  const write=db.batch();
  for(let i=0;i<105;i++)
    write.set(db.doc('memberActivity/'+randomUUID()),{lastAt:new Date(now-1000),private:'hidden'});
  await write.commit();
  const site=siteMembers(db,()=>now);
  const a=await site(user,{presence:true});
  const b=await site(user,{presence:true,after:a.next});
  assert.equal(a.online.length,100);
  assert.equal(b.next,null);
  assert.equal(new Set([...a.online,...b.online].map(p=>p.id)).size,105);
  assert.doesNotMatch(JSON.stringify(a),/hidden/);
  await grant.update({canBrowseSiteMembers:false});
  await assert.rejects(site(user,{presence:true,after:a.next}),e=>e.status===403);
});
