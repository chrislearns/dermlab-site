import { randomUUID, randomInt } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { FieldValue } from 'firebase-admin/firestore';
import {
  catalog,
  archive,
  requireThat,
  conflict,
  guardInput,
  batchRef,
  eligibleTiers,
  versionRef,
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
import { hash, replay } from './policy.mjs';
import { report, history, reconcile } from './reports.mjs';

const lifetime = 15 * 60 * 1000;
const participant = (s, ctx) => s.ref.collection('participants').doc(ctx.user.uid);
const totalRef = (ctx, uid) => ctx.ref.collection('totals').doc(uid);
const sessionKey = (s) => (s.role === 'admin' ? 'adjudication' : 'review');
const imageRef = (s, id) => s.ref.collection('items').doc(id);
const voteRef = (ctx, id) => ctx.ref.collection('votes').doc(id);
function validate(s, input, undo = false) {
  conflict(
    s.acknowledged &&
      s.batch &&
      (s.batch.status === 'open' || (undo && s.batch.status === 'complete')) &&
      s.batch.id === input.batch &&
      s.batch.version === input.version &&
      !s.task.staging,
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
  tx.update(queueRef(s.ref, slot), { [queueField(slot)]: ready });
}

function answered(s, person, slot, value) {
  if (s.batch.preventRepeats) return person;
  const bits = Buffer.from(person.answered || Buffer.alloc(Math.ceil(s.batch.size / 8)));
  if (value) bits[slot >> 3] |= 1 << slot % 8;
  else bits[slot >> 3] &= ~(1 << slot % 8);
  return { ...person, answered: bits };
}

// Reservations count as seen. A user's first tier for a photo never changes,
// even after expiry, undo, a late submission, a role change, or an admin login.
function independent(person, slot, tier) {
  const first = person?.firstTier?.[slot];
  return !first || first === tier;
}
function allowed(s, person, item, tier) {
  return s.tiers.includes(tier) && independent(person, item.slot, tier);
}

function assign(tx, ctx, s, item, session, previous = {}) {
  conflict(allowed(s, previous, item, item.tier));
  const firstTier = Buffer.from(previous.firstTier || Buffer.alloc(s.batch.size));
  firstTier[item.slot] = item.tier;
  const now = ctx.clock();
  const until = now + lifetime;
  const lease = { uid: ctx.user.uid, token: randomUUID(), until };
  const current = {
    photo: item.id,
    token: lease.token,
    until,
    epoch: item.epoch,
    tier: item.tier,
    served: false,
  };
  const leases = [...item.leases.filter((l) => l.until > now), lease];
  const ready = availability(item, leases, now);
  setReady(tx, s, item.slot, ready);
  tx.update(imageRef(s, item.id), { leases, ready });
  const seen = Buffer.from(previous.seen || Buffer.alloc(Math.ceil(s.batch.size / 8)));
  const bit = 1 << item.slot % 8;
  const index = item.slot >> 3;
  const seenCount = (previous.seenCount || 0) + Number(!(seen[index] & bit));
  seen[index] |= bit;
  tx.set(participant(s, ctx), {
    ...previous,
    seen,
    seenCount,
    firstTier,
    [sessionKey(s)]: { ...session, current },
  });
  return { token: current.token, until };
}
function publicLease(current) {
  return { token: current.token, until: current.until };
}

async function info(ctx, input) {
  return ctx.db.runTransaction(async (tx) => {
    const s = await scope(ctx, tx, input.admin);
    const { definition: d, batch } = s;
    const totals = (await tx.get(totalRef(ctx, ctx.user.uid))).data();
    const session = batch && (await tx.get(participant(s, ctx))).data()?.[sessionKey(s)];
    const last = session?.lastVote && (await tx.get(imageRef(s, session.lastPhoto))).data();
    if (input.action === 'acknowledge') {
      conflict(input.version === d.version && input.revision === d.onboarding.revision);
      if (!s.acknowledged)
        tx.set(s.receipt, { version: d.version, revision: d.onboarding.revision, at: timestamp() });
      s.acknowledged = true;
    }
    return {
      tasks: ctx.tasks,
      name: d.name,
      question: d.question,
      presentation: d.presentation,
      onboarding: d.onboarding,
      version: d.version,
      tier: s.tiers[0],
      acknowledged: s.acknowledged,
      batch: batch?.id || null,
      status: batch?.status || 'unreleased',
      totals: totals || {},
      lastVote:
        last && last.latest === session.lastVote && s.tiers.includes(last.votes.at(-1)?.tier)
          ? session.lastVote
          : null,
    };
  });
}

async function next(ctx, input) {
  return ctx.db.runTransaction(async (tx) => {
    const s = await scope(ctx, tx, input.admin);
    if (s.batch?.status === 'complete' && s.batch.id === input.batch) return { cursor: null };
    validate(s, input);
    const previous = (await tx.get(participant(s, ctx))).data() || {};
    const session = previous[sessionKey(s)] || {};
    if (session.current) {
      const item = (await tx.get(imageRef(s, session.current.photo))).data();
      if (
        leased(item, session.current, ctx.user.uid, ctx.clock()) &&
        session.current.tier === item.tier &&
        allowed(s, previous, item, item.tier)
      )
        return publicLease(session.current);
    }
    if (s.batch.preventRepeats && previous.seenCount === s.batch.size) return { cursor: null };
    const skip = (s.batch.preventRepeats ? previous.seen : previous.answered) || [];
    const excluded = (slot) => !!(skip[slot >> 3] & (1 << slot % 8));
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
    // Read small private directories outside the lock set. Start in different
    // places for concurrent reviewers. Never return directory keys to a client.
    const limits = new Map(s.tiers.map((tier) => [tier, readyKey(tier, ctx.clock(), '~')]));
    const byTier = new Map(s.tiers.map((tier) => [tier, []]));
    let width = 2;
    while (pages.length) {
      const group = [];
      while (pages.length && group.length < width) group.push(pages.splice(randomInt(pages.length), 1)[0]);
      const hints = await ctx.db.getAll(...group);
      width = 8;
      for (const hint of hints) {
        conflict(hint.exists);
        const base = Number(hint.id) * queueWidth;
        for (const [key, ready] of Object.entries(hint.data())) {
          const slot = base + Number(key.slice(1));
          if (!ready || excluded(slot)) continue;
          const tier = Number(ready.split('/', 1)[0]);
          if (limits.has(tier) && ready <= limits.get(tier) && independent(previous, slot, tier))
            byTier.get(tier).push({ slot, ready });
        }
      }
      // The photo is authoritative. A stale hint cannot grant a lease or
      // override the tier, a previous vote, or the active reviewers' slots.
      // Give higher rounds priority without disclosing the queue or previous answers.
      for (const [tier, choices] of byTier) {
        if (pages.length && tier !== s.tiers[0]) break;
        while (choices.length) {
          const { slot, ready } = choices.splice(randomInt(choices.length), 1)[0];
          const item = (await tx.get(imageRef(s, ready.split('/')[2]))).data();
          if (
            !item ||
            item.slot !== slot ||
            item.tier !== tier ||
            !allowed(s, previous, item, tier) ||
            item.ready !== ready ||
            item.votes.some((v) => v.uid === ctx.user.uid) ||
            item.leases.filter((lease) => lease.until > ctx.clock()).length >= (tier === 1 ? 2 : 1)
          )
            continue;
          return assign(tx, ctx, s, item, { ...session, suspended: null }, previous);
        }
      }
    }
    return { cursor: null };
  });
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

async function image(ctx, input) {
  async function check(served = false) {
    return ctx.db.runTransaction(async (tx) => {
      const s = await scope(ctx, tx, input.admin);
      validate(s, input);
      const { item, session } = await loadLease(tx, ctx, s, input);
      if (served && !session.current.served)
        tx.update(participant(s, ctx), { [sessionKey(s) + '.current.served']: true });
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
  if (newResult?.counted === false) change.creditOnly = FieldValue.increment(1);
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
}

// Keep the ledger, counters, reversible exclusion and append-only event in the
// same commit. Only the active path (at most seven voters) is replayed.
function record(tx, ctx, s, item, votes, event) {
  const ref = imageRef(s, item.id);
  const before = replay(item.id, item.votes, s.batch, s.definition);
  const after = replay(item.id, votes, s.batch, s.definition);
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
  const closed = event.kind === 'undo' || tier !== item.tier;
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
    sequence,
    leases,
    epoch: item.epoch + Number(closed),
    ready,
  });
  return after.state;
}
async function decide(ctx, input) {
  const uid = ctx.user.uid;
  const id = hash(uid + ':' + guardInput(input.requestId, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/));
  const undo = input.action === 'undo';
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
    ]),
  );
  const response = await ctx.db.runTransaction(async (tx) => {
    const s = await scope(ctx, tx, input.admin);
    const old = (await tx.get(op)).data();
    if (old) {
      conflict(old.signature === signature);
      return old.response;
    }
    if (!undo && s.batch?.id !== input.batch) {
      // A new release may have started while the last page was still open.
      s.ref = batchRef(ctx, input.batch);
      s.batch = (await tx.get(s.ref)).data();
      conflict(s.batch?.status === 'complete');
      const pinned = (await tx.get(versionRef(ctx.ref, s.batch.version))).data();
      s.tiers = eligibleTiers(pinned, s.batch, s.role);
    }
    if (undo) validate(s, input, true);
    else
      conflict(
        s.batch &&
          s.batch.id === input.batch &&
          s.batch.version === input.version &&
          ['open', 'complete'].includes(s.batch.status),
      );
    const key = sessionKey(s);
    let response;
    if (undo) {
      const person = (await tx.get(participant(s, ctx))).data();
      const session = person?.[key];
      conflict(session?.lastVote && session.lastVote === input.vote);
      const item = (await tx.get(imageRef(s, session.lastPhoto))).data();
      const last = item.votes.at(-1);
      const tier = last?.tier;
      // A later action permanently locks earlier votes, even if itself undone.
      requireThat(
        item.latest === input.vote &&
          last?.id === input.vote &&
          last.uid === uid &&
          allowed(s, person, item, tier),
        409,
        'A later review has locked this answer.',
      );
      const event = { id, kind: 'undo', uid, reverses: input.vote, tier, role: s.role };
      record(tx, ctx, s, item, item.votes.slice(0, -1), event);
      if (s.batch.status === 'complete') tx.update(s.ref, { status: 'open', completedAt: null });
      // Park the already loaded next photo until this correction is submitted.
      response = assign(
        tx,
        ctx,
        s,
        { ...item, tier, epoch: item.epoch + 1, leases: [] },
        { lastVote: null, suspended: session.current || null, replaces: input.vote },
        answered(s, person, item.slot, false),
      );
    } else {
      requireThat(
        (s.role === 'admin' ? ['yes', 'no', 'exclude'] : ['yes', 'no', 'unsure']).includes(input.answer),
        400,
        'Invalid answer',
      );
      const person = (await tx.get(participant(s, ctx))).data();
      const session = person?.[key];
      const issued = session?.current;
      conflict(
        issued?.served &&
          input.token === issued.token &&
          s.tiers.includes(issued.tier) &&
          issued.until > ctx.clock(),
      );
      const item = (await tx.get(imageRef(s, issued.photo))).data();
      const tier = issued.tier;
      conflict(allowed(s, person, item, tier) && !item.votes.some((v) => v.uid === uid));
      if (issued.epoch !== item.epoch && item.tier !== tier) {
        // A valid, previously viewed assignment lost the race to a deciding
        // vote. Credit work once without touching the decision or undo lock.
        const closure = (
          await tx.get(imageRef(s, item.id).collection('transitions').doc(String(issued.epoch)))
        ).data();
        conflict(closure?.kind === 'vote' && closure.from === issued.tier);
        const receipt = {
          id,
          uid,
          project: ctx.root.id,
          task: ctx.ref.id,
          version: s.batch.version,
          batch: s.batch.id,
          photo: item.id,
          revision: s.batch.revision,
          at: timestamp(),
          tier,
          role: s.role,
          answer: input.answer,
          active: true,
          counted: false,
          outcome: 'credit-only',
          closedBy: closure.action,
          route: 'late',
          overturns: [],
          decisionActions: [],
          higherTier: false,
          sameTier: false,
        };
        tx.create(voteRef(ctx, id), receipt);
        updateTotals(tx, ctx, receipt, null, receipt);
        tx.set(participant(s, ctx), { ...person, [key]: { lastVote: null, current: null } });
        response = { vote: null };
        tx.create(op, { signature, response, at: timestamp() });
        return response;
      }
      validate(s, input);
      conflict(item.tier === tier && leased(item, issued, uid, ctx.clock()));
      const suspended = session.suspended;
      let current = null;
      if (suspended) {
        const held = (await tx.get(imageRef(s, suspended.photo))).data();
        if (
          leased(held, suspended, uid, ctx.clock()) &&
          suspended.tier === held.tier &&
          allowed(s, person, held, held.tier)
        )
          current = suspended;
      }
      const vote = { id, uid, tier, role: s.role, route: item.state.route, answer: input.answer };
      const state = record(tx, ctx, s, item, [...item.votes, vote], {
        ...vote,
        kind: 'vote',
        replaces: session.replaces || null,
      });
      tx.set(participant(s, ctx), {
        ...answered(s, person, item.slot, true),
        [key]: { lastVote: id, lastPhoto: item.id, current },
      });
      response = { vote: id, checkCompletion: !!state.final };
    }
    tx.create(op, { signature, response, at: timestamp() });
    return response;
  });
  if (response.checkCompletion) await complete(ctx, input.batch);
  if (!undo) return { vote: response.vote };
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

export function createService({ db, bucket, store = archive, projects = catalog, clock = Date.now }) {
  // Stagger requests from multiple tabs on the same worker. Never share a
  // response. Each request still rechecks access and the database transaction
  // remains authoritative across workers.
  const pending = new Map();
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
    const ctx = { user, db, bucket, root, ref: root.collection('tasks').doc(task), store, clock, tasks };
    switch (action) {
      case 'info':
      case 'acknowledge':
        return info(ctx, input);
      case 'next':
        return requestLease(ctx, input);
      case 'image':
        return image(ctx, input);
      case 'vote':
      case 'undo':
        return retryClosed(() => decide(ctx, input));
      case 'dashboard':
        return dashboard(ctx);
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
