import { conversationRefs } from './activity.mjs';
import { FieldPath } from 'firebase-admin/firestore';
import { authorize, batchRef, guardInput, requireThat, conflict, versionRef } from './batches.mjs';
import { evaluateRequirements } from './requirements.mjs';
import { hash } from './policy.mjs';

export const feedbackRef = (root, member) => root.collection('memberFeedback').doc(member);
export function feedbackSummary(ref, record, decision) {
  const {seconds,nanoseconds} = decision;
  return {
    visible: record?.visible === true && decision.isEqual(record.decidedAt),
    revision: hash(JSON.stringify([ref.path,seconds,nanoseconds,record?.change || null])),
  };
}

export async function hasFeedback(ctx,tx,task,decision) {
  const ref = feedbackRef(ctx.root,ctx.user.uid);
  const setting = (await tx.get(ref)).data();
  if (!decision?.isEqual || !feedbackSummary(ref,setting,decision).visible) return false;
  const receipt = await tx.get(ctx.ref.collection('acknowledgements').doc(ctx.user.uid));
  return evaluateRequirements(ctx,task,receipt.data()).ready;
}

// A member may only ask for their own receipts. The operator path requires
// both a live admin grant and the independent site directory capability.
async function access(ctx,tx,input) {
  const {task,operator,decidedAt} = await authorize(ctx,tx,input.admin);
  if (input.admin) {
    requireThat(operator);
    const uid = guardInput(input.member,/^[a-zA-Z0-9_-]{1,128}$/);
    const application = (await tx.get(ctx.root.collection('applications').doc(uid))).data();
    requireThat(application?.status === 'accepted' && !application.revokedAt && application.decidedAt);
    return uid;
  }
  requireThat(!Object.hasOwn(input,'member') && await hasFeedback(ctx,tx,task,decidedAt));
  return ctx.user.uid;
}

const binary = answer => answer === 'yes' || answer === 'no';
const identifier = id => guardInput(id,/^[a-f0-9]{64}$/);
function eligible(v,uid) {
  return v?.uid === uid && v.active === true && v.counted !== false &&
    v.outcome === 'overturned' && binary(v.answer) && (binary(v.final) || v.final === 'exclude') &&
    (v.sameTier || (v.higherTier && binary(v.final) && v.answer !== v.final));
}

function matches(item,v) {
  return item?.tier === 0 && item.id === v.photo && item.state?.final === v.final &&
    item.votes?.length === v.decisionActions?.length && item.votes.every((entry,i)=>entry.id === v.decisionActions[i]) &&
    item.votes.some(entry=>entry.id === v.id && entry.uid === v.uid && entry.answer === v.answer);
}

// A correction or re-finalization invalidates an open comparison, even if
// it arrived at the same final answer via a different sequence of votes.
const revision = v => hash(JSON.stringify([v.id,v.answer,v.final,v.decisionActions]));
const released = (batch,v,admin) => batch?.openedAt && batch.version === v.version &&
  batch.revision === v.revision && (batch.status === 'open' || batch.status === 'complete' ||
    (admin && batch.status === 'paused'));

function comparison(item,v,admin) {
  const same = v.overturns.find(reason=>reason.kind === 'same-tier');
  return {
    vote:v.id, revision:revision(v), at:v.at.toMillis(), answer:v.answer, final:v.final,
    sameTier:same?.decision || null, higherTier:!!v.higherTier,
    // Only the operator can inspect the ordered anonymous vote path.
    ...(admin ? {path:item.votes.map(entry=>({
      tier:entry.tier,answer:entry.answer,selected:entry.id === v.id,
    }))} : {}),
  };
}

const pageSize = 12;
async function list(ctx,tx,input,uid) {
  const {filter = 'all',after} = input;
  requireThat(['all','sameTier','higherTier'].includes(filter),400,'Invalid filter');
  const votes = ctx.ref.collection('votes');
  let query = votes.where('uid','==',uid).where('active','==',true)
    .where('outcome','==','overturned');
  if (filter !== 'all') query = query.where(filter,'==',true);
  query = query.orderBy('at','desc').orderBy(FieldPath.documentId(),'desc');
  if (after !== undefined) {
    const anchor = await tx.get(votes.doc(identifier(after)));
    const v = anchor.data();
    conflict(v?.uid === uid && v.at?.toMillis && (filter === 'all' || v[filter] === true));
    query = query.startAfter(anchor);
  }
  // Keep scans bounded even when many sampled first-round decisions are pending.
  const docs = (await tx.get(query.limit(pageSize+1))).docs;
  const page = docs.slice(0,pageSize);
  const candidates = page.filter(doc=>eligible(doc.data(),uid)).map(doc=>({...doc.data(),id:doc.id}));
  return {
    rows:await comparisons(ctx,tx,candidates,input.admin),
    next:docs.length > pageSize ? page.at(-1).id : null,
  };
}

async function comparisons(ctx,tx,candidates,admin,allowPaused=admin) {
  const batches = new Map();
  const items = candidates.map(v=>{
    const ref = batchRef(ctx,v.batch);
    batches.set(ref.id,ref);
    return ref.collection('items').doc(v.photo);
  });
  const rows = [];
  if (items.length) {
    const [records,images] = await Promise.all([
      tx.getAll(...batches.values(),{fieldMask:['status','version','revision','openedAt']}),
      tx.getAll(...items,{fieldMask:['tier','id','votes','state.final']}),
    ]);
    for (const record of records) batches.set(record.id,record.data());
    for (const [i,v] of candidates.entries()) {
      const item = images[i].data();
      if (released(batches.get(v.batch),v,allowPaused) && matches(item,v))
        rows.push(comparison(item,v,admin));
    }
  }
  return rows;
}

// A direct message holds only the receipt references. No transferable
// image links or permission to browse the member's other votes are issued.
const shape=(obj,keys)=>!!obj && typeof obj==='object' && !Array.isArray(obj) &&
  Object.keys(obj).length===keys.length && keys.every(k=>Object.hasOwn(obj,k));

async function selectedRows(ctx,tx,uid,items,admin) {
  const votes=ctx.ref.collection('votes');
  const docs=await tx.getAll(...items.map(item=>votes.doc(item.vote)));
  const live=[];
  for (const [i,doc] of docs.entries()) {
    const v=doc.data();
    if (eligible(v,uid) && v.id===doc.id && revision(v)===items[i].revision) live.push(v);
  }
  // Paused work is never shared, even if the sender can inspect it.
  return comparisons(ctx,tx,live,admin,false);
}

export async function prepareAttachment(ctx,tx,peer,input) {
  requireThat(shape(input,['task','items']) &&
    Object.hasOwn(ctx.projects,ctx.root.id) && ctx.projects[ctx.root.id].some(task=>task.id===input.task) &&
    Array.isArray(input.items) && input.items.length>0 && input.items.length<=20,400,'Invalid selection');
  const items=input.items.map(row=>{
    requireThat(shape(row,['vote','revision']),400,'Invalid selection');
    return {vote:identifier(row.vote),revision:identifier(row.revision)};
  });
  requireThat(new Set(items.map(item=>item.vote)).size===items.length,400,'Repeated photo');
  const review={...ctx,ref:ctx.root.collection('tasks').doc(input.task)};
  const {operator}=await authorize(review,tx,true);
  requireThat(operator);
  const recipient={...review,user:{uid:peer}};
  const {task,decidedAt}=await authorize(recipient,tx,false);
  await requireTraining(recipient,tx,task);
  const rows=await selectedRows(review,tx,peer,items,false);
  requireThat(rows.length===items.length,409,'Review the selected photos again.');
  return {task:input.task,items,decidedAt};
}

async function requireTraining(ctx,tx,task) {
  const receipt=await tx.get(ctx.ref.collection('acknowledgements').doc(ctx.user.uid));
  requireThat(evaluateRequirements(ctx,task,receipt.data()).ready);
}

async function shared(ctx,tx,input,page) {
  const {message,admin}=input;
  requireThat(shape(message,['entry','peer']) && !Object.hasOwn(input,'member') &&
    !Object.hasOwn(input,'after') && !Object.hasOwn(input,'filter'),400,'Invalid selection');
  const peer=guardInput(message.peer,/^[a-zA-Z0-9_-]{1,128}$/);
  const uid=ctx.user.uid;
  requireThat(peer!==uid);
  const sender=admin?uid:peer;
  const recipient=admin?peer:uid;
  const {ref,block}=conversationRefs(ctx.db,ctx.root.id,uid,peer);
  const [thread,entry,restriction]=await tx.getAll(ref,ref.collection('entries').doc(identifier(message.entry)),block);
  const data=entry.get('feedback');
  requireThat(thread.get('members')?.includes(uid) && thread.get('members')?.includes(peer) &&
    !restriction.get('by')?.length && entry.get('sender')===sender && !entry.get('feedbackStoppedAt') &&
    data?.task===ctx.ref.id && data.items?.length);
  const operator=await authorize({...ctx,user:{uid:sender}},tx,true);
  requireThat(operator.operator);
  const member={...ctx,user:{uid:recipient}};
  const {task,decidedAt}=await authorize(member,tx,false);
  requireThat(decidedAt.isEqual(data.decidedAt));
  await requireTraining(member,tx,task);
  if (page) {
    const rows=await selectedRows(ctx,tx,recipient,data.items,admin);
    if (admin || !rows.length) return {rows,next:null};
    // Copy only the normal prompt and answer controls. Do not create a
    // review session, reserve an assignment, or return a live queue token.
    const version=await tx.get(versionRef(ctx.ref,task.activeVersion));
    const question=task.displayQuestion || version.get('question');
    const choices=version.get('presentation.choices');
    requireThat(question && Array.isArray(choices));
    return {rows,next:null,practice:{question,choices}};
  }
  requireThat(data.items.some(item=>item.vote===input.vote && item.revision===input.revision));
  return selected(ctx,tx,{...input,admin:false},recipient);
}

async function selected(ctx,tx,input,uid) {
  const doc = await tx.get(ctx.ref.collection('votes').doc(identifier(input.vote)));
  const v = doc.data();
  conflict(eligible(v,uid) && v.id === doc.id && revision(v) === identifier(input.revision));
  const ref = batchRef(ctx,v.batch);
  const [batch,photo] = await tx.getAll(ref,ref.collection('items').doc(v.photo));
  const item = photo.data();
  conflict(released(batch.data(),v,input.admin) && matches(item,v));
  return {batch:ref.id,item};
}

export async function feedback(ctx,input) {
  const page = input.action === 'feedback';
  const keys = ['action','admin','project','task','member','message',...(page ? ['after','filter'] : ['vote','revision'])];
  requireThat(Object.keys(input).every(k=>keys.includes(k)),400,'Invalid feedback request');
  const read = () => ctx.db.runTransaction(async tx=>{
    if (Object.hasOwn(input,'message')) return shared(ctx,tx,input,page);
    const uid = await access(ctx,tx,input);
    return page ? list(ctx,tx,input,uid) : selected(ctx,tx,input,uid);
  },{readOnly:true});
  if (page) return read();
  const {batch,item} = await read();
  if (input.action === 'feedbackCheck') return {current:true};
  const bytes = await ctx.store.preview(ctx.bucket,batch,item);
  const fresh = await read();
  conflict(fresh.batch === batch && fresh.item.id === item.id && fresh.item.generation === item.generation);
  return bytes;
}
