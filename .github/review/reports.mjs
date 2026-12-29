import { isDeepStrictEqual } from 'node:util';
import { FieldPath, Timestamp } from 'firebase-admin/firestore';
import { authorize, batchRef, guardInput, requireThat, versionRef } from './batches.mjs';
import { replay, withoutVote } from './policy.mjs';

const checkAdmin = (ctx) => ctx.db.runTransaction((tx) => authorize(ctx, tx, true));
const identifier = (value) => guardInput(value, /^[a-f0-9]{64}$/);
const reviewer = (value) => guardInput(value, /^[^/]{1,128}$/);
const dated = (doc) => ({
  ...doc.data(),
  at: doc.data().at.toMillis(),
  undoneAt: doc.data().undoneAt?.toMillis() || null,
  ...(doc.get('invalidatedAt') ? { invalidatedAt:doc.get('invalidatedAt').toMillis() } : {}),
});

export async function report(ctx, input) {
  await checkAdmin(ctx);
  const { uid, batch, outcome, from, to, cursor, sort = 'newest' } = input;
  requireThat(sort === 'newest' || sort === 'oldest', 400, 'Invalid review order');
  const direction = sort === 'oldest' ? 'asc' : 'desc';
  const votes = ctx.ref.collection('votes');
  let query = votes;
  if (uid) query = query.where('uid', '==', reviewer(uid));
  if (batch) query = query.where('batch', '==', batchRef(ctx, batch).id);
  if (outcome === 'reversed') query = query.where('active', '==', false);
  else {
    query = query.where('active', '==', true);
    if (outcome === 'sameTier' || outcome === 'higherTier') query = query.where(outcome, '==', true);
    else if (outcome)
      query = query.where(
        'outcome',
        '==',
        guardInput(outcome, /^(pending|overturned|credit-only|agreed|unsure|excluded)$/),
      );
  }
  // Apply the order and date range to the full result before paging.
  // Firestore merges each equality filter's index for this direction.
  // Include the document ID to break ties without losing timestamp precision.
  for (const boundary of [from, to]) {
    if (boundary !== undefined && boundary !== null && boundary !== '') {
      requireThat(Number.isSafeInteger(boundary) && boundary >= -62135596800000 &&
        boundary < 253402300800000, 400, 'Invalid date');
    }
  }
  query = query.orderBy('at', direction).orderBy(FieldPath.documentId(), direction);
  const start = typeof from === 'number' ? Timestamp.fromMillis(from) : null;
  const end = typeof to === 'number' ? Timestamp.fromMillis(to) : null;
  if (cursor) {
    const prior = await votes.doc(identifier(cursor)).get();
    requireThat(prior.exists && prior.get('at') instanceof Timestamp, 400, 'Invalid cursor');
    const at = prior.get('at').toMillis();
    requireThat((!start || at >= from) && (!end || at < to), 400, 'Invalid date range');
    query = query.startAfter(prior);
  } else if (direction === 'asc' && start) query = query.startAt(start);
  else if (direction === 'desc' && end) query = query.startAfter(end);
  if (direction === 'asc' && end) query = query.endBefore(end);
  if (direction === 'desc' && start) query = query.endAt(start);
  const page = await query.limit(51).get();
  const rows = page.docs.slice(0, 50).map(dated);
  // An administrator can also be the final adjudicator. Never disclose an
  // undecided photo's earlier answers, even via a previously reversed entry.
  const pending = rows.filter((row) => !row.final || !row.active);
  if (pending.length) {
    const refs = pending.map((row) => batchRef(ctx, row.batch).collection('items').doc(row.photo));
    const states = await ctx.db.getAll(...refs, { fieldMask: ['tier'] });
    for (const [i, doc] of states.entries()) {
      if (doc.data()?.tier === 0) continue;
      const row = pending[i];
      row.hidden = true;
      delete row.answer;
      delete row.overturns;
      delete row.final;
      delete row.photo;
      delete row.reason;
      delete row.decisionActions;
    }
  }
  const names = new Map();
  const users = [...new Set(rows.map((r) => r.uid))];
  if (users.length) {
    const people = await ctx.db.getAll(...users.map((id) => ctx.db.collection('profiles').doc(id)), {
      fieldMask: ['firstName', 'lastName'],
    });
    for (const p of people) if (p.exists) names.set(p.id, p.data().firstName + ' ' + p.data().lastName);
  }
  const data = uid && (await ctx.ref.collection('totals').doc(uid).get()).data();
  // Per-reviewer correction pointers are private to the assignment service.
  const { reviewLast, adjudicationLast, ...totals } = data || {};
  return {
    rows: rows.map((r) => ({ ...r, name: names.get(r.uid) || r.uid })),
    totals,
    cursor: page.size > 50 ? page.docs[49].id : null,
  };
}

export async function reconcile(ctx, input) {
  await checkAdmin(ctx);
  const uid = reviewer(input.uid);
  const totals = ctx.ref.collection('totals').doc(uid);
  const votes = ctx.ref.collection('votes').where('uid', '==', uid).where('active', '==', true);
  const queries = {
    count: votes,
    creditOnly: votes.where('outcome', '==', 'credit-only'),
    overturned: votes.where('outcome', '==', 'overturned'),
  };
  for (const answer of ['yes', 'no', 'unsure', 'exclude'])
    queries[answer] = votes.where('answer', '==', answer);
  for (const key of ['sameTier', 'higherTier']) queries[key] = votes.where(key, '==', true);
  const before = await totals.get();
  const counts = await Promise.all(
    Object.entries(queries).map(async ([key, q]) => [key, (await q.count().get()).data().count]),
  );
  const after = await totals.get();
  requireThat(
    before.updateTime?.toMillis() === after.updateTime?.toMillis(),
    409,
    'New activity. Recheck totals.',
  );
  const stored = after.data() || {};
  return {
    counts: Object.fromEntries(counts),
    matches: counts.every(([key, value]) => (stored[key] || 0) === value),
  };
}

// Retained votes can have different before/after states after a correction.
// Verify each original transition against its original context, then independently
// derive the ordered subset carried forward by each administrative action.
async function verifyPath(refs, item, votes, batch, definition) {
  const corrections = new Map();
  let checkpoint = item.replayAction;
  let upper = Infinity;
  for (;;) {
    const correction = checkpoint && (await refs.doc(checkpoint).get()).data();
    if (checkpoint && (correction?.kind !== 'invalidate' || correction.id !== checkpoint ||
      !(correction.sequence < upper) || !Array.isArray(correction.retained) ||
      !isDeepStrictEqual(correction.retained, votes.slice(0,correction.retained.length).map(v=>v.id)))) return null;
    const path = replay(item.id, votes, batch, definition);
    const skip = correction?.retained.length || 0;
    if (!path.chain.every((step,i)=> {
      const v = votes[i];
      if (v?.kind !== 'vote' || v.sequence >= upper || (i && v.sequence <= votes[i-1].sequence)) return false;
      if (i < skip) return v.sequence < correction.sequence;
      return (!correction || v.sequence > correction.sequence) &&
        isDeepStrictEqual(step.before,v.before) && isDeepStrictEqual(step.after,v.after) &&
        isDeepStrictEqual(step.sampling,v.sampling);
    })) return null;
    if (!correction) return corrections;
    if (!correction.prior?.length || correction.prior.length>7) return null;
    const prior = await refs.firestore.getAll(...correction.prior.map(id=>refs.doc(id)));
    votes = prior.map(doc=>doc.data());
    if (votes.some((v,i)=>v?.id!==correction.prior[i]) ||
      !votes.some(v=>v.id===correction.reverses && v.uid===correction.subject)) return null;
    const { kept, detached, before, after } = withoutVote(item.id,votes,correction.reverses,batch,definition);
    if (!isDeepStrictEqual(kept.map(v=>v.id),correction.retained) ||
        !isDeepStrictEqual(detached,correction.detached) ||
        !isDeepStrictEqual(before.state,correction.before) ||
        !isDeepStrictEqual(after.state,correction.after)) return null;
    corrections.set(checkpoint,correction);
    upper=correction.sequence;
    checkpoint=correction.previousReplay;
  }
}

export async function history(ctx, input) {
  await checkAdmin(ctx);
  const vote = (await ctx.ref.collection('votes').doc(identifier(input.vote)).get()).data();
  requireThat(vote, 404, 'Unknown contribution');
  const ref = batchRef(ctx, vote.batch);
  const photo = ref.collection('items').doc(vote.photo);
  const batch = (await ref.get()).data();
  const definition = (await versionRef(ctx.ref, batch.version).get()).data();
  const snapshot = await photo.get();
  const item = snapshot.data();
  requireThat(item.tier === 0, 409, 'Decision history opens after resolution');
  const refs = photo.collection('actions');
  const source = await ctx.db.getAll(...item.votes.map((v) => refs.doc(v.id)));
  const votes = source.map((doc) => doc.data());
  const consistent = votes.every(
    (event, i) =>
      event?.kind === 'vote' &&
      Object.entries(item.votes[i]).every(([key, value]) => event[key] === value) &&
      (!i || event.sequence > votes[i - 1].sequence),
  );
  const path = replay(item.id, consistent ? votes : item.votes, batch, definition);
  const result = path.results.find((r) => r.id === vote.id);
  const corrections = consistent && await verifyPath(refs, item, votes, batch, definition);
  let verified = !!corrections && isDeepStrictEqual(path.state, item.state);
  if (vote.invalidatedBy) {
    const reversal = (await refs.doc(vote.reversedBy).get()).data();
    verified &&= !vote.active && !result && reversal?.reverses === vote.id &&
      reversal.subject === vote.uid && reversal.uid === vote.invalidatedBy &&
      (vote.counted === false ? reversal.kind === 'invalidateCredit' : corrections.has(reversal.id));
  } else if (vote.detachedBy) {
    verified &&= vote.active && vote.counted === false && !result &&
      !!corrections.get(vote.detachedBy)?.detached.includes(vote.id);
  } else if (vote.counted === false) {
    const closing = (await refs.doc(vote.closedBy).get()).data();
    verified &&= !result && closing?.tier === vote.tier && closing.after.tier !== vote.tier;
  } else if (vote.active) {
    const origin = votes.find((v) => v.id === vote.id);
    verified &&=
      !!result &&
      origin.uid === vote.uid &&
      origin.answer === vote.answer &&
      Object.entries(result).every(([key, value]) => isDeepStrictEqual(value, vote[key]));
  } else {
    const reversal = (await refs.doc(vote.reversedBy).get()).data();
    verified &&=
      !result && reversal?.kind === 'undo' && reversal.reverses === vote.id && reversal.uid === vote.uid;
  }
  const cursor = Number(input.cursor || 0);
  requireThat(Number.isSafeInteger(cursor) && cursor >= 0, 400, 'Invalid cursor');
  const actions = await photo.collection('actions').orderBy('sequence').startAfter(cursor).limit(50).get();
  return {
    actions: actions.docs.map(dated),
    chain: path.chain,
    verified,
    version: batch.version,
    cursor: actions.size === 50 ? actions.docs.at(-1).data().sequence : null,
  };
}
