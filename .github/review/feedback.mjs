import { conversationRefs } from './activity.mjs';
import { FieldPath } from 'firebase-admin/firestore';
import { authorize, batchRef, guardInput, requireThat, conflict, versionRef } from './batches.mjs';
import { evaluateRequirements } from './requirements.mjs';
import { advance, hash, initial } from './policy.mjs';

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
function eligible(v,uid,expanded=false) {
  if (v?.uid !== uid || v.active !== true) return false;
  if (expanded) return ['yes','no','unsure','exclude'].includes(v.answer) &&
    (v.counted !== false || (v.outcome === 'credit-only' && (v.route === 'late' || !!v.detachedBy)));
  return v.counted !== false &&
    v.outcome === 'overturned' && binary(v.answer) && (binary(v.final) || v.final === 'exclude') &&
    (v.sameTier || (v.higherTier && binary(v.final) && v.answer !== v.final));
}

function matches(item,v,allowOpen) {
  if (!item || item.id !== v.photo || !Array.isArray(item.votes)) return false;
  const final=item.state?.final;
  if (item.tier === 0 ? !(binary(final) || final === 'exclude')
    : !allowOpen || ![1,2,3,4].includes(item.tier) || final) return false;
  // Late and detached receipts belong to the reviewer but never to the deciding path.
  if (v.counted === false) return !item.votes.some(entry=>entry.id === v.id);
  if (!item.votes.some(entry=>entry.id === v.id && entry.uid === v.uid && entry.answer === v.answer &&
      entry.tier === v.tier)) return false;
  if (item.tier !== 0) return !v.final;
  return final === v.final && item.votes.length === v.decisionActions?.length &&
    item.votes.every((entry,i)=>entry.id === v.decisionActions[i]);
}

// A correction or re-finalization invalidates an open comparison, even if
// it arrived at the same final answer via a different sequence of votes.
// Retain existing finalized attachment keys. Open and credit-only receipts
// have no decisionActions of their own, so bind them to the current path.
const revision = (v,item) => hash(JSON.stringify(v.counted !== false && item.tier === 0
  ? [v.id,v.answer,v.final,v.decisionActions]
  : [v.id,v.answer,v.counted !== false,item.tier,item.state?.final,item.votes.map(entry=>entry.id)]));
const released = (batch,v,admin) => batch?.openedAt && batch.version === v.version &&
  batch.revision === v.revision && (batch.status === 'open' || batch.status === 'complete' ||
    (admin && batch.status === 'paused'));

// Replay the pinned policy. A sample preserves that tier's decision even
// when a later tier changes the outcome. An escalation alone has no verdict.
function votePath(item,v,batch,definition) {
  let state={...initial,step:definition.first.initial};
  return item.votes.map(entry=>{
    conflict(entry.tier===state.tier);
    state=advance({...state,id:item.id},entry.answer,batch,definition);
    const final=state.final || (state.route==='sample' && state.target);
    return {tier:entry.tier,answer:entry.answer,selected:entry.id===v.id,...(final ? {final} : {})};
  });
}

function comparison(item,v,batch,definition,admin) {
  const receipt={vote:v.id,revision:revision(v,item),at:v.at.toMillis(),answer:v.answer,
    ...(v.counted===false ? {creditOnly:true} : {})};
  const path=votePath(item,v,batch,definition);
  if (!admin) {
    // Limit both personal feedback and shared practice to the tier on this
    // receipt. Never fall back to the photo's eventual result on escalation.
    const final=path.find(entry=>entry.tier===v.tier && entry.final)?.final || null;
    return {...receipt,scope:'tier',final,sameTier:v.sameTier ? final : null};
  }
  const same = v.overturns?.find(reason=>reason.kind === 'same-tier');
  return {
    ...receipt,final:item.state?.final || null,
    sameTier:same?.decision || null, higherTier:!!v.higherTier,
    path,paused:batch.status==='paused',
  };
}

const pageSize = 12;
async function list(ctx,tx,input,uid) {
  const {filter:requested = 'all',after,sort='newest'} = input;
  requireThat(sort==='newest' || sort==='oldest',400,'Invalid sort order');
  const direction=sort==='oldest'?'asc':'desc';
  const expanded=['photos','yes','no','unsure'].includes(requested);
  requireThat(expanded || ['all','sameTier','higherTier'].includes(requested),400,'Invalid filter');
  // Restrict the query itself so even the page cursor and empty states
  // cannot disclose an overturn based only on a later tier.
  if (!input.admin) requireThat(requested==='all' || requested==='sameTier');
  const filter=input.admin ? requested : 'sameTier';
  const votes = ctx.ref.collection('votes');
  let query = votes.where('uid','==',uid).where('active','==',true);
  if (expanded) {
    if (filter!=='photos') query=query.where('answer','==',filter);
  } else {
    query=query.where('outcome','==','overturned');
    if (filter !== 'all') query = query.where(filter,'==',true);
  }
  query = query.orderBy('at',direction).orderBy(FieldPath.documentId(),direction);
  if (after !== undefined) {
    const anchor = await tx.get(votes.doc(identifier(after)));
    const v = anchor.data();
    conflict(v?.uid === uid && v.active === true && v.at?.toMillis && (expanded
      ? filter==='photos' || v.answer===filter
      : v.outcome==='overturned' && (filter==='all' || v[filter]===true)));
    query = query.startAfter(anchor);
  }
  // Keep scans bounded even when many sampled first-round decisions are pending.
  const docs = (await tx.get(query.limit(pageSize+1))).docs;
  const page = docs.slice(0,pageSize);
  const candidates = page.filter(doc=>eligible(doc.data(),uid,expanded) && doc.get('id')===doc.id)
    .map(doc=>doc.data());
  return {
    rows:await comparisons(ctx,tx,candidates,input.admin),
    next:docs.length > pageSize ? page.at(-1).id : null,
  };
}

async function comparisons(ctx,tx,candidates,admin,allowOpen=admin) {
  const batches = new Map();
  const items = candidates.map(v=>{
    const ref = batchRef(ctx,v.batch);
    batches.set(ref.id,ref);
    return ref.collection('items').doc(v.photo);
  });
  const rows = [];
  if (items.length) {
    const versions = [...new Set(candidates.map(v=>v.version))].map(n=>versionRef(ctx.ref,n));
    const [records,images,policies] = await Promise.all([
      tx.getAll(...batches.values(),{fieldMask:['status','version','revision','openedAt','seed','samplePercent']}),
      tx.getAll(...items,{fieldMask:['tier','id','votes','state.final']}),
      tx.getAll(...versions,{fieldMask:['first']}),
    ]);
    const definitions=new Map(policies.map(doc=>[doc.id,doc.data()]));
    for (const record of records) batches.set(record.id,record.data());
    for (const [i,v] of candidates.entries()) {
      const item = images[i].data();
      const batch=batches.get(v.batch);
      const definition=definitions.get(String(v.version));
      if (definition?.first && released(batch,v,allowOpen) && matches(item,v,allowOpen))
        rows.push(comparison(item,v,batch,definition,admin));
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
    if (eligible(v,uid,true) && v.id===doc.id) live.push(v);
  }
  // Paused work is never shared, even if the sender can inspect it.
  const expected=new Map(items.map(item=>[item.vote,item.revision]));
  const rows=await comparisons(ctx,tx,live,admin,false);
  return rows.filter(row=>expected.get(row.vote)===row.revision);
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
  return selected(ctx,tx,{...input,admin:false},recipient,true);
}

async function selected(ctx,tx,input,uid,attachment=false) {
  const doc = await tx.get(ctx.ref.collection('votes').doc(identifier(input.vote)));
  const v = doc.data();
  conflict(eligible(v,uid,input.admin===true || attachment) && v.id === doc.id);
  conflict(input.admin===true || attachment || v.sameTier===true);
  const ref = batchRef(ctx,v.batch);
  const [batch,photo] = await tx.getAll(ref,ref.collection('items').doc(v.photo));
  const item = photo.data();
  conflict(released(batch.data(),v,input.admin) && matches(item,v,input.admin) &&
    revision(v,item) === identifier(input.revision));
  return {batch:ref.id,item};
}

export async function feedback(ctx,input) {
  requireThat(input.admin===undefined || typeof input.admin==='boolean',400,'Invalid feedback request');
  const page = input.action === 'feedback';
  const keys = ['action','admin','project','task','member','message',...(page ? ['after','filter'] : ['vote','revision'])];
  if (page && input.admin && !Object.hasOwn(input,'message')) keys.push('sort');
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
