import sharp from 'sharp';
import { hash } from './policy.mjs';
import { visibleOnline } from './activity.mjs';
import { calendar, indexRef, validNonnegativePoints, validPenalty, validPoints } from './competitions.mjs';
import { isDeepStrictEqual } from 'node:util';
import { FieldPath, FieldValue } from 'firebase-admin/firestore';
import { authorize, requireThat, timestamp } from './batches.mjs';

// These schedules are server-owned and independent of a batch's pinned policy.
// Use midnight at the start and midnight *after* the last day, including UTC offsets.
export const schedules = [
  {
    project: 'derm1m-review',
    task: 'relevance',
    startsAt: '2026-12-01T00:00:00-05:00',
    endsBefore: '2027-02-01T00:00:00-05:00',
    prize: 'Dermatology Surprise Gift Box',
    pointsPerPhoto: 10,
    trophyRanks: [1, 2],
  },
];

export function periods(entries) {
  const result = [];
  for (const item of entries) {
    if (item.pointsPerPhoto !== undefined && !validPoints(item.pointsPerPhoto))
      throw Error('Invalid points per photo');
    if (item.unsurePoints !== undefined && !validNonnegativePoints(item.unsurePoints))
      throw Error('Invalid Unsure rate');
    if (item.sameTierPenalty !== undefined && !validPenalty(item.sameTierPenalty))
      throw Error('Invalid same-tier deduction');
    const from = Date.parse(item.startsAt);
    const until = Date.parse(item.endsBefore);
    const same = (p) => item.project === p.project && item.task === p.task;
    if (!(from < until) || !item.prize || result.some((p) => same(p) && from < p.until && p.from < until))
      throw Error('Invalid or overlapping leaderboard periods');
    const dayAfter = Date.parse(item.endsBefore.slice(0, 10) + 'T00:00:00Z');
    result.push({
      ...item,
      from,
      until,
      id: from + '-' + until,
      endDate: new Date(dayAfter - 86400000).toISOString().slice(0, 10),
    });
  }
  return result;
}

export const contests = periods(schedules);
const active = (period, project, now) =>
  period.project === project && period.from <= now && now < period.until;
const boardRef = (ref, period) => ref.collection('leaderboards').doc(period.id);
const entry = (ref, uid) => ref.collection('participants').doc(uid);

export async function memberContests(tx, root, uid, now = Date.now(), schedule = contests) {
  const tasks = new Set(schedule.filter((p) => p.project === root.id).map((p) => p.task));
  const schedules = await Promise.all(
    [...tasks].map((task) => calendar(tx, root.collection('tasks').doc(task), schedule)),
  );
  const open = schedules.flatMap((item) => item.periods).filter((p) => active(p, root.id, now));
  return Promise.all(
    open.map(async (p) => {
      const ref = boardRef(root.collection('tasks').doc(p.task), p);
      const [display, eligibility] = await tx.getAll(ref, entry(ref, uid));
      const record = eligibility.data();
      return {
        task: p.task,
        id: p.id,
        endDate: p.endDate,
        prize: config(p, display.data()).prize,
        excluded: record?.excluded === true,
        revision: record?.revision || 0,
      };
    }),
  );
}

const config = (p, state) => ({
  prize: state?.prize ?? p.prize,
  winners: state?.winners ?? p.winners ?? 1,
  trophyRanks: state?.trophyRanks ?? p.trophyRanks ?? [1, 2],
  appearanceRevision: state?.appearanceRevision || 0,
});

export function setPresentation(ctx, input) {
  const { period, prize, trophyRanks, appearanceRevision } = input;
  requireThat(
    input.admin === true &&
      typeof prize === 'string' &&
      prize.trim() === prize &&
      prize.length > 0 &&
      prize.length <= 68 &&
      !/[\x00-\x1f\x7f]/u.test(prize) &&
      Number.isSafeInteger(appearanceRevision) &&
      appearanceRevision >= 0 &&
      Array.isArray(trophyRanks) &&
      trophyRanks.length <= 10 &&
      trophyRanks.every((rank) => Number.isInteger(rank) && rank >= 1 && rank <= 10) &&
      new Set(trophyRanks).size === trophyRanks.length,
    400,
    'Invalid contest settings',
  );
  return ctx.db.runTransaction(async (tx) => {
    await authorize(ctx, tx, true);
    const { periods } = await calendar(tx, ctx.ref, ctx.contests);
    const current = currentPeriod({ ...ctx, contests: periods });
    requireThat(current && current.id === period, 409, 'This contest has changed.');
    const ref = boardRef(ctx.ref, current);
    const state = (await tx.get(ref)).data();
    requireThat((state?.appearanceRevision || 0) === appearanceRevision, 409, 'Contest settings changed.');
    const settings = {
      prize,
      trophyRanks: [...trophyRanks].sort((a, b) => a - b),
      appearanceRevision: appearanceRevision + 1,
    };
    tx.set(ref, settings, { merge: true });
    tx.create(ref.collection('changes').doc(), {
      ...settings,
      action: 'appearance',
      changedAt: timestamp(),
      changedBy: ctx.user.uid,
    });
    return settings;
  });
}

const accepted = (grant) => grant?.status === 'accepted' && !grant.revokedAt && !!grant.decidedAt;

// Never accept an arbitrary range, a client score, or a change to project access.
export function setExclusion(ctx, input) {
  const { member, period, excluded, revision } = input;
  requireThat(
    input.admin === true &&
      typeof member === 'string' &&
      /^[a-zA-Z0-9_-]{1,128}$/.test(member) &&
      typeof excluded === 'boolean' &&
      Number.isSafeInteger(revision) &&
      revision >= 0,
    400,
    'Invalid contest change',
  );
  return ctx.db.runTransaction(async (tx) => {
    await authorize(ctx, tx, true);
    const { periods } = await calendar(tx, ctx.ref, ctx.contests);
    const current = periods.find((p) => p.id === period && ctx.clock() < p.until);
    requireThat(current, 409, 'This contest has changed.');
    const ref = boardRef(ctx.ref, current);
    const target = entry(ref, member);
    const [membership, state] = await tx.getAll(ctx.root.collection('applications').doc(member), target);
    requireThat(accepted(membership.data()), 404, 'Member unavailable');
    const previous = state.data();
    requireThat(
      revision === (previous?.revision || 0) && (previous?.excluded === true) !== excluded,
      409,
      'Refresh this profile to see the latest eligibility.',
    );
    const change = { excluded, revision: revision + 1, changedAt: timestamp(), changedBy: ctx.user.uid };
    tx.set(target, change, { merge: true });
    tx.create(ref.collection('changes').doc(), { ...change, member });
    return { excluded, revision: change.revision };
  });
}

function currentPeriod(ctx) {
  const now = ctx.clock();
  return ctx.contests.find((p) => p.task === ctx.ref.id && active(p, ctx.root.id, now));
}

// Read the two existing append-only timestamps. A new decision, a late
// receipt and a reversal are all visible without slowing down the voting path.
const projection = ctx => indexRef(ctx.ref);
const pending = (ctx, uid) => projection(ctx).collection('pending').doc(uid);
const photoKey = (data) => data.batch + '-' + data.photo;
const counts = (vote) =>
  vote.active === true && !vote.sameTier && !vote.overturns?.some((reason) => reason.kind === 'same-tier');

function stream(tx, votes, field, cursor, limit) {
  let query = votes.orderBy(field).orderBy(FieldPath.documentId()).select('batch', 'photo', field);
  if (cursor) query = query.startAfter(cursor.time, cursor.id);
  return tx.get(query.limit(limit));
}

// Reconstruct one photo from the same receipts as the audit report. Only the
// deciding action supplies the competition timestamp. A late receipt is never
// the deciding action, even if it arrived in a different period.
export function decisionMetrics(docs, final) {
  const binary = value => value === 'yes' || value === 'no';
  const votes = docs.filter(v => v.active === true && v.counted !== false && binary(v.answer));
  const judged = binary(final) ? votes : [];
  const ids = rows => rows.map(v => v.uid).sort();
  return {
    penalties: ids(votes.filter(v => !counts(v))),
    judged: ids(judged),
    matches: ids(judged.filter(v => v.answer === final)),
  };
}

function outcome(ctx, docs) {
  const closing = docs.find((vote) => {
    return vote.active && vote.final && vote.decisionActions?.at(-1) === vote.id;
  });
  const at = closing?.at?.toMillis();
  const period = closing && ctx.contests.find((p) => p.task === ctx.ref.id && active(p, ctx.root.id, at));
  const credits = docs
    .filter(counts)
    .map(vote => vote.uid)
    .sort();
  return {
    bucket: closing ? period?.id || 'outside' : 'pending',
    action: closing?.id || null,
    credits,
    unsure:docs.filter(v=>counts(v) && v.answer==='unsure').map(v=>v.uid).sort(),
    ...(period ? decisionMetrics(docs, closing.final) : {}),
  };
}

// The changelog and administrative corrections use the same per-photo ledger.
// A later pass over an already corrected receipt therefore applies zero delta.
function scoreChanges(tx, ctx) {
  const deltas = new Map();
  function change(result, sign) {
    if (!result || result.bucket === 'outside') return;
    for (const field of ['credits', 'unsure', 'penalties', 'judged', 'matches']) {
      const key = field === 'credits' ? 'score' : field;
      for (const uid of result[field] || []) {
        const ref = result.bucket === 'pending' ? pending(ctx, uid)
          : entry(ctx.ref.collection('leaderboards').doc(result.bucket), uid);
        if (!deltas.has(ref.path)) deltas.set(ref.path, { ref, delta: {} });
        const { delta } = deltas.get(ref.path);
        delta[key] = (delta[key] || 0) + sign;
      }
    }
  }
  return {
    get size() { return deltas.size; },
    update(doc, result) {
      const old = doc.data();
      if (!isDeepStrictEqual(old, result)) {
        change(old, -1);
        change(result, 1);
        tx.set(doc.ref, result);
      }
    },
    commit() {
      for (const { ref, delta } of deltas.values()) {
        const updates = Object.entries(delta).filter(([, n]) => n)
          .map(([field, n]) => [field, FieldValue.increment(n)]);
        if (updates.length) tx.set(ref, Object.fromEntries(updates), { merge: true });
      }
    },
  };
}

// Read before any writes. Apply the projected receipts inside the same
// transaction as the correction, including changes to other members' scores.
export async function prepareScoreCorrection(tx, ctx, receipts) {
  const { periods } = await calendar(tx, ctx.ref, ctx.contests);
  const refs = receipts.map(v => projection(ctx).collection('photos').doc(photoKey(v)));
  const [before, votes] = await Promise.all([
    tx.getAll(...refs),
    tx.get(ctx.ref.collection('votes').where('photo', 'in', [...new Set(receipts.map(v => v.photo))])
      .select('uid','at','active','batch','photo','final','decisionActions','sameTier','overturns','answer','counted')),
  ]);
  return corrections => {
    const tally = scoreChanges(tx, ctx);
    for (const [i, doc] of before.entries()) {
      const rows = votes.docs.filter(v => photoKey(v.data()) === doc.id);
      const patches = corrections[i].changes;
      requireThat(rows.filter(v => patches.has(v.id)).length === patches.size, 409, 'Incomplete vote history.');
      const projected = rows.map(v => ({ id: v.id, ...v.data(), ...patches.get(v.id) }));
      tally.update(doc, outcome({ ...ctx, contests: periods }, projected));
    }
    tally.commit();
  };
}

// Legacy ledgers already know the contest that owns each credit, including
// late arrivals. Add just the Unsure subset, in resumable, idempotent pages.
// Concurrent changes use outcome() above and share the same ledger transaction.
async function indexUnsure(tx,ctx,checkpoint,prior) {
  const size = 150;
  let q = ctx.ref.collection('votes').where('answer','==','unsure').orderBy(FieldPath.documentId());
  if (prior.unsureAfter) q = q.startAfter(prior.unsureAfter);
  const page = await tx.get(q.select('batch','photo','active','uid').limit(size));
  const groups = new Map();
  for (const doc of page.docs) {
    const vote = doc.data();
    if (!vote.active) continue;
    const key = photoKey(vote);
    if (!groups.has(key)) groups.set(key,new Set());
    groups.get(key).add(vote.uid);
  }
  if (groups.size) {
    const refs = [...groups.keys()].map(key=>checkpoint.collection('photos').doc(key));
    const ledger = await tx.getAll(...refs);
    const changes = scoreChanges(tx,ctx);
    for (const doc of ledger) {
      const result = doc.data();
      if (!result || result.bucket==='outside') continue;
      const unsure = new Set(result.unsure || []);
      for (const uid of groups.get(doc.id)) if (result.credits.includes(uid)) unsure.add(uid);
      if (unsure.size !== (result.unsure?.length || 0))
        changes.update(doc,{...result,unsure:[...unsure].sort()});
    }
    changes.commit();
  }
  const complete = page.size < size;
  tx.update(checkpoint, {unsureReady:complete, unsureAfter:complete ? FieldValue.delete() : page.docs.at(-1).id});
  return complete;
}

// Normal leaderboard visits prepare one page. Opening the settings can
// finish an older index without delaying the review queue or changing rates.
export async function prepareUnsure(ctx,input) {
  requireThat(input.admin === true);
  for (let i=0;i<5;i++) {
    const ready = await ctx.db.runTransaction(async tx=>{
      await authorize(ctx,tx,true);
      const checkpoint = projection(ctx);
      const prior = (await tx.get(checkpoint)).data();
      return !prior?.created || prior.unsureReady === true || indexUnsure(tx,ctx,checkpoint,prior);
    });
    if (ready) return true;
  }
  return false;
}

async function advance(ctx, admin, prepare) {
  const votes = ctx.ref.collection('votes');
  const checkpoint = projection(ctx);
  return ctx.db.runTransaction(async (tx) => {
    await authorize(ctx, tx, admin);
    const schedule = await calendar(tx, ctx.ref, ctx.contests);
    requireThat(
      schedule.revision === ctx.calendarRevision,
      409,
      'The schedule changed. Refresh the leaderboard.',
    );
    const prior = (await tx.get(checkpoint)).data() || {};
    if (prepare && prior.created && prior.unsureReady !== true) {
      await indexUnsure(tx,ctx,checkpoint,prior);
      return true;
    }
    const [created, undone] = await Promise.all([
      stream(tx, votes, 'at', prior.created, 120),
      stream(tx, votes, 'undoneAt', prior.undone, 20),
    ]);
    if (!created.size && !undone.size) return false;
    const events = [...created.docs, ...undone.docs];
    const groups = new Map(events.map((doc) => [photoKey(doc.data()), []]));
    const ids = [...new Set(events.map((doc) => doc.get('photo')))];
    const queries = [];
    for (let i = 0; i < ids.length; i += 30)
      queries.push(
        tx.get(
          votes
            .where('photo', 'in', ids.slice(i, i + 30))
            .select(
              'uid',
              'at',
              'active',
              'batch',
              'photo',
              'final',
              'decisionActions',
              'sameTier',
              'overturns',
              'answer',
              'counted',
            ),
        ),
      );
    const refs = [...groups.keys()].map((key) => checkpoint.collection('photos').doc(key));
    const [before, ...pages] = await Promise.all([tx.getAll(...refs), ...queries]);
    for (const page of pages) for (const doc of page.docs) groups.get(photoKey(doc.data()))?.push(doc);
    const tally = scoreChanges(tx, ctx);
    const done = new Set();
    for (const doc of before) {
      const result = outcome(ctx, groups.get(doc.id).map(v => ({ id: v.id, ...v.data() })));
      tally.update(doc, result);
      done.add(doc.id);
      // Keep the transaction bounded when many different reviewers are active.
      if (tally.size + done.size >= 400) break;
    }
    tally.commit();
    // Never advance over an unprocessed photo. The same photo can have several
    // receipts in either page. Applying its before/after delta is idempotent.
    const next = {};
    for (const [name, page, field] of [
      ['created', created, 'at'],
      ['undone', undone, 'undoneAt'],
    ]) {
      for (const doc of page.docs) {
        if (!done.has(photoKey(doc.data()))) break;
        next[name] = { time: doc.get(field), id: doc.id };
      }
    }
    // An older index keeps its published scores until the one-time
    // historical tally is complete. New indexes start with all metrics.
    if (!prior.created) next.metricsReady = next.unsureReady = true;
    tx.set(checkpoint, next, { merge: true });
    return done.size < groups.size || created.size === 120 || undone.size === 20;
  });
}

async function scoring(tx, ctx, period) {
  const state = (await tx.get(projection(ctx))).data();
  const ready = !state?.created || state.metricsReady === true;
  const indexed = !state?.created || state.unsureReady === true;
  return { ...period, ready, sameTierPenalty: ready ? period.sameTierPenalty || 0 : 0,
    unsurePoints: indexed ? period.unsurePoints ?? period.pointsPerPhoto : period.pointsPerPhoto };
}

function earnings(doc, period) {
  const total = doc.get('score') || 0;
  const unsure = doc.get('unsure') || 0;
  return (total - unsure) * period.pointsPerPhoto + unsure * period.unsurePoints;
}

function breakdown(doc, period) {
  const earned = earnings(doc,period);
  const lost = (doc.get('penalties') || 0) * period.sameTierPenalty;
  return { earned, lost, ...(period.unsurePoints === period.pointsPerPhoto ? {} : {
    unsure:doc.get('unsure') || 0, regular:(doc.get('score') || 0) - (doc.get('unsure') || 0),
  }) };
}

function points(doc, period) {
  const { earned, lost } = breakdown(doc, period);
  return earned - lost;
}

// The higher of the two rates bounds every unseen net score. Read another
// page only while it could outrank a candidate. Keep Firestore tie order.
async function* scorePages(tx, board, period, admin) {
  const size = 40;
  const base = board.collection('participants').where('score', '>', 0).orderBy('score', 'desc')
    .select('score', 'unsure', 'excluded', 'penalties', ...(admin ? ['judged', 'matches'] : []));
  let last, waiting = [];
  do {
    const page = await tx.get((last ? base.startAfter(last) : base).limit(size));
    last = page.size === size && page.docs.at(-1);
    if (!period.sameTierPenalty && period.unsurePoints === period.pointsPerPhoto) {
      yield page.docs;
      continue;
    }
    for (const doc of page.docs) {
      const score = points(doc, period);
      if (score > 0) waiting.push({ doc, score });
    }
    waiting.sort((a, b) => b.score - a.score);
    const bound = last ? last.get('score') * Math.max(period.pointsPerPhoto,period.unsurePoints) : 0;
    while (waiting.length && waiting[0].score >= bound) {
      let length = 1;
      while (length < size && waiting[length]?.score >= bound) length++;
      yield waiting.splice(0, length).map(row => row.doc);
    }
  } while (last);
}

const topCount = 25;
const radius = 2;

// Position counts eligible people, not distinct scores. Verify the previous
// order before appending a page. A rank alone cannot disambiguate ties.
// Only the requested window and the viewer's neighbors need profile reads.
async function topRows(ctx, tx, board, p, viewer, request) {
  const rows = [], nearby = [];
  const after = request?.after;
  const [offset, checkpoint, prefix] = after?.split('.') || [];
  const start = Number(offset || 0);
  const end = start + topCount;
  let order = request && hash(JSON.stringify([board.path, ctx.user.uid, request.admin, ctx.calendarRevision]));
  let previousScore, rank, ownSection, first, position = 0, remaining = radius, next;
  const unchanged = matches => requireThat(matches, 409, 'Standings changed. Refresh the leaderboard.');
  const result = () => {
    unchanged(position >= start);
    return { rows: ownSection === nearby ? rows.concat(nearby) : rows, next };
  };
  for await (const page of scorePages(tx, board, p, request?.admin)) {
    const ranked = page.filter(doc => !doc.get('excluded') || doc.id === viewer);
    if (ranked.length) {
      const memberships = await tx.getAll(
        ...ranked.map(doc => ctx.root.collection('applications').doc(doc.id)),
        { fieldMask: ['status', 'revokedAt', 'decidedAt'] },
      );
      for (const [i, doc] of ranked.entries()) {
        if (!accepted(memberships[i].data())) continue;
        const excluded = doc.get('excluded');
        const score = points(doc, p);
        // A private comparison never uses an official slot or breaks a tie.
        const section = position < start ? null : position < end ? rows : nearby;
        if (!excluded && position === end) {
          if (!request) return result();
          next = [end, hash(first + '/' + end), hash(order)].join('.');
          if (!viewer || ownSection === rows) return result();
        }
        if (request && position < end) order = hash(JSON.stringify([order, doc.id, score, !!excluded]));
        if (excluded) {
          section?.push({ doc });
        } else {
          position++;
          if (score !== previousScore) rank = position;
          previousScore = score;
          // Reject stale pages and invented offsets as soon as we have the
          // first 25. Recheck the full prefix before reading the next profiles.
          if (request && position === topCount) {
            first = order;
            if (start) unchanged(checkpoint === hash(first + '/' + start));
          }
          if (position === start) unchanged(prefix === hash(order));
          section?.push({ doc, rank });
        }
        if (doc.id === viewer) ownSection = section || rows;
        else if (section === nearby) {
          if (!ownSection && nearby.length > radius) nearby.shift();
          if (ownSection === nearby && --remaining === 0) return result();
        }
        if (!request && position === end) return result();
      }
    }
  }
  return result();
}

async function standings(ctx, board, p, admin, after) {
  return ctx.db.runTransaction(
    async (tx) => {
      await authorize(ctx, tx, admin);
      const latest = await calendar(tx, ctx.ref, ctx.contests);
      requireThat(
        latest.revision === ctx.calendarRevision,
        409,
        'The schedule changed. Refresh the leaderboard.',
      );
      // Always store eligible photos as units. Apply the selected period's rate only at read time.
      // An edit therefore affects the entire period without rewriting votes, ranks or undo events.
      p = await scoring(tx, ctx, p);
      const { pointsPerPhoto } = p;
      const [own, waiting] = await tx.getAll(entry(board, ctx.user.uid), ...(!admin ? [pending(ctx, ctx.user.uid)] : []));
      const {rows, next} = await topRows(ctx, tx, board, p, points(own, p) > 0 ? ctx.user.uid : undefined, {admin, after});
      let comparison;
      const leaders = [];
      if (rows.length) {
        const profiles = rows.map(({doc}) => ctx.db.collection('profiles').doc(doc.id));
        const [people, photos, online] = await Promise.all([
          tx.getAll(...profiles, { fieldMask: ['firstName', 'lastName'] }),
          tx.getAll(...profiles.map((doc) => doc.collection('media').doc('avatar')), {
            fieldMask: ['thumbnail'],
          }),
          admin || p.showOnline === true
            ? visibleOnline(tx,ctx.db,ctx.user.uid,profiles.map(doc=>doc.id),ctx.clock()) : new Set(),
        ]);
        for (const [i, {doc:row, rank}] of rows.entries()) {
          const person = people[i].data();
          const first = person?.firstName?.trim().split(/\s+/)[0] || 'Reviewer';
          const initial = Array.from(person?.lastName?.trim() || '')[0];
          const photo = photos[i].get('thumbnail');
          const score = points(row, p);
          const entryData = {
            ...(admin ? { member: row.id } : {}),
            ...(online.has(row.id) ? {online:true} : {}),
            ...(admin && p.ready ? { accuracy: {
              matches: row.get('matches') || 0, total: row.get('judged') || 0,
            } } : {}),
            firstName: first.includes('@') ? 'Reviewer' : first,
            lastName: initial ? initial.toUpperCase() + '.' : '',
            thumbnail: Buffer.isBuffer(photo) ? photo.toString('base64') : null,
            score,
            you: row.id === ctx.user.uid,
          };
          // Offset in the trimmed display, independent of the official ranks.
          if (rank === undefined && entryData.you) comparison = { ...entryData, offset: i };
          else if (rank !== undefined) leaders.push({ ...entryData, rank });
        }
      }
      const { prize, winners, trophyRanks, appearanceRevision } = config(p, (await tx.get(board)).data());
      let personal;
      if (!admin) {
        personal = {
          score: points(own, p),
          pending: earnings(waiting,p),
          excluded: !!own.get('excluded'),
        };
      }
      return {
        endDate: p.endDate,
        pointsPerPhoto,
        unsurePoints:p.unsurePoints,
        ...(p.ready ? { sameTierPenalty: p.sameTierPenalty, breakdown: breakdown(own, p) } : {}),
        winners,
        prize,
        trophyRanks,
        leaders: leaders.slice(0, topCount),
        ...(next ? { next } : {}),
        ...(comparison ? { comparison } : {}),
        ...(leaders.length > topCount ? { nearby:leaders.slice(topCount) } : {}),
        endsAt: p.until,
        ...(!admin ? { personal } : {}),
        ...(admin ? { id: p.id, appearanceRevision, ended: ctx.clock() >= p.until } : {}),
      };
    },
    { readOnly: true },
  );
}

export async function leaderboard(ctx, input) {
  const admin = input.admin === true;
  requireThat(
    Object.keys(input).every(
      (k) => ['project', 'task', 'action', 'admin', 'after'].includes(k) || (admin && k === 'period'),
    ) && (input.after === undefined || (typeof input.after === 'string' &&
      /^[1-9][0-9]{1,6}([.][a-f0-9]{64}){2}$/.test(input.after) && Number(input.after.split('.')[0]) % topCount === 0)),
    400,
    'Invalid leaderboard request',
  );
  const schedule = await ctx.db.runTransaction(
    async (tx) => {
      await authorize(ctx, tx, admin);
      return calendar(tx, ctx.ref, ctx.contests);
    },
    { readOnly: true },
  );
  ctx = { ...ctx, contests: schedule.periods, calendarRevision: schedule.revision };
  const available = admin
    ? ctx.contests
        .filter((p) => p.task === ctx.ref.id && p.project === ctx.root.id && ctx.clock() >= p.from)
        .sort((a, b) => b.from - a.from)
    : [];
  const p = admin
    ? input.period
      ? available.find((p) => p.id === input.period)
      : available[0]
    : currentPeriod(ctx);
  if (!p) return { leaderboard: null };
  const ref = boardRef(ctx.ref, p);
  // Bound the work of a single request. Never announce a partial ranking.
  for (let page = 0; page < 12; page++) {
    // Opening or refreshing the board updates scores. Fetching the next
    // page only reads the current standings and always rechecks access.
    if (input.after || !(await advance(ctx, admin, page===0))) {
      const result = await standings(ctx, ref, p, admin, input.after);
      if (admin) result.periods = available.map(({ id, endDate }) => ({ id, endDate }));
      return { leaderboard: admin || currentPeriod(ctx) === p ? result : null };
    }
  }
  return { updating: true };
}

// Reduce to sixteen averaged colors before creating an entirely new WebP.
// Neither the source pixels nor any profile metadata leave the service.
async function guestPortrait(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > 512 * 1024 || bytes.toString('ascii', 8, 12) !== 'WEBP')
    return null;
  try {
    const colors = await sharp(bytes, { limitInputPixels: 256 * 256, failOn: 'warning' })
      .flatten({ background: '#312d29' })
      .toColourspace('srgb')
      .resize(4, 4, { fit: 'cover', kernel: sharp.kernel.linear })
      .raw()
      .toBuffer();
    for (let i = 0; i < colors.length; i++) colors[i] = Math.floor(colors[i] / 16) * 16 + 8;
    const portrait = await sharp(colors, { raw: { width: 4, height: 4, channels: 3 } })
      .resize(36, 36, { kernel: sharp.kernel.cubic })
      .blur(4)
      .webp({ quality: 50 })
      .toBuffer();
    return portrait.toString('base64');
  } catch {
    return null;
  }
}

// A separate read-only view of the same published standings. Never accept
// member IDs, historical periods, role switches or client-defined projections.
export function leaderboardPreview(
  db,
  { project = 'derm1m-review', task = 'relevance', schedule = contests, clock = Date.now } = {},
) {
  const root = db.collection('projects').doc(project);
  const ref = root.collection('tasks').doc(task);
  const ctx = { db, root, ref, clock };
  let pending,
    cache,
    expires = 0;
  async function read() {
    const summary = await db.runTransaction(
      async (tx) => {
        const [study, definition] = await tx.getAll(root, ref, {
          fieldMask: ['privacy', 'status', 'activeVersion'],
        });
        if (
          !definition.exists ||
          study.get('status') !== 'active' ||
          !['unlisted', 'anyone'].includes(study.get('privacy'))
        )
          return null;
        const { periods } = await calendar(tx, ref, schedule);
        const p = currentPeriod({ ...ctx, contests: periods });
        if (!p) return null;
        const board = boardRef(ref, p);
        const { prize, winners, trophyRanks } = config(p, (await tx.get(board)).data());
        const rule = await scoring(tx, ctx, p);
        const {rows} = await topRows(ctx, tx, board, rule);
        // Do not fetch a name, profile, avatar version or profile photo URL.
        const images = rows.length
          ? await tx.getAll(...rows.map(({doc:row}) => db.doc('profiles/' + row.id + '/media/avatar')), {
              fieldMask: ['thumbnail'],
            })
          : [];
        return {
          endDate: p.endDate,
          endsAt: p.until,
          prize,
          winners,
          trophyRanks,
          rows: rows.map(({doc:row}, i) => ({
            score: points(row, rule),
            bytes: images[i].get('thumbnail'),
          })),
        };
      },
      { readOnly: true },
    );
    if (!summary) return { leaderboard: null };
    const { rows, endDate, endsAt, prize, winners, trophyRanks } = summary;
    const leaders = [];
    for (const { score, bytes } of rows) {
      const prior = leaders.at(-1);
      const rank = prior?.score === score ? prior.rank : leaders.length + 1;
      leaders.push({ rank, score, blurred: await guestPortrait(bytes) });
    }
    if (clock() >= endsAt) return { leaderboard: null };
    return { leaderboard: { endDate, endsAt, prize, winners, trophyRanks, leaders } };
  }
  return async (input) => {
    requireThat(
      input?.project === project && input?.task === task && Object.keys(input).length === 2,
      400,
      'Invalid preview',
    );
    if (cache && clock() < expires) return cache;
    // Collapse concurrent guest traffic and retain only the sanitized response.
    pending ??= read()
      .then((result) => {
        cache = result;
        expires = Math.min(clock() + 10000, result.leaderboard?.endsAt ?? Infinity);
        return result;
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  };
}
