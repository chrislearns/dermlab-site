import { FieldPath } from 'firebase-admin/firestore';
import {
  authorize,
  batchRef,
  conflict,
  contributions,
  releaseProgress,
  projectProgress,
  eachBatch,
  guardInput,
  requireThat,
  timestamp,
  versionRef,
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
  .select('size', 'status', 'initialStep', 'version'));

// Each nonterminal state of the pinned first-tier policy is reached after
// a fixed number of votes. Group states by that depth and count via indexes.
// No vote choices, photo identifiers or per-photo records leave the server.
function firstTierSteps(first) {
  const depths = new Map([[first.initial, 0]]);
  const levels = [];
  for (const [key, depth] of depths) {
    (levels[depth] ??= []).push(key);
    const state = first.states[key];
    for (const next of [state.yes, state.no, state.unsure]) {
      if (!Object.hasOwn(first.states, next)) continue;
      conflict(!depths.has(next) || depths.get(next) === depth+1);
      depths.set(next, depth+1);
    }
  }
  return levels;
}

async function firstTierCounts(ctx, tx, docs) {
  const active = docs.filter(doc => doc.get('status') !== 'complete');
  const versions = [...new Set(active.map(doc => doc.get('version')))];
  const definitions = versions.length ? await tx.getAll(...versions.map(v => versionRef(ctx.ref, v))) : [];
  const steps = new Map(definitions.map(d => [d.get('version'), firstTierSteps(d.get('first'))]));
  const byVotes = [0];
  await eachBatch(active, async doc => {
    const levels = steps.get(doc.get('version'));
    await Promise.all(levels.map(async (keys, depth) => {
      const query = doc.ref.collection('items').where('state.step', 'in', keys);
      const n = (await tx.get(query.count())).data().count;
      byVotes[depth] = (byVotes[depth] || 0) + n;
    }));
  });
  return { stage:1, counts:{ byVotes, anyVotes:byVotes.slice(1).reduce((a, b) => a+b, 0) } };
}

// Cache only aggregates for a completed batch at its exact Firestore version.
// Undo atomically reopens the batch, so a correction invalidates this entry.
const completedCounts = new WeakMap();
async function stageCounts(ctx, tx, stage) {
  requireThat([0, 1, 2, 3, 4].includes(stage), 400, 'Choose a stage with results.');
  const releases = await releasedBatches(ctx, tx);
  if (stage === 1) return firstTierCounts(ctx, tx, releases.docs);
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
      const { openAdmin, ...summary } = await projectProgress(tx, task, ctx.store.counts, (await releasedBatches(ctx, tx)).docs);
      return { personal, ...summary };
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

function photoFilter(input) {
  requireThat(
    typeof input.filter === 'string' && Object.hasOwn(filters, input.filter),
    400,
    'Choose a photo status.',
  );
  return filters[input.filter];
}

async function access(ctx, tx, input) {
  await authorize(ctx, tx, true);
  const ref = batchRef(ctx, input.batch);
  const batch = (await tx.get(ref)).data();
  requireThat(batch?.openedAt && ['open', 'paused', 'complete'].includes(batch.status));
  return { items: ref.collection('items'), size: batch.size, filter: photoFilter(input) };
}

const pageSize = 20;
async function photoPage(tx, items, filter, cursor, limit) {
  let query = filter ? items.where(filter[0], '==', filter[1]) : items;
  query = query.orderBy(FieldPath.documentId());
  if (cursor) query = query.startAfter(cursor);
  const page = await tx.get(query.limit(limit).select('slot', 'tier', 'state', 'sequence', 'hasComments'));
  return page.docs.map(doc => {
    const { slot, tier, state, sequence, hasComments } = doc.data();
    return { slot, tier, sequence, final: state.final || null, untouched: state.step === 'start', hasComments: !!hasComments };
  });
}

// Batch IDs and item document IDs form a stable order. Keep the item key
// private by resolving the last public (batch, slot) pair on the server.
async function browseReleased(ctx, tx, input) {
  await authorize(ctx, tx, true);
  requireThat(input.batch === undefined, 400, 'Select one photo view.');
  const filter = photoFilter(input);
  const photos = [];
  const add = async (ref, cursor) => {
    const rows = await photoPage(tx, ref.collection('items'), filter, cursor, pageSize + 1 - photos.length);
    for (const row of rows) photos.push({ ...row, batch: ref.id });
  };
  const unfinished = ['untouched', 'tier1', 'tier2', 'tier3', 'admin'].includes(input.filter);
  const statuses = unfinished ? ['open', 'paused'] : ['open', 'paused', 'complete'];
  let batches = ctx.ref.collection('batches').where('status', 'in', statuses)
    .orderBy(FieldPath.documentId()).select('openedAt').limit(8);
  if (input.after != null) {
    const ref = batchRef(ctx, input.after.batch);
    const batch = (await tx.get(ref)).data();
    requireThat(batch?.openedAt && ['open', 'paused', 'complete'].includes(batch.status));
    await add(ref, await bySlot(tx, ref.collection('items'), batch.size, input.after.slot));
    batches = batches.startAfter(ref.id);
  }
  while (photos.length <= pageSize) {
    const page = await tx.get(batches);
    for (const doc of page.docs) {
      if (!doc.get('openedAt')) continue;
      await add(batchRef(ctx, doc.id));
      if (photos.length > pageSize) break;
    }
    if (page.size < 8) break;
    batches = batches.startAfter(page.docs.at(-1).id);
  }
  return photos;
}

async function browse(ctx, input) {
  return ctx.db.runTransaction(async tx => {
    let photos;
    if (input.allReleased === true) photos = await browseReleased(ctx, tx, input);
    else {
      const { items, size, filter } = await access(ctx, tx, input);
      const cursor = input.after == null ? null : await bySlot(tx, items, size, input.after);
      photos = await photoPage(tx, items, filter, cursor, pageSize + 1);
    }
    return { photos: photos.slice(0, pageSize), more: photos.length > pageSize };
  }, { readOnly: true });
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
