import { FieldPath } from 'firebase-admin/firestore';
import {
  authorize,
  batchRef,
  conflict,
  contributions,
  releaseProgress,
  progressAlerts,
  guardInput,
  requireThat,
  timestamp,
} from './batches.mjs';
import { hash } from './policy.mjs';

// Reviewer-visible text is limited to the active lower tiers on this assignment.
// The private per-photo history also retains withdrawn and admin-only entries.
export function commentText(value = '') {
  requireThat(
    typeof value === 'string' && value.length <= 500,
    400,
    'Comments are limited to 500 characters.',
  );
  return value.trim();
}
export function saveComment(tx, ref, item, vote, text, kind = 'vote') {
  if (!text) return;
  const { id, tier, uid } = vote;
  tx.create(ref.collection('comments').doc(id), { uid, tier, text, kind, at: timestamp() });
  const changes = { hasComments: true };
  if (kind !== 'admin') changes.comments = [...(item.comments || []), { id, tier, text }];
  tx.update(ref, changes);
}

export function reverseComment(tx, ref, item, id) {
  if (!item.comments?.some((c) => c.id === id)) return;
  tx.update(ref.collection('comments').doc(id), { withdrawn: true });
  tx.update(ref, { comments: item.comments.filter((c) => c.id !== id) });
}

export function lowerComments(item, tier) {
  const comments = (item?.comments || [])
    .filter((c) => c.tier < tier)
    .map(({ tier, text }) => ({ tier, text }));
  return comments.length ? { comments } : {};
}

const releasedBatches = (ctx, tx) => tx.get(ctx.ref.collection('batches')
  .where('status', 'in', ['open', 'paused', 'complete'])
  .select('size', 'status', 'initialStep'));

async function eachBatch(docs, read) {
  for (let i = 0; i < docs.length; i += 8) {
    await Promise.all(docs.slice(i, i + 8).map(read));
  }
}

// The two bars share one snapshot. Staged photos stay in the unreleased
// portion of the inventory until the release transaction commits.
async function projectProgress(ctx, tx, task) {
  const releases = await releasedBatches(ctx, tx);
  const sizes = Object.values(ctx.store.counts);
  const all = { count: sizes.length, size: sizes.reduce((sum, size) => sum + size, 0) };
  const released = { count: releases.size, size: 0 };
  const queues = [0, 0, 0, 0, 0];
  const live = { size: 0, reviewed: 0, throughFirst: 0 };
  const unfinished = [];
  for (const doc of releases.docs) {
    const { size, status } = doc.data();
    released.size += size;
    if (status === 'complete') queues[0] += size;
    else unfinished.push(doc);
  }
  await eachBatch(unfinished, async doc => {
    const batch = doc.data();
    const totals = await releaseProgress(tx, doc.ref, batch, true);
    totals.queues.forEach((count, tier) => { queues[tier] += count; });
    // Paused photos are still released but can't affect the live queue alert.
    if (batch.status === 'paused') return;
    live.size += batch.size;
    live.reviewed += totals.reviewed;
    live.throughFirst += totals.throughFirst;
  });
  live.alerts = released.size && !unfinished.length ? ['ready']
    : progressAlerts(live.size, live.reviewed, live.throughFirst, 'open');
  const canRelease = !task.staging && released.count < all.count;
  conflict(released.size <= all.size);
  return { released, all, queues, live, canRelease };
}

// Cache only aggregates for a completed batch at its exact Firestore version.
// Undo atomically reopens the batch, so a correction invalidates this entry.
const completedCounts = new WeakMap();
async function stageCounts(ctx, tx, stage) {
  requireThat([0, 2, 3, 4].includes(stage), 400, 'Choose a stage with results.');
  const releases = await releasedBatches(ctx, tx);
  const counts = { yes: 0, no: 0, unsure: 0, excluded: 0 };
  if (!completedCounts.has(ctx.db)) completedCounts.set(ctx.db, new Map());
  const cache = completedCounts.get(ctx.db);
  await eachBatch(releases.docs, async doc => {
    const complete = doc.get('status') === 'complete';
    if (complete && stage !== 0) return;
    const cached = complete && cache.get(doc.ref.path);
    const items = doc.ref.collection('items');
    const count = async query => (await tx.get(query.count())).data().count;
    if (stage === 0) {
      const totals = cached && doc.updateTime.isEqual(cached.time) ? cached.totals :
        await Promise.all(['yes', 'no', 'exclude'].map(answer =>
          count(items.where('state.final', '==', answer))));
      if (complete) cache.set(doc.ref.path, { time: doc.updateTime, totals });
      counts.yes += totals[0];
      counts.no += totals[1];
      counts.excluded += totals[2];
      return;
    }
    // The previous tier supplies a target only for a sampled decision.
    // Ties, conflicting decisions and unsure escalations have no target.
    const queue = items.where('tier', '==', stage);
    const [size, yes, no] = await Promise.all([
      count(queue),
      count(queue.where('state.target', '==', 'yes')),
      count(queue.where('state.target', '==', 'no')),
    ]);
    counts.yes += yes;
    counts.no += no;
    counts.unsure += size - yes - no;
  });
  return { stage, counts };
}

async function progress(ctx, { focus, allReleased, stage }) {
  return ctx.db.runTransaction(async (tx) => {
    const { task } = await authorize(ctx, tx, true);
    if (stage !== undefined) {
      requireThat(allReleased === true && focus === undefined, 400, 'Choose overall progress.');
      return stageCounts(ctx, tx, stage);
    }
    const personal = await contributions(ctx, tx);
    if (allReleased === true) {
      requireThat(focus === undefined, 400, 'Select one progress view.');
      return { personal, ...await projectProgress(ctx, tx, task) };
    }
    if (!task.current) return { batch: null, personal };
    const ref = batchRef(ctx, focus ?? task.current);
    const batch = (await tx.get(ref)).data();
    conflict(batch && ['open', 'paused', 'complete'].includes(batch.status));
    return { batch: batch.id, status: batch.status, size: batch.size, ...await releaseProgress(tx,ref,batch), personal };
  }, { readOnly: true });
}

const filters = {
  all: null,
  untouched: ['state.step', 'start'],
  tier1: ['tier', 1],
  tier2: ['tier', 2],
  tier3: ['tier', 3],
  admin: ['tier', 4],
  resolved: ['tier', 0],
  yes: ['state.final', 'yes'],
  no: ['state.final', 'no'],
  exclude: ['state.final', 'exclude'],
  comments: ['hasComments', true],
};
const matches = (item, filter) =>
  !filter || filter[0].split('.').reduce((v, k) => v?.[k], item) === filter[1];

async function bySlot(tx, items, size, slot) {
  requireThat(Number.isSafeInteger(slot) && slot >= 0 && slot < size, 400, 'Invalid photo position.');
  const snap = await tx.get(items.where('slot', '==', slot).limit(2));
  conflict(snap.size === 1);
  return snap.docs[0];
}

async function access(ctx, tx, input) {
  await authorize(ctx, tx, true);
  const ref = batchRef(ctx, input.batch);
  const batch = (await tx.get(ref)).data();
  requireThat(batch?.openedAt && ['open', 'paused', 'complete'].includes(batch.status));
  requireThat(
    typeof input.filter === 'string' && Object.hasOwn(filters, input.filter),
    400,
    'Choose a photo status.',
  );
  return { items: ref.collection('items'), size: batch.size, filter: filters[input.filter] };
}

async function browse(ctx, input) {
  return ctx.db.runTransaction(async (tx) => {
    const { items, size, filter } = await access(ctx, tx, input);
    let query = filter ? items.where(filter[0], '==', filter[1]) : items;
    query = query.orderBy(FieldPath.documentId());
    if (input.after != null) query = query.startAfter(await bySlot(tx, items, size, input.after));
    const page = await tx.get(query.limit(21).select('slot', 'tier', 'state', 'sequence', 'hasComments'));
    const photos = page.docs.slice(0, 20).map((doc) => {
      const { slot, tier, state, sequence, hasComments } = doc.data();
      return {
        slot,
        tier,
        sequence,
        final: state.final || null,
        untouched: state.step === 'start',
        hasComments: !!hasComments,
      };
    });
    return { photos, more: page.size > 20 };
  });
}

// A position is scoped to a released batch. Never send storage names, object
// paths, reviewer identities or vote choices to the browser with the image.
async function selected(ctx, tx, input) {
  const { items, size, filter } = await access(ctx, tx, input);
  const doc = await bySlot(tx, items, size, input.slot);
  const item = doc.data();
  conflict(item.sequence === input.sequence && matches(item, filter));
  return { item, ref: doc.ref };
}

async function browseImage(ctx, input) {
  const check = () => ctx.db.runTransaction((tx) => selected(ctx, tx, input));
  const { item } = await check();
  const bytes = await ctx.store.preview(ctx.bucket, input.batch, item);
  const verified = await check();
  conflict(verified.item.id === item.id && verified.item.generation === item.generation);
  return bytes;
}

async function comments(ctx, input) {
  return ctx.db.runTransaction(async (tx) => {
    const { ref } = await selected(ctx, tx, input);
    const notes = ref.collection('comments');
    let query = notes.orderBy('at', 'desc');
    if (input.after) {
      const previous = await tx.get(notes.doc(guardInput(input.after, /^[a-f0-9]{64}$/)));
      conflict(previous.exists);
      query = query.startAfter(previous);
    }
    const page = await tx.get(query.limit(26));
    const rows = page.docs.slice(0, 25).map((doc) => {
      const { tier, text, at, kind, withdrawn } = doc.data();
      return { tier, text, at: at.toMillis(), kind, withdrawn: !!withdrawn };
    });
    return { rows, after: page.size > 25 ? page.docs[24].id : null };
  });
}

async function adminComment(ctx, input) {
  return ctx.db.runTransaction(async (tx) => {
    const { ref, item } = await selected(ctx, tx, input);
    const text = commentText(input.comment);
    requireThat(text, 400, 'Enter a comment.');
    const uid = ctx.user.uid;
    const id = hash(
      'admin:' + uid + ':' + guardInput(input.requestId, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/),
    );
    const existing = await tx.get(ref.collection('comments').doc(id));
    if (existing.exists) conflict(existing.data().uid === uid && existing.data().text === text);
    else saveComment(tx, ref, item, { id, uid, tier: 4 }, text, 'admin');
    return { saved: true };
  });
}

export async function inspect(ctx, input) {
  requireThat(input.admin === true);
  switch (input.action) {
    case 'progress':
      return progress(ctx, input);
    case 'browse':
      return browse(ctx, input);
    case 'browseImage':
      return browseImage(ctx, input);
    case 'comments':
      return comments(ctx, input);
    case 'adminComment':
      return adminComment(ctx, input);
    default:
      throw Error('Unsupported inspection');
  }
}
