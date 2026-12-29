import { FieldPath } from 'firebase-admin/firestore';
import { authorize, batchRef, guardInput, requireThat, conflict } from './batches.mjs';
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
      if (released(batches.get(v.batch),v,input.admin) && matches(item,v))
        rows.push(comparison(item,v,input.admin));
    }
  }
  return {rows,next:docs.length > pageSize ? page.at(-1).id : null};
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
  const keys = ['action','admin','project','task','member',...(page ? ['after','filter'] : ['vote','revision'])];
  requireThat(Object.keys(input).every(k=>keys.includes(k)),400,'Invalid feedback request');
  const read = () => ctx.db.runTransaction(async tx=>{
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
