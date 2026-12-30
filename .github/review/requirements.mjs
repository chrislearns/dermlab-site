import { randomUUID } from 'node:crypto';

// Gates are task policy, independent of the batch's pinned consensus rules.
// Evaluate them against server-owned evidence in the same transaction as access.
export function tutorialKey(ctx, task) {
  const prefix = 'tutorials/' + ctx.root.id + '/' + ctx.ref.id + '/';
  const base = 'gs://dermlab-223b5-derm1m-archive/' + prefix;
  if (typeof task.tutorialUrl !== 'string' || !task.tutorialUrl.startsWith(base)) return null;
  const file = task.tutorialUrl.slice(base.length);
  return /^[a-f0-9]{64}\.mp4$/.test(file) ? prefix + file : null;
}

// Read only the movie header of a hash-verified, operator-uploaded MP4.
// Work is bounded by the box count, independent of the amount of video data.
function box(bytes, kind) {
  if (!bytes) return;
  let found;
  let count = 0;
  for (let offset = 0; offset < bytes.length; ) {
    if (++count > 1024 || bytes.length - offset < 8) return;
    let length = bytes.readUInt32BE(offset);
    const header = length === 1 ? 16 : 8;
    if (bytes.length - offset < header) return;
    if (length === 1) length = Number(bytes.readBigUInt64BE(offset + 8));
    else if (length === 0) length = bytes.length - offset;
    if (length < header || length > bytes.length - offset) return;
    if (bytes.toString('latin1', offset + 4, offset + 8) === kind) {
      if (found) return;
      found = bytes.subarray(offset + header, offset + length);
    }
    offset += length;
  }
  return found;
}
const validDuration = (ms) => Number.isSafeInteger(ms) && ms > 0 && ms <= 86400000;
export function movieDuration(bytes) {
  const movie = box(box(bytes, 'moov'), 'mvhd');
  if (!movie || movie.length < 20 || movie[0] > 1) return null;
  const wide = movie[0] === 1;
  if (wide && movie.length < 32) return null;
  const scale = movie.readUInt32BE(wide ? 20 : 12);
  const ticks = wide ? Number(movie.readBigUInt64BE(24)) : movie.readUInt32BE(16);
  const ms = Math.round((ticks * 1000) / scale);
  if (!scale || !Number.isSafeInteger(ticks) || (!wide && ticks === 0xffffffff)) return null;
  return validDuration(ms) ? ms : null;
}

const tutorialRevision = 1;
const mediaHash = (ctx, task) => tutorialKey(ctx, task)?.slice(-68, -4);
// Only an operator can list compatible completions. Bind the exception to
// one replacement video. Future releases require their own explicit decision.
function compatibleReceipt(task, prior) {
  const carry = task.tutorialCompatibility;
  return carry?.tutorialUrl === task.tutorialUrl &&
    Array.isArray(carry?.completedMedia) && carry.completedMedia.length <= 32 &&
    carry.completedMedia.every((v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)) &&
    carry.completedMedia.includes(prior);
}
const checks = {
  watchTutorial(ctx, task, rule, evidence) {
    const hash = mediaHash(ctx, task);
    const valid =
      !!hash && rule?.revision === tutorialRevision && Object.keys(rule).every((name) => name === 'revision');
    return {
      valid,
      complete:
        valid &&
        (evidence?.mediaHash === hash || compatibleReceipt(task, evidence?.mediaHash)) &&
        evidence.revision === tutorialRevision &&
        validDuration(evidence.durationMs) &&
        evidence.watchedMs === evidence.durationMs &&
        !!evidence.completedAt?.toMillis,
    };
  },
};

// A group is the intersection of the selected milestones. A member can
// have reviews from a previous tutorial, so neither implies the other.
export function matchesMilestones(ctx, task, group, receipt, totals) {
  if (!task || !group) return false;
  const check = evaluateRequirements(ctx, task, receipt);
  return !!check.results.watchTutorial &&
    (group.onboarded === undefined || group.onboarded === check.ready) &&
    (group.reviewed === undefined || group.reviewed === (totals?.count > 0));
}

export function evaluateRequirements(ctx, task, receipt) {
  const configured = task.reviewRequirements ?? {};
  const rules = { ...configured };
  // Attaching a tutorial opts every task into the same rule. An invalid
  // attachment, unknown rule, or explicit but broken configuration fails closed.
  if (task.tutorialUrl != null && !Object.hasOwn(rules, 'watchTutorial'))
    rules.watchTutorial = { revision: tutorialRevision };
  const results = Object.create(null);
  let ready = !!configured && typeof configured === 'object' && !Array.isArray(configured);
  for (const [name, rule] of Object.entries(rules)) {
    const result = Object.hasOwn(checks, name)
      ? checks[name](ctx, task, rule, receipt?.requirements?.[name])
      : { valid: false, complete: false };
    results[name] = result;
    ready = ready && result.valid && result.complete;
  }
  return { ready, results };
}

// A single writer per user, task and media version. Checkpointing every few
// seconds keeps the review hot path at its existing single receipt read.
const progressRef = (ctx, task) =>
  ctx.ref.collection('tutorialProgress').doc(ctx.user.uid).collection('versions').doc(mediaHash(ctx, task));
// Only look up progress for members without a completion. Issuing the first
// playback session already creates this record, even before the first checkpoint.
export async function firstTutorial(ctx, tx, state) {
  const lesson = state.requirements.results.watchTutorial;
  if (!lesson?.valid || lesson.complete || state.receiptData?.requirements?.watchTutorial) return false;
  return !(await tx.get(progressRef(ctx, state.task))).exists;
}

const intervalMs = 6000;
const maxRate = 2;
const maxAdvanceMs = 16000;
export async function issuePlayback(ctx, tx, state, durationMs) {
  const requirement = state.requirements.results.watchTutorial;
  if (requirement.complete) return { complete: true };
  const ref = progressRef(ctx, state.task);
  const previous = (await tx.get(ref)).data();
  const saved =
    previous?.revision === tutorialRevision &&
    previous?.durationMs === durationMs &&
    previous.watchedMs < durationMs
      ? previous.watchedMs
      : 0;
  const token = randomUUID();
  const now = ctx.clock();
  tx.set(ref, {
    token,
    revision: tutorialRevision,
    durationMs,
    watchedMs: saved,
    baselineMs: saved,
    issuedAt: now,
    updatedAt: now,
    checkpoints: previous?.checkpoints || 0,
  });
  return { token, watchedMs: saved, intervalMs, maxRate, durationMs };
}

export async function recordPlayback(ctx, tx, state, input, requireThat, timestamp) {
  const requirement = state.requirements.results.watchTutorial;
  requireThat(requirement?.valid, 409, 'Reload the current tutorial.');
  if (requirement.complete)
    return { complete: true, watchedMs: state.receiptData.requirements.watchTutorial.durationMs };
  const ref = progressRef(ctx, state.task);
  const previous = (await tx.get(ref)).data();
  requireThat(
    previous &&
      typeof previous.token === 'string' &&
      previous.token === input.token &&
      previous.revision === tutorialRevision &&
      validDuration(previous.durationMs),
    409,
    'Reopen the tutorial to resume on this device.',
  );
  const { durationMs } = previous;
  const now = ctx.clock();
  const watchedMs = input.watchedMs;
  const advance = watchedMs - previous.watchedMs;
  const finished = input.ended === true;
  requireThat(
    Number.isSafeInteger(watchedMs) &&
      advance >= 0 &&
      watchedMs <= durationMs &&
      finished === (watchedMs === durationMs),
    409,
    'Resume from the last saved point.',
  );
  if (!advance) return { complete: false, watchedMs };
  // Bound both the single increment and cumulative time. Neither waiting in a
  // paused tab nor repeated rapid requests can buy a jump to the end.
  const available = (now - previous.updatedAt) * maxRate + (previous.creditMs ?? 0);
  requireThat(
    advance <= maxAdvanceMs &&
      advance <= available &&
      watchedMs - previous.baselineMs <= (now - previous.issuedAt) * maxRate,
    409,
    'Resume from the last saved point.',
  );
  const changes = {
    watchedMs,
    creditMs: Math.min(1300, available - advance),
    updatedAt: now,
    checkpoints: previous.checkpoints + 1,
  };
  if (finished) {
    const completion = {
      revision: tutorialRevision,
      mediaHash: mediaHash(ctx, state.task),
      durationMs,
      watchedMs,
      completedAt: timestamp(),
    };
    tx.set(state.receipt, { requirements: { watchTutorial: completion } }, { merge: true });
    Object.assign(changes, { token: null, completedAt: timestamp() });
  }
  tx.update(ref, changes);
  return { complete: finished, watchedMs };
}
