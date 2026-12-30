import { randomUUID } from 'node:crypto';
import { FieldPath } from 'firebase-admin/firestore';
import { authorize, requireThat, timestamp } from './batches.mjs';

const timeZone = 'America/New_York';
const calendarDay = new Intl.DateTimeFormat('en-CA', {
  timeZone,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const easternHour = new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', hourCycle: 'h23' });
const dateAt = (stamp) => {
  const parts = Object.fromEntries(calendarDay.formatToParts(stamp).map((p) => [p.type, p.value]));
  return [parts.year, parts.month, parts.day].join('-');
};

// Interpret each boundary independently. An Eastern day can be 23 or 25 hours.
export function midnight(day, offset = 0) {
  requireThat(typeof day === 'string' && /^20\d\d-\d{2}-\d{2}$/.test(day), 400, 'Use a valid date.');
  const utc = Date.parse(day + 'T00:00:00Z');
  requireThat(
    Number.isFinite(utc) && new Date(utc).toISOString().slice(0, 10) === day,
    400,
    'Use a valid date.',
  );
  const probe = utc + offset * 86400000 + 6 * 3600000;
  return probe - Number(easternHour.format(probe)) * 3600000;
}

const settingsRef = (ref) => ref.collection('leaderboardSettings').doc('calendar');
const board = (ctx, id) => ctx.ref.collection('leaderboards').doc(id);
const phase = (p, now) => (now < p.from ? 'upcoming' : now >= p.until ? 'past' : 'current');

export const validPoints = (value) => Number.isSafeInteger(value) && value >= 1 && value <= 1000000;

export const validNonnegativePoints = value => Number.isSafeInteger(value) && value >= 0 && value <= 1000000;

export const validPenalty = validNonnegativePoints;
export const indexRef = ref => ref.collection('leaderboardIndex').doc('finalized-v1');
export const pending = (ctx, uid) => indexRef(ctx.ref).collection('pending').doc(uid);

// Both admin views and the reviewer's own estimate use the same rates,
// including while the Unsure index is still being prepared.
export async function scoring(tx, ctx, period) {
  const state = (await tx.get(indexRef(ctx.ref))).data();
  const ready = !state?.created || state.metricsReady === true;
  const indexed = !state?.created || state.unsureReady === true;
  return { ...period, ready, sameTierPenalty: ready ? period.sameTierPenalty || 0 : 0,
    unsurePoints: indexed ? period.unsurePoints ?? period.pointsPerPhoto : period.pointsPerPhoto };
}

export function earnings(doc, period) {
  const total = doc.get('score') || 0;
  const unsure = doc.get('unsure') || 0;
  return (total - unsure) * period.pointsPerPhoto + unsure * period.unsurePoints;
}

// Open credits follow the task across periods. Only attach estimates to
// the active competition, for the authorized page of accounts.
export async function adminPending(tx, ctx, period, ids) {
  if (!ids.length || phase(period, ctx.clock()) !== 'current') return [];
  const docs = await tx.getAll(...ids.map(id => pending(ctx, id)), { fieldMask: ['score', 'unsure'] });
  return docs.map(doc => earnings(doc, period));
}

export async function calendar(tx, ref, defaults) {
  const record = (await tx.get(settingsRef(ref))).data();
  const initial = defaults.filter((p) => p.project === ref.parent.parent.id && p.task === ref.id);
  // Calendars saved before scoring rates existed retain the configured rate for their stable period ID.
  const rules = new Map(initial.map((p) => [p.id, p]));
  return {
    revision: record?.revision || 0,
    periods: (record?.periods ?? initial).map((p) => ({
      ...p,
      pointsPerPhoto: p.pointsPerPhoto ?? rules.get(p.id)?.pointsPerPhoto ?? 1,
      sameTierPenalty: p.sameTierPenalty ?? rules.get(p.id)?.sameTierPenalty ?? 0,
      ...(p.unsurePoints == null && rules.get(p.id)?.unsurePoints != null
        ? {unsurePoints:rules.get(p.id).unsurePoints} : {}),
    })),
  };
}

export async function readCalendar(ctx, input) {
  requireThat(input.admin === true);
  return ctx.db.runTransaction(
    async (tx) => {
      await authorize(ctx, tx, true);
      const data = await calendar(tx, ctx.ref, ctx.contests);
      const now = ctx.clock();
      const periods = data.periods.slice().sort((a, b) => b.from - a.from);
      const appearance = periods.length
        ? await tx.getAll(...periods.map((p) => board(ctx, p.id)), {
            fieldMask: ['prize', 'trophyRanks', 'winners', 'appearanceRevision'],
          })
        : [];
      return {
        today: dateAt(now),
        revision: data.revision,
        periods: periods.map((p, i) => {
          const display = appearance[i].data() || {};
          return {
            id: p.id,
            startDate: p.startDate || p.startsAt.slice(0, 10),
            endDate: p.endDate,
            status: phase(p, now),
            pointsPerPhoto: p.pointsPerPhoto,
            unsurePoints: p.unsurePoints ?? p.pointsPerPhoto,
            showOnline: p.showOnline === true,
            sameTierPenalty: p.sameTierPenalty,
            prize: display.prize ?? p.prize,
            trophyRanks: display.trophyRanks ?? p.trophyRanks ?? [1, 2],
            winners: display.winners ?? p.winners ?? 1,
            appearanceRevision: display.appearanceRevision || 0,
          };
        }),
      };
    },
    { readOnly: true },
  );
}

export function saveCompetition(ctx, input) {
  const { period, revision, appearanceRevision, startDate, endDate, winners, prize, trophyRanks, cancel } =
    input;
  requireThat(input.admin === true);
  requireThat(
    Number.isSafeInteger(revision) &&
      revision >= 0 &&
      (period === undefined || (typeof period === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(period))) &&
      (cancel === undefined || cancel === true),
    400,
    'Invalid competition.',
  );
  if (!cancel)
    requireThat(
      (input.pointsPerPhoto === undefined || validPoints(input.pointsPerPhoto)) &&
        (input.sameTierPenalty === undefined || validPenalty(input.sameTierPenalty)) &&
        (input.unsurePoints === undefined || validNonnegativePoints(input.unsurePoints)) &&
        (input.showOnline === undefined || typeof input.showOnline === 'boolean') &&
        Number.isSafeInteger(winners) &&
        winners >= 1 &&
        winners <= 10 &&
        typeof prize === 'string' &&
        prize === prize.trim() &&
        prize.length > 0 &&
        prize.length <= 68 &&
        !/[\x00-\x1f\x7f]/.test(prize) &&
        Array.isArray(trophyRanks) &&
        trophyRanks.length <= 10 &&
        new Set(trophyRanks).size === trophyRanks.length &&
        trophyRanks.every((n) => Number.isInteger(n) && n >= 1 && n <= 10),
      400,
      'Check the points, deduction, prize, winner count and trophy places.',
    );
  return ctx.db.runTransaction(async (tx) => {
    await authorize(ctx, tx, true);
    const data = await calendar(tx, ctx.ref, ctx.contests);
    requireThat(data.revision === revision, 409, 'The schedule changed. Reopen the manager and try again.');
    const old = data.periods.find((p) => p.id === period);
    const now = ctx.clock();
    requireThat(!period || old, 409, 'Competition unavailable.');
    requireThat(!old || now < old.until, 409, 'Past competitions are read-only.');
    const id = old?.id || randomUUID();
    const ref = board(ctx, id);
    const prior = (await tx.get(ref)).data() || {};
    requireThat(
      (prior.appearanceRevision || 0) === appearanceRevision,
      409,
      'The settings changed. Reopen the manager and try again.',
    );
    const periods = data.periods.filter((p) => p.id !== id);
    let next;
    if (cancel) {
      requireThat(old && now < old.from, 409, 'Only upcoming competitions can be cancelled.');
    } else {
      const live = old && now >= old.from;
      const from = live ? old.from : midnight(startDate);
      const until = midnight(endDate, 1);
      requireThat(
        live ? startDate === (old.startDate || old.startsAt.slice(0, 10)) : from > now,
        400,
        live ? 'The start date is locked once scoring begins.' : 'Choose a start date after today.',
      );
      requireThat(
        until > now && until > from,
        400,
        'End on or after the start date and no earlier than today.',
      );
      requireThat(
        !periods.some((p) => p.from < until && p.until > from),
        409,
        'These dates overlap another competition.',
      );
      const rate = input.pointsPerPhoto ?? old?.pointsPerPhoto ?? 1;
      const unsure = input.unsurePoints ?? old?.unsurePoints ?? rate;
      if (unsure !== rate) {
        const index = (await tx.get(indexRef(ctx.ref))).data();
        requireThat(!index?.created || index.unsureReady === true,409,
          'Preparing historical Unsure credits. Reopen the manager in a few seconds.');
      }
      next = {
        id,
        project: ctx.root.id,
        task: ctx.ref.id,
        startDate,
        endDate,
        from,
        until,
        prize,
        pointsPerPhoto: rate,
        ...(unsure !== rate ? {unsurePoints:unsure} : {}),
        ...((input.showOnline ?? old?.showOnline) === true ? {showOnline:true} : {}),
        sameTierPenalty: input.sameTierPenalty ?? old?.sameTierPenalty ?? 0,
        winners,
        trophyRanks: [...trophyRanks].sort((a, b) => a - b),
      };
      periods.push(next);
      tx.set(
        ref,
        { prize, winners, trophyRanks: next.trophyRanks, appearanceRevision: appearanceRevision + 1 },
        { merge: true },
      );
    }
    tx.set(settingsRef(ctx.ref), {
      revision: revision + 1,
      periods: periods.sort((a, b) => a.from - b.from),
    });
    tx.create(ref.collection('changes').doc(), {
      action: cancel ? 'cancel' : old ? 'edit' : 'schedule',
      revision: revision + 1,
      changedAt: timestamp(),
      changedBy: ctx.user.uid,
      before: old ? { ...old, ...prior } : null,
      after: next || null,
    });
    return { period: id, revision: revision + 1 };
  });
}

// Include unranked members here without adding them to the ranked standings.
export function competitionMembers(ctx, input) {
  const { period, after } = input;
  requireThat(input.admin === true);
  requireThat(
    typeof period === 'string' &&
      (!after || (typeof after === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(after))),
    400,
    'Invalid page.',
  );
  return ctx.db.runTransaction(
    async (tx) => {
      await authorize(ctx, tx, true);
      const { periods } = await calendar(tx, ctx.ref, ctx.contests);
      const selected = periods.find((p) => p.id === period);
      requireThat(
        selected && ctx.clock() < selected.until,
        409,
        'This competition is no longer open for changes.',
      );
      let query = ctx.root
        .collection('applications')
        .where('status', '==', 'accepted')
        .orderBy(FieldPath.documentId())
        .select('firstName', 'lastName', 'decidedAt', 'revokedAt');
      if (after) query = query.startAfter(after);
      const docs = (await tx.get(query.limit(41))).docs;
      const page = docs.slice(0, 40).filter((doc) => doc.get('decidedAt') && !doc.get('revokedAt'));
      const ids = page.map(doc => doc.id);
      const [rows, estimates] = await Promise.all([
        ids.length ? tx.getAll(...ids.map(id => board(ctx, period).collection('participants').doc(id)), {
          fieldMask: ['revision', 'excluded'],
        }) : [],
        ids.length && phase(selected, ctx.clock()) === 'current'
          ? scoring(tx, ctx, selected).then(p => adminPending(tx, ctx, p, ids)) : [],
      ]);
      return {
        members: page.map((doc, i) => ({
          id: doc.id,
          name: [doc.get('firstName'), doc.get('lastName')].filter(Boolean).join(' ') || 'Project member',
          ...(estimates.length ? { pending: estimates[i] } : {}),
          excluded: !!rows[i].get('excluded'),
          revision: rows[i].get('revision') || 0,
        })),
        next: docs.length > 40 ? docs[39].id : null,
      };
    },
    { readOnly: true },
  );
}
