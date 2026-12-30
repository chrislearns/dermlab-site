import { feedback, hasFeedback } from './feedback.mjs';
import { processMap } from './process-map.mjs';
import { announcement } from './announcements.mjs';
import { logVote } from './activity.mjs';
import { readCalendar, saveCompetition, competitionMembers } from './competitions.mjs';
import { friendLink, referralReport } from './invites.mjs';
import { contests, leaderboard, prepareUnsure, setExclusion, setPresentation } from './leaderboards.mjs';
import { tutorialKey, movieDuration, firstTutorial, issuePlayback, recordPlayback } from './requirements.mjs';
import { createHash, randomUUID, randomInt, randomBytes, createCipheriv } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { FieldPath, FieldValue } from 'firebase-admin/firestore';
import {
  catalog,
  archive,
  authorize,
  contributions,
  completionPercent,
  requireThat,
  conflict,
  guardInput,
  batchRef,
  eligibleTiers,
  openBatches,
  scope,
  readyKey,
  queueWidth,
  queueRef,
  queueField,
  timestamp,
  complete,
  manage,
  dashboard,
} from './batches.mjs';
import { hash, replay, withoutVote } from './policy.mjs';
import { inspect, commentText, saveComment, reverseComment, lowerComments } from './inspection.mjs';
import { report, history, reconcile } from './reports.mjs';

const lifetime = 15 * 60 * 1000;
const undoLimit = 10;
const participant = (s, ctx) => s.ref.collection('participants').doc(ctx.user.uid);
const totalRef = (ctx, uid) => ctx.ref.collection('totals').doc(uid);
const sessionKey = (s) => (s.role === 'admin' ? 'adjudication' : 'review');
const lastKey = (s) => sessionKey(s) + 'Last';
const imageRef = (s, id) => s.ref.collection('items').doc(id);
const voteRef = (ctx, id) => ctx.ref.collection('votes').doc(id);
function validate(s, input, undo = false) {
  conflict(
    s.acknowledged &&
      s.batch &&
      (s.batch.status === 'open' || (undo && s.batch.status === 'complete')) &&
      s.batch.id === input.batch &&
      s.batch.version === input.version,
  );
}
function leased(item, current, uid, now) {
  return !!current && item?.leases.some((l) => l.uid === uid && l.token === current.token && l.until > now);
}
// Two first-pass slots let independent readers work at once. Each subsequent
// tier takes one reader. Only the earliest expiry needs to be indexed.
function availability(item, leases, now) {
  const capacity = item.tier === 1 ? 2 : 1;
  const when = leases.length < capacity ? now : Math.min(...leases.map((l) => l.until));
  return readyKey(item.tier, when, item.id);
}
function setReady(tx, s, slot, ready) {
  tx.update(queueRef(s.ref, slot), { [queueField(slot)]: ready, changedAt: timestamp() });
}

function answered(s, person, slot, value) {
  const bits = Buffer.from(person.answered || Buffer.alloc(Math.ceil(s.batch.size / 8)));
  if (value) bits[slot >> 3] |= 1 << slot % 8;
  else bits[slot >> 3] &= ~(1 << slot % 8);
  return { ...person, answered: bits };
}

// An unanswered preview can return in the same tier. Keep other tiers
// independent once the image has been served, including during adjudication.
function independent(person, slot, tier) {
  const first = person?.firstTier?.[slot];
  return !first || first === tier;
}
function allowed(s, person, item, tier) {
  return s.tiers.includes(tier) && independent(person, item.slot, tier);
}

function servedTier(s, person, item) {
  const firstTier = Buffer.from(person.firstTier || Buffer.alloc(s.batch.size));
  firstTier[item.slot] = item.tier;
  return firstTier;
}

function reserve(tx, ctx, s, item, served) {
  const now = ctx.clock();
  const until = now + lifetime;
  const lease = { uid: ctx.user.uid, token: randomUUID(), until };
  const current = {
    photo: item.id,
    token: lease.token,
    until,
    epoch: item.epoch,
    tier: item.tier,
    served,
  };
  const leases = [...item.leases.filter((l) => l.until > now), lease];
  const ready = availability(item, leases, now);
  setReady(tx, s, item.slot, ready);
  tx.update(imageRef(s, item.id), { leases, ready });
  return current;
}
function assign(tx, ctx, s, item, session, previous, { unlock, reuse } = {}) {
  conflict(allowed(s, previous, item, item.tier));
  const current = reserve(tx, ctx, s, item, !!(unlock || reuse));
  const person = { ...previous, [sessionKey(s)]: { ...session, current } };
  if (current.served) person.firstTier = servedTier(s, person, item);
  if (person[bufferKey(s)])
    person[bufferKey(s)] = buffered(s, ctx, person).filter((t) => t.photo !== item.id);
  tx.set(participant(s, ctx), person);
  const result = publicLease(s, current, item);
  if (unlock) result.preview = { id: unlock.id, key: unlock.key };
  if (reuse) result.reuse = true;
  return result;
}
// Bind the lookup to a specific authorized response, never to a client field
// or the highest tier a member could work in. No ID or caption is serialized
// in a vote receipt, a speculative preview, or an activity event.
const captionSources = new WeakMap();
// A hidden assignment never sends the custom list, tier badge or counts.
// Caption and comment access always follows the actual authorized assignment.
const showsTier = s => s.tierAccess ? s.tierAccess.visible : s.tiers.length > 1;
function publicLease(s, current, item, base = { token: current.token, until: current.until }) {
  const lease = { ...base, ...lowerComments(item, current.tier) };
  if (showsTier(s)) lease.reviewTier = current.tier;
  if (s.tierAccess && !s.tierAccess.visible && lease.comments)
    lease.comments = lease.comments.map(({ text }) => ({ text }));
  if (current.tier >= 2 && current.tier === item.tier) captionSources.set(lease, item.id);
  return lease;
}

async function withCaption(ctx, input, lease) {
  const id = captionSources.get(lease);
  if (!id || !ctx.store.caption) return lease;
  let caption, downloaded;
  try {
    const value = ctx.store.caption(ctx.bucket, lease.batch ?? input.batch, id);
    downloaded = !!value?.then;
    caption = await value;
  } catch {
    // A caption outage must never undo or repeat a committed vote.
    console.warn('Caption temporarily unavailable');
    return { ...lease, caption: null };
  }
  if (downloaded) {
    // A cold archive read may outlive a grant or assignment.
    await ctx.db.runTransaction(async tx => {
      const batch = lease.batch ?? input.batch;
      const state = await scope(ctx, tx, input.admin, false, batch);
      validate(state, { ...input, batch });
      const { item } = await imageAccess(tx, ctx, state, lease);
      conflict(item.id === id && item.tier >= 2);
    }, { readOnly: true });
  }
  return { ...lease, caption };
}

async function memberOverview(ctx) {
  return ctx.db.runTransaction(async (tx) => {
    const { task, tierAccess, decidedAt } = await authorize(ctx, tx, false, true);
    const [personal, percent, shared] = await Promise.all([
      contributions(ctx, tx), completionPercent(ctx, tx), hasFeedback(ctx,tx,task,decidedAt),
    ]);
    return { personal, ...(shared ? {feedbackAvailable:true} : {}), tutorialAvailable: !!tutorialKey(ctx, task), completionPercent: percent,
      ...(tierAccess?.visible ? { assignedTiers: [...tierAccess.tiers].reverse() } : {}) };
  }, { readOnly: true });
}

async function tutorial(ctx, input) {
  const key = await ctx.db.runTransaction(async (tx) => {
    const { task } = await authorize(ctx, tx, input.admin);
    const path = tutorialKey(ctx, task);
    requireThat(path, 409, 'Tutorial unavailable.');
    return path;
  });
  const [bytes] = await ctx.bucket.file(key).download();
  const digest = createHash('sha256').update(bytes).digest('hex');
  requireThat(key.endsWith('/' + digest + '.mp4'), 503, 'Tutorial unavailable.');
  const durationMs = movieDuration(bytes);
  requireThat(durationMs, 503, 'Tutorial duration unavailable.');
  // Verify access and the exact bytes again before issuing a playback session.
  const playback = await ctx.db.runTransaction(async (tx) => {
    const state = await scope(ctx, tx, input.admin, true);
    conflict(tutorialKey(ctx, state.task) === key);
    requireThat(
      state.requirements.results.watchTutorial?.valid,
      409,
      'Tutorial configuration needs an update.',
    );
    return issuePlayback(ctx, tx, state, durationMs);
  });
  return { bytes, playback };
}

// A lesson can clarify an answer without rewriting historical policy snapshots.
// Bind these display strings to the exact tutorial they explain.
function lessonInstructions(task, original) {
  const guidance = task.reviewGuidance;
  if (!task.tutorialUrl || guidance?.tutorialUrl !== task.tutorialUrl) return original;
  const examples = { ...original.examples };
  const valid = (value) => typeof value === 'string' && value.trim() && value.length <= 320;
  for (const answer of Object.keys(examples)) {
    if (valid(guidance[answer])) examples[answer] = guidance[answer];
  }
  return { ...original, examples, reminder: valid(guidance.reminder) ? guidance.reminder : '' };
}

// Keep only a bounded list of pointers per reviewer, task and mode. On upgrade
// use the existing reviewer/date index once, without scanning a batch or
// treating an earlier undo or a late credit as an available answer.
async function recentVotes(tx, ctx, s, totals) {
  const saved = totals?.[lastKey(s)]?.recent;
  if (saved) return saved;
  if (!totals?.count) return [];
  const page = await tx.get(ctx.ref.collection('votes')
    .where('uid', '==', ctx.user.uid).orderBy('at', 'desc').limit(undoLimit));
  return page.docs.flatMap(doc => {
    const v = doc.data();
    if (!v.active || v.counted === false || (v.role === 'admin') !== (s.role === 'admin')) return [];
    return [{ batch: v.batch, photo: v.photo, vote: doc.id }];
  });
}

function saveRecent(tx, ctx, s, recent) {
  const field = lastKey(s);
  const value = { recent: recent.slice(0, undoLimit) };
  tx.set(totalRef(ctx, ctx.user.uid), { [field]: value }, { mergeFields: [field] });
}

// An undo can only target the newest still-reversible answer. Check the
// actual last action, even if a later reviewer has since undone their vote.
function undoLookup(tx, ctx, s, person) {
  const batches = new Map([[s.batch?.id, { state: s, person }]]);
  return async (recent) => {
    for (const [index, entry] of recent.entries()) {
      if (!entry || entry.late) continue; // Late credits occupy a slot but cannot be reversed.
      if (!batches.has(entry.batch)) {
        const ref = batchRef(ctx, entry.batch);
        const batch = (await tx.get(ref)).data();
        const state = batch?.version === s.definition.version && batch.openedAt &&
          (batch.status === 'complete' || openBatches(s.task).includes(entry.batch))
          ? { ...s, ref, batch, tiers: eligibleTiers(s.definition, batch, s.role, s.tierAccess) } : null;
        batches.set(entry.batch, { state });
      }
      const cached = batches.get(entry.batch);
      const { state } = cached;
      if (!state || !['open', 'complete'].includes(state.batch.status)) continue;
      cached.person ??= (await tx.get(participant(state, ctx))).data() || {};
      const item = (await tx.get(imageRef(state, entry.photo))).data();
      const last = item?.votes.at(-1);
      if (item?.latest === entry.vote && last?.id === entry.vote && last.uid === ctx.user.uid &&
          allowed(state, cached.person, item, last.tier))
        return { entry, item, index, tier: last.tier };
    }
  };
}

function undoFields(target, batch) {
  if (!target) return {};
  const { vote, batch: prior } = target.entry;
  return { lastVote: vote, ...(prior !== batch ? { lastVoteBatch: prior } : {}) };
}

// Queue selection only narrows the member's approved assignments. It never
// switches to the separate admin adjudication role or changes the tier policy.
const queueModes = { tier1: 1, fresh: 1, confirmation: 1, tier2: 2, tier3: 3 };
const adminGrant = (tx, ctx) => tx.get(ctx.db.collection('projectAdmins').doc(ctx.user.uid));
const desktopOperator = (ctx, grant) =>
  ctx.user.activityDevice === 'computer' && grant.get('canBrowseSiteMembers') === true;
const viewTotals = (ctx, uid) => ctx.ref.collection('viewAccuracy').doc(uid);
async function queueOptions(tx, ctx, s, input, recent) {
  if (input.admin || input.action !== 'info') return {};
  const grant = await adminGrant(tx, ctx);
  if (!grant.exists) return {};
  const beta = desktopOperator(ctx, grant) ? { threePhoto: true, rows: rowHistory(recent),
    accuracy: (await tx.get(viewTotals(ctx,ctx.user.uid))).data() || {} } : {};
  if (s.tierAccess?.visible === false) return beta;
  const tiers = new Set(s.tiers);
  const others = openBatches(s.task).filter(id => id !== s.batch?.id);
  if (others.length && input.acrossBatches) {
    const docs = await tx.getAll(...others.map(id => batchRef(ctx, id)));
    for (const doc of docs) {
      const batch = doc.data();
      if (batch?.status === 'open' && batch.version === s.definition.version)
        for (const tier of eligibleTiers(s.definition, batch, s.role, s.tierAccess)) tiers.add(tier);
    }
  }
  return { ...beta, adminQueues: Object.keys(queueModes).filter(key => tiers.has(queueModes[key])) };
}

async function queueChoice(tx, ctx, input) {
  if (input.queue === undefined) return;
  requireThat(!input.admin && typeof input.queue === 'string' && Object.hasOwn(queueModes, input.queue) &&
    (await adminGrant(tx, ctx)).exists);
  return input.queue;
}
const selectedTiers = s => s.tiers.filter(tier => !s.queue || tier === queueModes[s.queue]);
function matchesQueue(s, item) {
  if (!s.queue) return true;
  if (item.tier !== queueModes[s.queue]) return false;
  if (s.queue === 'fresh') return item.votes.length === 0;
  if (s.queue === 'confirmation') return item.votes.length > 0;
  return true;
}

async function info(ctx, input) {
  return ctx.db.runTransaction(async (tx) => {
    const s = await scope(ctx, tx, input.admin, input.action === 'info');
    const { definition: d, batch } = s;
    const data = (await tx.get(totalRef(ctx, ctx.user.uid))).data() || {};
    const { reviewLast, adjudicationLast, ...totals } = data;
    const recent = await recentVotes(tx, ctx, s, data);
    const target = await undoLookup(tx, ctx, s)(recent);
    if (input.action === 'acknowledge') {
      conflict(input.version === d.version && input.revision === d.onboarding.revision);
      if (!s.acknowledged)
        tx.set(
          s.receipt,
          { version: d.version, revision: d.onboarding.revision, at: timestamp() },
          { merge: true },
        );
      s.acknowledged = true;
    }
    return {
      tasks: ctx.tasks,
      ...await queueOptions(tx, ctx, s, input, recent),
      bufferSize,
      personalTierCounts: true,
      commentsEnabled: true,
      tutorialAvailable: !!tutorialKey(ctx, s.task),
      firstTutorial: input.action === 'info' && !input.admin && await firstTutorial(ctx, tx, s),
      requirements: s.requirements,
      name: d.name,
      question: s.task.displayQuestion || d.question,
      presentation: d.presentation,
      onboarding: lessonInstructions(s.task, d.onboarding),
      version: d.version,
      // Legacy info reports the primary role. The active tier, when visible,
      // is reported separately with each authorized photo.
      tier: d.tiers.indexOf(s.role) + 1,
      acknowledged: s.acknowledged,
      batch: batch?.id || null,
      status: batch?.status || 'unreleased',
      totals: totals || {},
      lastVote: null,
      ...(input.acrossBatches || target?.entry.batch === batch?.id ? undoFields(target, batch?.id) : {}),
    };
  });
}

const bufferSize = 5;
const bufferKey = (s) => sessionKey(s) + 'Buffer';
const buffered = (s, ctx, person) =>
  (person[bufferKey(s)] || []).filter((entry) => entry.until > ctx.clock());
function downloaded(s, ctx, person, input) {
  const ready = Array.isArray(input.ready) ? input.ready.slice(0, bufferSize) : [];
  return buffered(s, ctx, person).filter((t) => ready.includes(t.receipt));
}

function eligible(ctx, s, person, item, hint) {
  return (
    item &&
    item.slot === hint.slot &&
    item.tier === hint.tier &&
    matchesQueue(s, item) &&
    allowed(s, person, item, hint.tier) &&
    !item.leases.some(lease => lease.uid === ctx.user.uid && lease.until > ctx.clock()) &&
    (hint.ticket ? item.epoch === hint.ticket.epoch &&
      (hint.ticket.sequence === undefined || item.sequence === hint.ticket.sequence) : item.ready === hint.ready) &&
    !item.votes.some((v) => v.uid === ctx.user.uid) &&
    item.leases.filter((l) => l.until > ctx.clock()).length < (item.tier === 1 ? 2 : 1)
  );
}

function firstPassSteps(s) {
  const { initial, states } = s.definition.first;
  return s.queue === 'fresh' ? [initial] : Object.keys(states).filter(step => step !== initial);
}

// Use the existing state.step index for the two narrower Tier 1 queues.
// Randomize the starting point, page only matching states and wrap once.
// These hints are always rechecked against the live photo in the transaction.
async function* firstPassCandidates(ctx, s, person, preferred, excluded) {
  const steps = firstPassSteps(s);
  if (!steps.length) return;
  const seen = new Set();
  for (const ticket of preferred) {
    if (ticket.tier !== 1 || excluded(ticket.slot)) continue;
    seen.add(ticket.photo);
    yield { tier: 1, slot: ticket.slot, photo: ticket.photo, ticket };
  }
  const start = randomBytes(32).toString('hex');
  const query = s.ref.collection('items').where('state.step', 'in', steps)
    .orderBy(FieldPath.documentId()).select('slot', 'ready');
  const limit = readyKey(1, ctx.clock(), '~');
  for (const part of [query.startAt(start), query.endBefore(start)]) {
    let cursor, size = 8;
    do {
      const page = await (cursor ? part.startAfter(cursor) : part).limit(size).get();
      for (const doc of page.docs) {
        const { slot, ready } = doc.data();
        if (!ready || ready > limit || seen.has(doc.id) || excluded(slot) || !independent(person, slot, 1)) continue;
        yield { tier: 1, slot, ready, photo: doc.id };
      }
      cursor = page.size === size ? page.docs.at(-1) : null;
      size = Math.min(64, size * 2);
    } while (cursor);
  }
}

// Buffered hints never jump ahead of a higher round. The directory is only
// used for discovery. The transaction checks the actual photo before use.
async function* candidates(ctx, s, person, preferred) {
  const skip = person.answered || [];
  const excluded = (slot) => !!(skip[slot >> 3] & (1 << slot % 8));
  const tiers = selectedTiers(s);
  if (!tiers.length) return;
  const pages = [];
  for (let base = 0; base < s.batch.size; base += queueWidth) {
    const end = Math.min(s.batch.size, base + queueWidth);
    for (let slot = base; slot < end; slot++) {
      if (!excluded(slot)) {
        pages.push(queueRef(s.ref, base));
        break;
      }
    }
  }
  if (!pages.length) return;
  if (s.queue === 'fresh' || s.queue === 'confirmation')
    return yield* firstPassCandidates(ctx, s, person, preferred, excluded);
  const limits = new Map(tiers.map((tier) => [tier, readyKey(tier, ctx.clock(), '~')]));
  const byTier = new Map(tiers.map((tier) => [tier, []]));
  const pending = new Set(tiers);
  let width = 0;
  do {
    // Try ready downloads in the highest tier before reading any directories.
    const group = [];
    while (pages.length && group.length < width) group.push(pages.splice(randomInt(pages.length), 1)[0]);
    const hints = group.length ? await ctx.db.getAll(...group) : [];
    // A downloaded lower-tier photo still needs a higher-tier check. Fetch
    // the remaining directories together instead of making serial trips.
    if (preferred.length && preferred[0].tier !== tiers[0]) width = Math.min(pages.length, 32);
    else width = width ? 8 : 2;
    for (const hint of hints) {
      conflict(hint.exists);
      const base = Number(hint.id) * queueWidth;
      for (const [key, ready] of Object.entries(hint.data())) {
        if (!key.startsWith('p')) continue;
        const slot = base + Number(key.slice(1));
        if (!ready || excluded(slot)) continue;
        const [level, , photo] = ready.split('/');
        const tier = Number(level);
        if (limits.has(tier) && ready <= limits.get(tier) && independent(person, slot, tier))
          byTier.get(tier).push({ slot, ready, tier, photo });
      }
    }
    for (const [tier, choices] of byTier) {
      if (pages.length && tier !== tiers[0]) break;
      if (pending.delete(tier)) {
        for (const ticket of preferred)
          if (ticket.tier === tier && !excluded(ticket.slot))
            yield { tier, slot: ticket.slot, photo: ticket.photo, ticket };
      }
      while (choices.length) yield choices.splice(randomInt(choices.length), 1)[0];
    }
  } while (pages.length);
}

// Corrections suspend the current assignment. Retain the original replacement
// link with each lease so that replaying several corrections in order still
// links every new vote to the exact vote it replaced.
function parked(session) {
  return session.parked ?? (session.suspended ? [session.suspended] : []);
}

function suspend(session, now) {
  const pending = parked(session).filter(lease => lease.until > now);
  if (session.current?.until > now)
    pending.unshift({ ...session.current, replaces: session.replaces || null, undoAt: session.undoAt || 0 });
  return pending.slice(0, undoLimit);
}

async function resumeParked(tx, ctx, s, person, session) {
  const pending = parked(session);
  const skipped = [];
  for (const [index, entry] of pending.entries()) {
    const { replaces = null, undoAt = 0, ...current } = entry;
    if (current.until <= ctx.clock()) continue;
    const item = (await tx.get(imageRef(s, current.photo))).data();
    if (leased(item, current, ctx.user.uid, ctx.clock()) && current.tier === item.tier &&
        current.epoch === item.epoch && allowed(s, person, item, item.tier)) {
      if (!matchesQueue(s, item)) {
        skipped.push(entry);
        continue;
      }
      return { session: { current, replaces, undoAt, parked: [...skipped, ...pending.slice(index + 1)] }, item };
    }
  }
  return { session: { current: null, parked: skipped } };
}

// Resolve all relevant grants and existing sessions in one database trip.
async function releaseQueues(tx, ctx, s, input, ids) {
  const refs = ids.map(id => batchRef(ctx, id));
  const reads = refs.map(ref => ref.collection('participants').doc(ctx.user.uid));
  const other = refs.filter(ref => ref.id !== input.batch);
  const docs = await tx.getAll(...reads, ...other);
  const batches = new Map(docs.slice(ids.length).map(doc => [doc.id, doc.data()]));
  const queues = [];
  for (const [index, ref] of refs.entries()) {
    const batch = ref.id === input.batch ? s.batch : batches.get(ref.id);
    if (batch?.status !== 'open' || batch.version !== input.version) continue;
    const tiers = eligibleTiers(s.definition, batch, s.role, s.tierAccess);
    const state = { ...s, ref, batch, tiers };
    const person = docs[index].data() || {};
    const session = person[sessionKey(state)] || {};
    queues.push({ state, person, session });
  }
  return queues;
}

// A batch may stay open for weeks with no work at a particular tier. Use
// the tier index before walking its slot directory. This is discovery only.
// The caller still checks the actual photo in the assignment transaction.
async function possibleTiers(ctx, { state, person }, tiers) {
  if (!tiers.length) return [];
  const items = state.ref.collection('items');
  const filtered = state.queue === 'fresh' || state.queue === 'confirmation';
  const values = filtered ? firstPassSteps(state) : tiers;
  if (!values.length) return [];
  const result = await items.where(filtered ? 'state.step' : 'tier', 'in', values)
    .select('slot', 'tier', 'ready').limit(1).get();
  if (result.empty) return [];
  const available = (slot, tier) => !(person.answered?.[slot >> 3] & (1 << (slot % 8))) &&
    independent(person, slot, tier);
  const now = ctx.clock();
  const { slot, tier, ready } = result.docs[0].data();
  if (tier === tiers[0] && ready && ready <= readyKey(tier, now, '~') && available(slot, tier)) return tiers;
  // An occupied or previously seen slot says nothing about the other
  // photos. Reuse the tier counter's up-to-date, anonymous routing pages.
  const pages = await tierPages(null, state.ref, state.batch.size, ctx.tierCache);
  const found = new Set();
  for (const [base, { levels, times }] of pages) {
    for (let i = 0; i < levels.length; i++) {
      const level = levels[i];
      if (tiers.includes(level) && times[i] <= now && available(base + i, level)) found.add(level);
    }
  }
  return tiers.filter(level => found.has(level));
}

// Keep release order within a tier, with bounded concurrent lookups. A
// failed optional lookup falls back to the original candidate search.
async function* activeQueues(ctx, queues, levels) {
  for (let start = 0; start < queues.length; start += 8) {
    const window = await Promise.all(queues.slice(start, start + 8).map(async q => {
      const tiers = levels(q.state);
      const possible = await possibleTiers(ctx, q, tiers).catch(() => tiers);
      return { ...q, tiers: possible };
    }));
    for (const q of window) if (q.tiers.length) yield q;
  }
}

// Restore existing assignments first. For new work compare the highest
// eligible candidate in each open batch. Older releases win equal tiers.
// Directory hints never authorize a photo. Recheck the candidate in this
// transaction with the batch's pinned coverage and the user's own history.
async function next(ctx, input) {
  return ctx.db.runTransaction(async (tx) => {
    const s = await scope(ctx, tx, input.admin, false, input.batch);
    s.queue = await queueChoice(tx, ctx, input);
    const ids = input.acrossBatches === true ? openBatches(s.task) : [input.batch];
    if (s.batch?.status === 'complete' && !ids.some(id => id !== input.batch)) return { cursor: null };
    validate(s, input, true);
    if (!ids.length) return { cursor: null };
    const queues = await releaseQueues(tx, ctx, s, input, ids);
    const route = (state, result) => {
      if (state.batch.id !== input.batch) result.batch = state.batch.id;
      return result;
    };
    // A correction temporarily takes precedence over its parked next photo.
    const assigned = queues.filter(q => q.session.current || parked(q.session).length)
      .sort((a, b) => Number(!!b.session.replaces) - Number(!!a.session.replaces) ||
        (b.session.undoAt || 0) - (a.session.undoAt || 0));
    const releases = [];
    function releaseSkipped() {
      for (const { state, person, session, item } of releases) {
        if (item) {
          const leases = item.leases.filter(l => l.uid !== ctx.user.uid && l.until > ctx.clock());
          const ready = availability(item, leases, ctx.clock());
          tx.update(imageRef(state, item.id), { leases, ready });
          setReady(tx, state, item.slot, ready);
        }
        tx.update(participant(state, ctx), { [sessionKey(state)]: session });
        person[sessionKey(state)] = session;
      }
    }
    for (const q of assigned) {
      const { state, person, session } = q;
      const { current } = session;
      const item = current && (await tx.get(imageRef(state, current.photo))).data();
      if (!leased(item, current, ctx.user.uid, ctx.clock()) || current.tier !== item.tier) continue;
      if (!allowed(state, person, item, item.tier)) {
        // Return an obsolete reservation when the member requests new work.
        q.session = { current: null, parked: parked(session) };
        releases.push({state, person, session:q.session, item});
        continue;
      }
      if (matchesQueue(state, item)) {
        releaseSkipped();
        return route(state, publicLease(state, current, item));
      }
      // A switch is never an answer. Release ordinary work immediately and
      // preserve the replacement link of an unfinished correction.
      q.session = { current: null, parked: session.replaces ? suspend(session, ctx.clock()) : parked(session) };
      releases.push({ state, person, session: q.session, item: session.replaces ? null : item });
    }
    for (const { state, person, session } of assigned) {
      const restored = await resumeParked(tx, ctx, state, person, session);
      if (restored.item) {
        releaseSkipped();
        tx.update(participant(state, ctx), { [sessionKey(state)]: restored.session });
        return route(state, publicLease(state, restored.session.current, restored.item));
      }
    }
    let best;
    const better = tier => tier > (best?.item.tier || 0);
    const search = queues.length > 1
      ? activeQueues(ctx, queues, state => selectedTiers(state).filter(better))
      : queues;
    for await (const { state, person, session, tiers: possible } of search) {
      const tiers = (possible || selectedTiers(state)).filter(better);
      if (!tiers.length) continue;
      const preferred = state.batch.id === input.batch ? downloaded(state, ctx, person, input) : [];
      for await (const hint of candidates(ctx, { ...state, tiers }, person, preferred)) {
        const item = (await tx.get(imageRef(state, hint.photo))).data();
        if (!eligible(ctx, state, person, item, hint)) continue;
        best = { state, item, person, session, unlock: hint.ticket?.until > ctx.clock() ? hint.ticket : null };
        break;
      }
      if (best?.item.tier === (queueModes[s.queue] || s.tiers[0])) break;
    }
    releaseSkipped();
    if (!best) return { cursor: null };
    const { state, item, person, session, unlock } = best;
    const pending = parked(session).filter(lease => lease.until > ctx.clock() && lease.photo !== item.id);
    return route(state, assign(tx, ctx, state, item, { parked: pending }, person, { unlock }));
  });
}

async function prefetch(ctx, input) {
  return ctx.db.runTransaction(async (tx) => {
    const s = await scope(ctx, tx, input.admin, false, input.batch);
    validate(s, input);
    s.queue = await queueChoice(tx, ctx, input);
    const { person, session } = await loadLease(tx, ctx, s, input);
    conflict(session.current.served);
    const held = parked(session);
    const skip = new Set([session.current.photo, ...held.map(entry => entry.photo)]);
    // Older clients can still request their original five-slot window.
    const limit = Math.min(input.limit === 2 ? 2 : bufferSize, bufferSize - held.length);
    if (limit <= 0) return { previews: [] };
    const window = [];
    for await (const hint of candidates(ctx, s, person, buffered(s, ctx, person))) {
      if (skip.has(hint.photo)) continue;
      const item = (await tx.get(imageRef(s, hint.photo))).data();
      if (!eligible(ctx, s, person, item, hint)) continue;
      skip.add(item.id);
      window.push(
        hint.ticket || {
          id: randomUUID(),
          photo: item.id,
          slot: item.slot,
          tier: item.tier,
          epoch: item.epoch,
          sequence: item.sequence,
          until: ctx.clock() + lifetime,
          key: randomBytes(32).toString('base64'),
          receipt: randomUUID(),
        },
      );
      if (window.length === limit) break;
    }
    const prior = person[bufferKey(s)] || [];
    if (window.length !== prior.length || window.some((entry, i) => entry.id !== prior[i].id))
      tx.update(participant(s, ctx), { [bufferKey(s)]: window });
    return { previews: window.map(({ id, until }) => ({ id, until })) };
  });
}

// No speculative leases, exposure records or plaintext photos. Only a
// successful next assignment can return a key to the matching reviewer.
async function preview(ctx, input) {
  const check = () =>
    ctx.db.runTransaction(async (tx) => {
      const s = await scope(ctx, tx, input.admin, false, input.batch);
      validate(s, input);
      const person = (await tx.get(participant(s, ctx))).data();
      const ticket = person && buffered(s, ctx, person).find((entry) => entry.id === input.id);
      const current = person?.[sessionKey(s)]?.current;
      conflict(ticket && current?.served && s.tiers.includes(current.tier) && current.until > ctx.clock());
      const item = (await tx.get(imageRef(s, ticket.photo))).data();
      conflict(eligible(ctx, s, person, item, { slot: ticket.slot, tier: ticket.tier, ticket }));
      return { item, ticket };
    }, { readOnly: true });
  const { item, ticket } = await check();
  const bytes = await ctx.store.preview(ctx.bucket, input.batch, item);
  await check();
  // The trailing receipt lets the browser confirm a complete transfer.
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(ticket.key, 'base64'), iv);
  cipher.setAAD(Buffer.from(ticket.id));
  return Buffer.concat([
    iv,
    cipher.update(bytes),
    cipher.final(),
    cipher.getAuthTag(),
    Buffer.from(ticket.receipt),
  ]);
}

async function loadLease(tx, ctx, s, input) {
  const person = (await tx.get(participant(s, ctx))).data();
  const session = person?.[sessionKey(s)];
  const current = session?.current;
  conflict(current && input.token === current.token);
  const item = (await tx.get(imageRef(s, current.photo))).data();
  conflict(
    item.tier === current.tier &&
      allowed(s, person, item, current.tier) &&
      leased(item, current, ctx.user.uid, ctx.clock()),
  );
  return { item, session, person };
}

// A directory page covers 64 slots. Cache only tiers and availability times,
// never assignments, accounts or personal counts. First use reads all pages,
// including older releases without change markers. Subsequent reads request
// only pages changed since the last database snapshot.
async function tierPages(tx, ref, size, cache) {
  const directory = ref.collection('queue');
  const cached = cache.get(ref.path);
  const previous = cached?.expires > Date.now() && cached.size === size ? cached : null;
  const query = previous
    ? directory.where('changedAt', '>=', previous.readTime)
    : directory;
  const snapshot = await (tx ? tx.get(query) : query.get());
  const pages = new Map(previous?.pages);
  for (const doc of snapshot.docs) {
    const base = Number(doc.id) * queueWidth;
    const data = doc.data();
    const levels = new Uint8Array(Math.min(queueWidth, size - base));
    const times = new Float64Array(levels.length);
    for (let index = 0; index < levels.length; index++) {
      const ready = data[queueField(index)];
      if (!ready) continue;
      levels[index] = Number(ready[0]);
      times[index] = Number(ready.split('/', 3)[1]);
    }
    pages.set(base, { levels, times });
  }
  conflict(pages.size === Math.ceil(size / queueWidth));
  const latest = cache.get(ref.path);
  if (!latest || latest.readTime < snapshot.readTime) {
    cache.delete(ref.path);
    cache.set(ref.path, { pages, size, readTime: snapshot.readTime, expires: previous?.expires ?? Date.now() + 300000 });
    if (cache.size > 512) cache.delete(cache.keys().next().value);
  }
  return pages;
}

// One read-only snapshot, separate from the vote and image path. A client can
// only count the tier of its own displayed photo. Include it and any valid
// suspended assignments that will resume after corrections, exactly once.
async function tierRemaining(ctx, input, cache) {
  requireThat(!input.admin);
  return ctx.db.runTransaction(async tx => {
    const s = await scope(ctx, tx, false, false, input.batch);
    validate(s, input);
    requireThat(showsTier(s));
    const { item, session, person } = await loadLease(tx, ctx, s, input);
    conflict(session.current.served);
    const tier = item.tier;
    const others = openBatches(s.task).filter(id => id !== input.batch).map(id => batchRef(ctx, id));
    const docs = others.length ? await tx.getAll(...others) : [];
    const eligible = docs.filter(doc => {
      const batch = doc.data();
      return batch?.status === 'open' && batch.version === input.version &&
        eligibleTiers(s.definition, batch, s.role, s.tierAccess).includes(tier);
    });
    const people = eligible.length ? await tx.getAll(...eligible.map(doc =>
      doc.ref.collection('participants').doc(ctx.user.uid))) : [];
    const groups = [{ref:s.ref, size:s.batch.size, member:person, current:item.slot},
      ...eligible.map((doc, i) => ({ref:doc.ref, size:doc.get('size'), member:people[i].data() || {}}))];
    const now = ctx.clock();
    let remaining = 0;
    // Bound outstanding reads even when a project has many simultaneous releases.
    for (let start = 0; start < groups.length; start += 8) {
      const counts = await Promise.all(groups.slice(start,start+8).map(async ({ref,size,member,current}) => {
        const held = new Set();
        if (current !== undefined) held.add(current);
        const review = member.review || {};
        const pending = [...parked(review), ...(current === undefined && review.current ? [review.current] : [])]
          .filter(lease => lease.tier === tier && lease.until > now);
        if (pending.length) {
          const paused = await tx.getAll(...pending.map(lease => ref.collection('items').doc(lease.photo)));
          paused.forEach((doc,i) => {
            const photo = doc.data();
            if (photo?.tier === tier && photo.epoch === pending[i].epoch &&
                leased(photo, pending[i], ctx.user.uid, now)) held.add(photo.slot);
          });
        }
        const pages = await tierPages(tx, ref, size, cache);
        let count = 0;
        for (const [base, {levels, times}] of pages) {
          for (let i = 0; i < levels.length; i++) {
            const slot = base + i;
            if (levels[i] !== tier || (times[i] > now && !held.has(slot))) continue;
            if ((member.answered?.[slot >> 3] & (1 << (slot % 8))) || !independent(member, slot, tier)) continue;
            count++;
          }
        }
        return count;
      }));
      remaining += counts.reduce((sum,count) => sum + count, 0);
    }
    conflict(remaining > 0);
    return { tier, remaining };
  }, {readOnly:true});
}

async function image(ctx, input) {
  async function check(served = false) {
    return ctx.db.runTransaction(async (tx) => {
      const s = await scope(ctx, tx, input.admin, false, input.batch);
      validate(s, input, !!input.historyRow);
      const { item, session, person, companion } = await imageAccess(tx, ctx, s, input);
      if (served && session && !(companion || session.current).served) {
        // A reservation or failed download alone must not restrict future assignments.
        const firstTier = servedTier(s, person, item);
        if (companion) {
          companion.served = true;
          tx.update(participant(s, ctx), { firstTier, 'review.parked': session.parked });
        } else tx.update(participant(s, ctx), { firstTier, [sessionKey(s) + '.current.served']: true });
      }
      return item;
    });
  }
  const item = await check();
  const bytes = await ctx.store.preview(ctx.bucket, input.batch, item);
  await check(true);
  return bytes;
}

function updateTotals(tx, ctx, vote, oldResult, newResult) {
  const change = {};
  const creditOnly = Number(newResult?.counted === false) - Number(oldResult?.counted === false);
  if (creditOnly) change.creditOnly = FieldValue.increment(creditOnly);
  const count = Number(!!newResult) - Number(!!oldResult);
  if (count) {
    change.count = FieldValue.increment(count);
    change[vote.answer] = FieldValue.increment(count);
  }
  const outcomes = {
    overturned: (result) => result?.overturns.length > 0,
    sameTier: (result) => !!result?.overturns.some((r) => r.kind === 'same-tier'),
    higherTier: (result) => !!result?.overturns.some((r) => r.kind === 'higher-tier'),
  };
  for (const [key, test] of Object.entries(outcomes)) {
    const delta = Number(test(newResult)) - Number(test(oldResult));
    if (delta) change[key] = FieldValue.increment(delta);
  }
  if (Object.keys(change).length) tx.set(totalRef(ctx, vote.uid), change, { merge: true });
  // Replay also runs on later decisions, withdrawals and invalidations.
  // Historic untagged votes and admin adjudications aren't part of this comparison.
  if (vote.role === 'admin' || !vote.reviewView || !['yes','no'].includes(vote.answer)) return;
  const judged = r => r?.counted !== false && ['yes','no'].includes(r?.final);
  const matched = r => judged(r) && r.final === vote.answer;
  const delta = test => Number(test(newResult)) - Number(test(oldResult));
  const total = delta(judged), correct = delta(matched);
  if (total || correct) tx.set(viewTotals(ctx, vote.uid), {
    [vote.reviewView + 'Judged']: FieldValue.increment(total),
    [vote.reviewView + 'Matches']: FieldValue.increment(correct),
  }, { merge: true });
}

// Keep the ledger, counters, reversible exclusion and append-only event in the
// same commit. Only the active path (at most seven voters) is replayed.
function record(tx, ctx, s, item, votes, event, correction) {
  const ref = imageRef(s, item.id);
  const before = correction?.before ?? replay(item.id, item.votes, s.batch, s.definition);
  const after = correction?.after ?? replay(item.id, votes, s.batch, s.definition);
  const index = new Map(before.results.map((r) => [r.id, r]));
  const actionRef = ref.collection('actions').doc(event.id);
  const sequence = item.sequence + 1;
  const at = timestamp();
  tx.create(actionRef, {
    ...event,
    at,
    sequence,
    previous: item.latest,
    before: before.state,
    after: after.state,
    sampling: event.kind === 'vote' ? after.chain.at(-1).sampling : null,
  });
  for (const [i, v] of votes.entries()) {
    const result = after.results[i];
    const old = index.get(v.id);
    const vote = voteRef(ctx, v.id);
    const fields = {
      ...result,
      sameTier: result.overturns.some((r) => r.kind === 'same-tier'),
      higherTier: result.overturns.some((r) => r.kind === 'higher-tier'),
    };
    if (!old)
      tx.create(vote, {
        ...v,
        ...fields,
        project: ctx.root.id,
        task: ctx.ref.id,
        version: s.batch.version,
        batch: s.batch.id,
        photo: item.id,
        revision: s.batch.revision,
        at,
        active: true,
        counted: true,
        sequence,
        previous: item.latest,
        reason: after.state.reason || 'continue',
        replaces: event.replaces,
      });
    else tx.update(vote, fields);
    updateTotals(tx, ctx, v, old, result);
  }
  if (event.kind === 'undo') {
    const v = item.votes.at(-1);
    tx.update(voteRef(ctx, v.id), { active: false, undoneAt: at, reversedBy: event.id });
    updateTotals(tx, ctx, v, index.get(v.id), null);
  }
  if (after.state.final === 'no' || before.state.final === 'no') {
    tx.set(ctx.ref.collection('exclusions').doc(item.id), {
      active: after.state.final === 'no',
      revision: s.batch.revision,
      photo: item.id,
      batch: s.batch.id,
      version: s.batch.version,
      action: event.id,
      at,
      scope: 'all-matching-pairs',
    });
  }
  const tier = after.state.tier;
  const closed = event.kind !== 'vote' || tier !== item.tier;
  if (closed)
    tx.create(ref.collection('transitions').doc(String(item.epoch)), {
      action: event.id,
      kind: event.kind,
      from: item.tier,
      to: tier,
    });
  const leases = closed ? [] : item.leases.filter((l) => l.uid !== ctx.user.uid && l.until > ctx.clock());
  const ready = tier ? availability({ ...item, tier }, leases, ctx.clock()) : null;
  // Undo immediately reassigns the photo. assign() publishes the final hint.
  if (event.kind !== 'undo') setReady(tx, s, item.slot, ready);
  tx.update(ref, {
    votes,
    state: after.state,
    tier,
    latest: event.id,
    ...(event.kind === 'invalidate' ? { replayAction: event.id } : {}),
    sequence,
    leases,
    epoch: item.epoch + Number(closed),
    ready,
  });
  return after.state;
}
// Withdrawing someone else's vote may change the route for every later voter.
// Keep the original receipts and actions. Never put a reviewer back in the
// queue for a photo they already answered, even when their work is detached.
export function invalidateReceipt(tx, ctx, s, item, vote, job) {
  const ref = imageRef(s, item.id);
  const at = timestamp();
  const id = hash('invalidate/' + job + '/' + vote.id);
  const event = { id, job, uid: ctx.user.uid, subject: vote.uid, reverses: vote.id };
  const changes = new Map([[vote.id, { active: false }]]);
  const removed = item.votes.find(v => v.id === vote.id);
  requireThat(vote.active && vote.version === s.batch.version &&
    (vote.counted === false ? !removed : removed?.uid === vote.uid && removed.answer === vote.answer),
    409, 'Contribution needs verification.');
  tx.update(voteRef(ctx, vote.id), {
    active: false, invalidatedAt: at, invalidatedBy: ctx.user.uid, reversedBy: id, undoneAt: at,
  });
  reverseComment(tx, ref, item, vote.id);
  if (!removed) {
    // A late or detached credit cannot change an assignment or break an undo.
    tx.create(ref.collection('actions').doc(id), {
      ...event, kind: 'invalidateCredit', sequence: item.sequence + 1, at,
      previous: item.latest, before: item.state, after: item.state, sampling: null,
    });
    tx.update(ref, { sequence: item.sequence + 1 });
    updateTotals(tx, ctx, vote, vote, null);
    return { changes, reopened: false, detached: 0 };
  }

  const correction = withoutVote(item.id, item.votes, vote.id, s.batch, s.definition);
  const { kept, detached, before, after } = correction;
  const state = record(tx, ctx, s, item, kept, {
    ...event, kind: 'invalidate', prior: item.votes.map(v => v.id),
    retained: kept.map(v => v.id), detached, previousReplay: item.replayAction || null,
  }, correction);
  updateTotals(tx, ctx, vote, before.results.find(r => r.id === vote.id), null);
  for (const result of after.results)
    changes.set(result.id, { ...result, sameTier: result.overturns.some(r => r.kind === 'same-tier') });

  for (const oldId of detached) {
    const original = item.votes.find(v => v.id === oldId);
    const credit = {
      counted: false, detachedBy: id, outcome: 'credit-only', final: null, finalTier: null,
      decisionActions: [], overturns: [], higherTier: false, sameTier: false,
    };
    changes.set(oldId, credit);
    tx.update(voteRef(ctx, oldId), credit);
    updateTotals(tx, ctx, original, before.results.find(r => r.id === oldId), credit);
  }
  if (detached.length && item.comments) {
    for (const c of item.comments) if (detached.includes(c.id))
      tx.update(ref.collection('comments').doc(c.id), { withdrawn: true });
    tx.update(ref, { comments: item.comments.filter(c => c.id !== vote.id && !detached.includes(c.id)) });
  }
  return { changes, reopened: !item.tier && !!state.tier, resolved: !!item.tier && !state.tier, detached: detached.length };
}

// Read both downloaded choices alongside the vote. Never unlock a stale
// photo or use a lower-tier backup before checking the ordinary queue.
async function warmCandidates(tx, ctx, s, person, issued, input) {
  const preferred = downloaded(s, ctx, person, input);
  if (!preferred.length) return;
  for await (const hint of candidates(ctx, s, person, preferred)) {
    if (hint.photo === issued.photo) continue;
    if (!hint.ticket) return;
    const ids = openBatches(s.task);
    if (input.acrossBatches === true && ids.length > 1) {
      const index = ids.indexOf(s.batch.id);
      if (index < 0 || person[sessionKey(s)]?.replaces) return;
      // The highest tier only competes with older batches. A lower tier
      // also has to yield to higher-tier work in every newer batch.
      const earlier = new Set(ids.slice(0, index));
      const other = hint.tier === selectedTiers(s)[0] ? [...earlier] : ids.filter(id => id !== s.batch.id);
      if (other.length) {
        const queues = await releaseQueues(tx, ctx, s, input, other);
        if (queues.some(({ session }) => session.current?.until > ctx.clock() || parked(session).length)) return;
        const priority = state => selectedTiers(state).filter(tier =>
          tier > hint.tier || (tier === hint.tier && earlier.has(state.batch.id)));
        const competing = await activeQueues(ctx, queues, priority).next();
        if (!competing.done) return;
      }
    }
    return preferred.filter(ticket => ticket.tier === hint.tier && ticket.photo !== issued.photo)
      .slice(0, 2).map(ticket => ({ ticket, photo: ticket.photo, tier: ticket.tier, slot: ticket.slot }));
  }
}

// A row extends the current assignment, never the reviewer's permissions.
// Extra slots use parked leases so single-photo clients can resume them too.
async function requireDesktop(tx, ctx, input) {
  requireThat(!input.admin && desktopOperator(ctx, await adminGrant(tx, ctx)));
}
function companions(session) {
  return (session.rowTokens || []).map(token => {
    const held = parked(session).find(entry => entry.token === token);
    conflict(held && !held.replaces);
    return held;
  });
}
async function openRow(ctx, input) {
  const extras = await ctx.db.runTransaction(async tx => {
    await requireDesktop(tx, ctx, input);
    const s = await scope(ctx, tx, false, false, input.batch);
    validate(s, input);
    s.queue = await queueChoice(tx, ctx, input);
    const { person, session, item } = await loadLease(tx, ctx, s, input);
    conflict(matchesQueue(s, item));
    const tier = session.current.tier;
    const held = parked(session).filter(entry => entry.until > ctx.clock());
    const chosen = [];
    const skip = new Set([item.id]);
    // A pending single-photo correction should be answered separately.
    if (!session.replaces) {
      for (const lease of held) {
        if (lease.tier !== tier || lease.replaces || skip.has(lease.photo)) continue;
        const candidate = (await tx.get(imageRef(s, lease.photo))).data();
        if (!leased(candidate, lease, ctx.user.uid, ctx.clock()) || lease.epoch !== candidate.epoch ||
            candidate.tier !== tier || !allowed(s, person, candidate, tier) || !matchesQueue(s, candidate)) continue;
        chosen.push({ item: candidate, lease });
        skip.add(candidate.id);
        if (chosen.length === 2) break;
      }
      if (chosen.length < 2) {
        const preferred = downloaded(s, ctx, person, input);
        for await (const hint of candidates(ctx, { ...s, tiers: [tier] }, person, preferred)) {
          if (skip.has(hint.photo)) continue;
          const candidate = (await tx.get(imageRef(s, hint.photo))).data();
          if (!eligible(ctx, s, person, candidate, hint)) continue;
          chosen.push({ item: candidate, unlock: hint.ticket?.until > ctx.clock() ? hint.ticket : null });
          skip.add(candidate.id);
          if (chosen.length === 2) break;
        }
      }
    }
    const slots = [], result = [];
    for (const { item, lease, unlock } of chosen) {
      const slot = lease || reserve(tx, ctx, s, item, !!unlock);
      slots.push(slot);
      const out = publicLease(s, slot, item);
      out.rowToken = session.current.token;
      if (unlock) {
        person.firstTier = servedTier(s, person, item);
        out.preview = { id: unlock.id, key: unlock.key };
      }
      result.push(out);
    }
    session.rowTokens = slots.map(slot => slot.token);
    session.parked = [...slots, ...held.filter(entry => !skip.has(entry.photo))];
    person.reviewBuffer = buffered(s, ctx, person).filter(t => !skip.has(t.photo));
    tx.set(participant(s, ctx), person);
    return result;
  });
  return { extras: await Promise.all(extras.map(lease => withCaption(ctx, input, lease))) };
}

function rowHistory(recent) {
  const rows = new Map();
  for (const entry of recent)
    if (entry?.row) rows.set(entry.row, { historyRow: entry.row, batch: entry.batch });
  return [...rows.values()];
}

// A reopened row is a read-only snapshot until the reviewer submits edits.
// Check the immutable receipt, active ledger and ten-vote window on every access.
async function readRow(tx, ctx, s, input, person, recent) {
  const row = guardInput(input.historyRow, /^[a-f0-9]{64}$/);
  conflict(recent.some(e => e?.row === row && e.batch === input.batch));
  const ids = (await tx.get(ctx.ref.collection('requests').doc(row))).data()?.response?.ids;
  conflict(ids?.length && ids.length <= 3);
  const votes = (await tx.getAll(...ids.map(id => voteRef(ctx, id)))).map(doc => doc.data());
  conflict(votes.every((v, i) => v?.uid === ctx.user.uid && v.batch === s.batch.id &&
    v.version === s.batch.version && v.reviewView === 'three' && v.column === i + 1));
  const items = await tx.getAll(...votes.map(v => imageRef(s, v.photo)));
  return votes.map((vote, i) => {
    const item = items[i].data();
    const available = vote.active && allowed(s, person, item, vote.tier) &&
      recent.some(e => e?.row === row && e.vote === vote.id);
    const editable = available && vote.counted && item.latest === vote.id && item.votes.at(-1)?.id === vote.id;
    const text = item.comments?.find(c => c.id === vote.id)?.text || '';
    return { item, vote, available, editable, text };
  });
}
async function readHistory(tx, ctx, s, input) {
  const [member, totals] = await tx.getAll(participant(s, ctx), totalRef(ctx, ctx.user.uid));
  const recent = totals.data()?.reviewLast?.recent || [];
  return readRow(tx, ctx, s, input, member.data(), recent);
}
async function reopenRow(ctx, input) {
  return ctx.db.runTransaction(async tx => {
    await requireDesktop(tx, ctx, input);
    const s = await scope(ctx, tx, false, false, input.batch);
    validate(s, input, true);
    const entries = await readHistory(tx, ctx, s, input);
    return { cards: entries.map(({ vote, available, editable, text }) => ({
      historyRow: input.historyRow, column: vote.column, answer: vote.answer,
      locked: !editable, available, comment: available ? text : '',
      ...(showsTier(s) ? { reviewTier: vote.tier } : {}),
    })), until: ctx.clock() + lifetime };
  }, { readOnly: true });
}
async function imageAccess(tx, ctx, s, input) {
  if (!input.historyRow && !input.rowToken) return loadLease(tx, ctx, s, input);
  await requireDesktop(tx, ctx, { admin: s.role === 'admin' });
  if (input.historyRow) {
    const entries = await readHistory(tx, ctx, s, input);
    const entry = entries.find(({ vote }) => vote.column === input.column);
    conflict(entry?.available);
    return { item: entry.item };
  }
  const person = (await tx.get(participant(s, ctx))).data();
  const session = person?.review;
  conflict(session?.current?.token === input.rowToken && session.current.until > ctx.clock());
  const companion = companions(session).find(slot => slot.token === input.token);
  conflict(companion && companion.tier === session.current.tier);
  const item = (await tx.get(imageRef(s, companion.photo))).data();
  conflict(item.tier === companion.tier && item.epoch === companion.epoch &&
    allowed(s, person, item, companion.tier) && leased(item, companion, ctx.user.uid, ctx.clock()));
  return { item, person, session, companion };
}

const rowView = (row, column) => ({ reviewView: 'three', row, column });
function rowChoices(input, editing) {
  requireThat(Array.isArray(input.cards) && input.cards.length >= 1 && input.cards.length <= 3,
    400, 'Select up to three photos.');
  return input.cards.map((card, i) => {
    requireThat(['yes','no','unsure'].includes(card?.answer) && (editing
      ? [1,2,3].includes(card.column) && (!i || card.column > input.cards[i-1].column)
      : typeof card.token === 'string'), 400, 'Invalid photo or answer.');
    return { ...(editing ? { column: card.column } : { token: card.token }),
      answer: card.answer, comment: commentText(card.comment) };
  });
}
async function checkRowVotes(tx, ctx, s, person, cards) {
  const session = person?.review;
  conflict(session?.rowTokens && session.current);
  const slots = [session.current, ...companions(session)];
  conflict(slots.length === cards.length && slots.every((slot, i) =>
    slot.served && slot.token === cards[i].token && slot.until > ctx.clock()));
  const items = await tx.getAll(...slots.map(slot => imageRef(s, slot.photo)));
  const entries = [];
  for (const [i, slot] of slots.entries()) {
    const item = items[i].data();
    conflict(allowed(s, person, item, slot.tier) && !item.votes.some(v => v.uid === ctx.user.uid));
    let closure;
    if (item.epoch !== slot.epoch && item.tier !== slot.tier) {
      closure = (await tx.get(imageRef(s, item.id).collection('transitions').doc(String(slot.epoch)))).data();
      conflict(closure?.kind === 'vote' && closure.from === slot.tier);
    } else {
      conflict(s.batch.status === 'open' && item.epoch === slot.epoch &&
        item.tier === slot.tier && leased(item, slot, ctx.user.uid, ctx.clock()));
    }
    entries.push({ item, slot, closure, replaces: i === 0 ? session.replaces || null : null });
  }
  return entries;
}
function lateReceipt(ctx, s, item, vote, closure) {
  return {
    ...vote, project: ctx.root.id, task: ctx.ref.id, version: s.batch.version,
    batch: s.batch.id, photo: item.id, revision: s.batch.revision, at: timestamp(),
    active: true, counted: false, outcome: 'credit-only', closedBy: closure.action,
    route: 'late', overturns: [], decisionActions: [], higherTier: false, sameTier: false,
  };
}

// Reverse and replace in the same transaction. A cancelled edit never affects
// consensus, comments, scoring, or another reviewer's pending assignment.
function reverseForEdit(tx, ctx, s, entry, view) {
  const { item, vote } = entry;
  const votes = item.votes.slice(0, -1);
  const id = hash(view.row + '/undo/' + vote.id);
  const event = { id, kind: 'undo', uid: ctx.user.uid, tier: vote.tier, role: s.role, reverses: vote.id, ...view };
  reverseComment(tx, imageRef(s, item.id), item, vote.id);
  const state = record(tx, ctx, s, item, votes, event);
  logVote(tx, ctx, id, 'undo', false, view);
  return { ...item, votes, state, latest: id, tier: state.tier, epoch: item.epoch + 1,
    leases: [], sequence: item.sequence + 1, comments: (item.comments || []).filter(c => c.id !== vote.id) };
}
async function saveRow(ctx, input) {
  const uid = ctx.user.uid;
  const row = hash(uid + ':' + guardInput(input.requestId, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/));
  const op = ctx.ref.collection('requests').doc(row);
  const editing = input.action === 'editRow';
  const cards = rowChoices(input, editing);
  const signature = hash(JSON.stringify([input.action, input.batch, input.version, input.questionRevision,
    input.historyRow, input.queue, cards]));
  const response = await ctx.db.runTransaction(async tx => {
    await requireDesktop(tx, ctx, input);
    const s = await scope(ctx, tx, false, false, input.batch);
    validate(s, input, true);
    const [request, member, totals] = await tx.getAll(op, participant(s, ctx), totalRef(ctx, uid));
    if (request.exists) {
      conflict(request.get('signature') === signature);
      return request.get('response');
    }
    conflict(input.questionRevision === (s.task.displayQuestion?.revision || 1));
    let person = member.data();
    let recent = await recentVotes(tx, ctx, s, totals.data());
    const entries = editing ? await readRow(tx, ctx, s, input, person, recent)
      : await checkRowVotes(tx, ctx, s, person, cards);
    if (editing) {
      if (cards.some(c => !entries[c.column - 1]?.editable)) return { refreshLocks: true };
      recent = recent.map(e => e?.row === input.historyRow ? { ...e, row } : e);
    }
    // No writes until all slots, locks, and late-credit transitions are verified.
    const ids = entries.map(e => e.vote?.id);
    let checkCompletion = false, reopened = false;
    for (const [i, card] of cards.entries()) {
      const column = editing ? card.column : i + 1;
      const entry = entries[column - 1];
      if (editing && card.answer === entry.vote.answer && card.comment === entry.text) continue;
      const view = rowView(row, column);
      const item = editing ? reverseForEdit(tx, ctx, s, entry, view) : entry.item;
      const id = ids[column - 1] = hash(row + '/vote/' + column);
      const vote = { id, uid, tier: editing ? entry.vote.tier : entry.slot.tier,
        role: s.role, answer: card.answer, questionRevision: input.questionRevision, ...view };
      const late = !!entry.closure;
      saveComment(tx, imageRef(s, item.id), item, vote, card.comment, late ? 'late' : 'vote');
      if (late) {
        const receipt = lateReceipt(ctx, s, item, vote, entry.closure);
        tx.create(voteRef(ctx, id), receipt);
        updateTotals(tx, ctx, receipt, null, receipt);
      } else {
        vote.route = item.state.route;
        const state = record(tx, ctx, s, item, [...item.votes, vote], {
          ...vote, kind: 'vote', replaces: editing ? entry.vote.id : entry.replaces,
        });
        if (state.final) checkCompletion = true;
        else if (s.batch.status === 'complete') reopened = true;
      }
      logVote(tx, ctx, id, late ? 'lateVote' : 'vote', !!card.comment, view);
      const pointer = { batch: input.batch, photo: item.id, vote: id, row, late };
      if (editing) recent = recent.map(e => e?.vote === entry.vote.id ? pointer : e);
      else {
        person = answered(s, person, item.slot, true);
        recent.unshift(pointer);
      }
    }
    if (reopened) {
      tx.update(s.ref, { status: 'open', completedAt: null });
      tx.update(ctx.ref, { openBatches: [...new Set([...openBatches(s.task), s.batch.id])] });
    }
    if (!editing) {
      const pending = parked(person.review).filter(slot => !person.review.rowTokens.includes(slot.token));
      tx.set(participant(s, ctx), { ...person, review: { current: null, parked: pending } });
    }
    recent = recent.slice(0, undoLimit);
    saveRecent(tx, ctx, s, recent);
    const result = { ids, rows: rowHistory(recent), checkCompletion };
    tx.create(op, { signature, response: result, at: timestamp() });
    return result;
  });
  if (response.checkCompletion) await complete(ctx, input.batch);
  return response;
}

async function decide(ctx, input) {
  const uid = ctx.user.uid;
  const id = hash(uid + ':' + guardInput(input.requestId, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/));
  const undo = input.action === 'undo';
  const comment = undo ? '' : commentText(input.comment);
  const questionRevision = undo ? undefined : input.questionRevision;
  if (questionRevision !== undefined)
    requireThat(Number.isSafeInteger(questionRevision), 400, 'Invalid question revision');
  const op = ctx.ref.collection('requests').doc(id);
  const signature = hash(
    JSON.stringify([
      input.action,
      input.batch,
      input.version,
      input.admin,
      input.token,
      input.answer,
      input.vote,
      ...(comment ? [comment] : []),
      ...(questionRevision !== undefined ? [questionRevision] : []),
      ...(input.queue !== undefined ? [{ queue: input.queue }] : []),
    ]),
  );
  let attempt = 0;
  const response = await ctx.db.runTransaction(async (tx) => {
    attempt++;
    const s = await scope(ctx, tx, input.admin, false, input.batch);
    if (!undo) s.queue = await queueChoice(tx, ctx, input);
    const [operation, member, totals] = s.ref && s.batch?.id === input.batch
      ? await tx.getAll(op, participant(s, ctx), totalRef(ctx, uid)) : [await tx.get(op)];
    const old = operation.data();
    if (old) {
      conflict(old.signature === signature);
      // A retry cannot authorize cached bytes after the replacement lease has changed.
      if (undo) {
        validate(s, input);
        const { item, session } = await loadLease(tx, ctx, s, old.response);
        return publicLease(s, session.current, item, old.response);
      }
      return old.response;
    }
    if (questionRevision !== undefined)
      conflict(questionRevision === (s.task.displayQuestion?.revision || 1));
    if (undo) validate(s, input, true);
    else
      conflict(
        s.batch &&
          s.batch.id === input.batch &&
          s.batch.version === input.version &&
          ['open', 'complete'].includes(s.batch.status),
      );
    const key = sessionKey(s);
    const person = (member || (await tx.get(participant(s, ctx)))).data();
    const session = person?.[key];
    const recent = await recentVotes(tx, ctx, s, totals?.data());
    let response, following;
    if (undo) {
      const lookup = undoLookup(tx, ctx, s, person);
      const target = await lookup(recent);
      requireThat(
        session && target && target.entry.vote === input.vote && target.entry.batch === input.batch,
        409,
        'This answer is locked or has changed. Refresh to continue.',
      );
      const { entry, index, item, tier } = target;
      const remaining = recent.slice(index + 1);
      const previous = await lookup(remaining);
      saveRecent(tx, ctx, s, remaining);
      const event = { id, kind: 'undo', uid, reverses: input.vote, tier, role: s.role, reviewView: 'single' };
      reverseComment(tx, imageRef(s, item.id), item, input.vote);
      record(tx, ctx, s, item, item.votes.slice(0, -1), event);
      if (s.batch.status === 'complete') {
        tx.update(s.ref, { status: 'open', completedAt: null });
        tx.update(ctx.ref, { openBatches: [...new Set([...openBatches(s.task), s.batch.id])] });
      }
      // Issue a new lease even when the browser still has this photo in memory.
      response = assign(
        tx,
        ctx,
        s,
        { ...item, tier, epoch: item.epoch + 1, leases: [] },
        { parked: suspend(session, ctx.clock()), replaces: input.vote, undoAt: ctx.clock() },
        answered(s, person, item.slot, false),
        { reuse: typeof input.token === 'string' && entry.proof === hash(input.token) },
      );
      Object.assign(response, undoFields(previous, input.batch));
    } else {
      requireThat(
        (s.role === 'admin' ? ['yes', 'no', 'exclude'] : ['yes', 'no', 'unsure']).includes(input.answer),
        400,
        'Invalid answer',
      );
      const issued = session?.current;
      conflict(
        issued?.served &&
          input.token === issued.token &&
          s.tiers.includes(issued.tier) &&
          issued.until > ctx.clock(),
      );
      // Keep the vote independent of speculative queue failures and avoid
      // reacquiring extra locks on a transaction retry.
      const hints = attempt === 1 && !parked(session).length && s.batch.status === 'open'
        ? await warmCandidates(tx, ctx, s, person, issued, input).catch(() => []) || [] : [];
      const [active, ...choices] = await tx.getAll(
        imageRef(s, issued.photo), ...hints.map(hint => imageRef(s, hint.photo)),
      );
      const item = active.data();
      const tier = issued.tier;
      conflict(allowed(s, person, item, tier) && !item.votes.some((v) => v.uid === uid));
      const restored = await resumeParked(tx, ctx, s, person, session);
      if (issued.epoch !== item.epoch && item.tier !== tier) {
        // A valid, previously viewed assignment lost the race to a deciding
        // vote. Credit work once without touching the decision or undo lock.
        const closure = (
          await tx.get(imageRef(s, item.id).collection('transitions').doc(String(issued.epoch)))
        ).data();
        conflict(closure?.kind === 'vote' && closure.from === issued.tier);
        const receipt = lateReceipt(ctx, s, item, {
          id, uid, tier, role: s.role, answer: input.answer, reviewView: 'single',
          questionRevision: questionRevision ?? null,
        }, closure);
        const remaining = [null, ...recent].slice(0, undoLimit);
        const previous = await undoLookup(tx, ctx, s, person)(remaining);
        saveRecent(tx, ctx, s, remaining);
        saveComment(tx, imageRef(s, item.id), item, receipt, comment, 'late');
        tx.create(voteRef(ctx, id), receipt);
        updateTotals(tx, ctx, receipt, null, receipt);
        tx.set(participant(s, ctx), {
          ...answered(s, person, item.slot, true),
          [key]: restored.session,
        });
        response = { vote: null, ...undoFields(previous, input.batch) };
        logVote(tx,ctx,id,'lateVote',!!comment,{reviewView:'single'});
        tx.create(op, { signature, response, at: timestamp() });
        return response;
      }
      validate(s, input);
      conflict(item.tier === tier && leased(item, issued, uid, ctx.clock()));
      // With multiple releases, next() compares pending corrections across all of them.
      if (restored.item && Array.isArray(input.ready) &&
          !(input.acrossBatches === true && openBatches(s.task).length > 1))
        following = publicLease(s, restored.session.current, restored.item);
      const vote = {
        id,
        uid,
        tier,
        reviewView: 'single',
        role: s.role,
        route: item.state.route,
        answer: input.answer,
        questionRevision: questionRevision ?? null,
      };
      saveComment(tx, imageRef(s, item.id), item, vote, comment);
      const state = record(tx, ctx, s, item, [...item.votes, vote], {
        ...vote,
        kind: 'vote',
        replaces: session.replaces || null,
      });
      const updated = answered(s, person, item.slot, true);
      saveRecent(tx, ctx, s, [{ batch: s.batch.id, photo: item.id, vote: id, proof: hash(issued.token) }, ...recent]);
      const sessionAfter = restored.session;
      // Prefer an uncontested photo when both choices are still valid.
      const available = choices.map((doc, i) => ({ item: doc.data(), hint: hints[i] }))
        .filter(({ item, hint }) => hint.ticket.until > ctx.clock() && eligible(ctx, s, updated, item, hint));
      const choice = (input.ready?.length === 2 &&
        available.find(({ item }) => !item.leases.some(l => l.until > ctx.clock()))) || available[0];
      if (choice) {
        following = assign(tx, ctx, s, choice.item, sessionAfter, updated, { unlock: choice.hint.ticket });
      } else {
        tx.set(participant(s, ctx), { ...updated, [key]: sessionAfter });
      }
      // An active next photo proves this batch still has work.
      response = { vote: id, checkCompletion: !!state.final && !following };
    }
    const { comments, reviewTier, ...receipt } = response;
    logVote(tx,ctx,id,undo?'undo':'vote',!!comment,{reviewView:'single'});
    tx.create(op, { signature, response: receipt, at: timestamp() });
    // The one-time key is returned only on commit, never in the request log.
    return following ? { ...response, next: following } : response;
  });
  if (response.checkCompletion) await complete(ctx, input.batch);
  if (!undo) {
    const { checkCompletion, ...receipt } = response;
    return receipt;
  }
  return response;
}

// The SDK retries aborted transactions, but a lock timeout can also surface
// as an already-closed transaction. Only retry this exact case, once. The
// assignment lease and vote/undo request ID make these operations idempotent.
async function retryClosed(run) {
  try {
    return await run();
  } catch (error) {
    if (error.code !== 3 || error.details !== 'Transaction is invalid or closed.') throw error;
    await delay(randomInt(50, 200));
    return run();
  }
}

export function createService({ db, bucket, store = archive, projects = catalog, clock = Date.now, schedule = contests }) {
  // Stagger requests from multiple tabs on the same worker. Never share a
  // response. Each request still rechecks access and the database transaction
  // remains authoritative across workers.
  const pending = new Map();
  const tierCache = new Map();
  async function requestLease(ctx, input) {
    const uid = ctx.user.uid;
    const run = () => retryClosed(() => next(ctx, input));
    const previous = pending.get(uid);
    const current = previous ? previous.then(run, run) : run();
    pending.set(uid, current);
    try {
      return await current;
    } finally {
      if (pending.get(uid) === current) pending.delete(uid);
    }
  }
  return async (user, input) => {
    requireThat(
      user?.email_verified === true && user.email && typeof user.uid === 'string' && !user.uid.includes('/'),
    );
    const { project, task, action } = input;
    requireThat(
      Object.hasOwn(projects, project) && projects[project].some((t) => t.id === task),
      404,
      'Unknown task',
    );
    const root = db.collection('projects').doc(project);
    const tasks = projects[project].map(({ id, name }) => ({ id, name }));
    const ctx = { user, db, bucket, root, ref: root.collection('tasks').doc(task), store, clock, tasks, contests: schedule, tierCache };
    switch (action) {
      case 'friendLink':
        requireThat(!input.admin);
        return friendLink(ctx);
      case 'referralReport':
        return referralReport(ctx,input);
      case 'contestCalendar':
        if (!(await prepareUnsure(ctx,input))) return {preparingUnsure:true};
        return readCalendar(ctx, input);
      case 'saveCompetition':
        return saveCompetition(ctx, input);
      case 'competitionMembers':
        return competitionMembers(ctx, input);
      case 'leaderboard':
        return leaderboard(ctx, input);
      case 'setLeaderboardDisplay':
        return setPresentation(ctx, input);
      case 'setLeaderboardExclusion':
        return setExclusion(ctx, input);
      case 'feedback':
      case 'feedbackImage':
      case 'feedbackCheck':
        return feedback(ctx,input);
      case 'contributions':
        requireThat(!input.admin);
        return memberOverview(ctx);
      case 'tutorial':
        return tutorial(ctx, input);
      case 'tutorialProgress':
        return db.runTransaction(async (tx) => {
          const state = await scope(ctx, tx, input.admin, true);
          return recordPlayback(ctx, tx, state, input, requireThat, timestamp);
        });
      case 'info':
      case 'acknowledge':
        return info(ctx, input);
      case 'next':
        return withCaption(ctx, input, await requestLease(ctx, input));
      case 'tierRemaining':
        return tierRemaining(ctx, input, tierCache);
      case 'image':
        return image(ctx, input);
      case 'openRow':
        return retryClosed(() => openRow(ctx, input));
      case 'reopenRow':
        return reopenRow(ctx, input);
      case 'voteRow':
      case 'editRow':
        return retryClosed(() => saveRow(ctx, input));
      case 'prefetch':
        return retryClosed(() => prefetch(ctx, input));
      case 'preview':
        return preview(ctx, input);
      case 'vote': {
        const result = await retryClosed(() => decide(ctx, input));
        if (!result.next && Array.isArray(input.ready)) {
          // Keep short-lived keys out of idempotency and vote records. If the
          // next lease fails, the client can request it again independently.
          try {
            result.next = await requestLease(ctx, input);
          } catch (error) {
            if (!error.status) console.warn('Next assignment unavailable', error.name);
          }
        }
        if (result.next) result.next = await withCaption(ctx, input, result.next);
        return result;
      }
      case 'undo':
        return withCaption(ctx, input, await retryClosed(() => decide(ctx, input)));
      case 'progress':
      case 'browse':
      case 'browseImage':
      case 'comments':
      case 'adminComment':
        return inspect(ctx, input);
      case 'previewBatchEmail':
      case 'sendBatchEmail':
        return announcement(ctx,input);
      case 'processMap':
        return processMap(ctx, input);
      case 'dashboard':
        return dashboard(ctx, input.focus, input.allReleased);
      case 'configure':
      case 'pause':
      case 'resume':
      case 'release':
        return manage(ctx, input);
      case 'report':
        return report(ctx, input);
      case 'history':
        return history(ctx, input);
      case 'reconcile':
        return reconcile(ctx, input);
      default:
        throw new Error('Unsupported operation');
    }
  };
}
