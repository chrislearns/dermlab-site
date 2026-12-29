import { logModeration } from './activity.mjs';
import { completeAccount, openBatches, requireThat, timestamp, versionRef } from './batches.mjs';
import { prepareScoreCorrection } from './leaderboards.mjs';
import { hash } from './policy.mjs';
import { invalidateReceipt } from './review.mjs';

const size = 10;
const actions = {
  memberPreview: [],
  removeMember: ['requestId', 'preview', 'reason'],
  startInvalidation: ['requestId', 'preview', 'reason'],
  advanceInvalidation: ['requestId', 'step'],
};
const changed = (ok) =>
  requireThat(ok, 409, 'Membership or votes changed. Check the latest information and confirm again.');
const valid = (ok) => requireThat(ok, 400, 'Invalid membership action.');
const progress = ({ requestId, step, total, invalidated, detached, reopened, finished }) => ({
  requestId,
  step,
  total,
  invalidated,
  detached,
  reopened,
  finished,
});
const marker = (doc) => [doc.id, doc.updateTime?.seconds, doc.updateTime?.nanoseconds];

async function preview(tx, root, member, application, tasks) {
  const totals = tasks.length
    ? await tx.getAll(...tasks.map((id) => root.collection('tasks').doc(id).collection('totals').doc(member)))
    : [];
  const counts = await Promise.all(
    tasks.map(
      async (id) =>
        (
          await tx.get(
            root
              .collection('tasks')
              .doc(id)
              .collection('votes')
              .where('uid', '==', member)
              .where('active', '==', true)
              .count(),
          )
        ).data().count,
    ),
  );
  const total = counts.reduce((a, b) => a + b, 0);
  const key = hash(JSON.stringify([root.id, marker(application), totals.map(marker), counts]));
  return { status: application.get('status'), total, preview: key };
}

// Each page, including its progress marker, commits once. Only active receipts
// at or before the original confirmation can enter a job, even after a retry.
async function correctPage(tx, ctx, job) {
  const { ref } = ctx;
  const query = ref
    .collection('votes')
    .where('uid', '==', job.member)
    .where('active', '==', true)
    .orderBy('at', 'desc')
    .startAt(job.cutoff)
    .limit(size + 1);
  const page = await tx.get(query);
  const votes = page.docs.slice(0, size).map((doc) => {
    const vote = doc.data();
    changed(vote.id === doc.id && vote.task === ref.id && vote.project === ctx.root.id);
    return vote;
  });
  if (!votes.length) return true;
  // An active reviewer can contribute at most once to a photo.
  changed(new Set(votes.map((v) => v.batch + '/' + v.photo)).size === votes.length);
  const ids = [...new Set(votes.map((v) => v.batch))];
  const batches = await tx.getAll(...ids.map((id) => ref.collection('batches').doc(id)));
  changed(
    batches.every((doc) => doc.get('openedAt') && ['open', 'paused', 'complete'].includes(doc.get('status'))),
  );
  const versions = [...new Set(batches.map((b) => b.get('version')))];
  const [current, pinned, items, applyScores] = await Promise.all([
    tx.get(ref),
    tx.getAll(...versions.map((version) => versionRef(ref, version))),
    tx.getAll(...votes.map((v) => ref.collection('batches').doc(v.batch).collection('items').doc(v.photo))),
    prepareScoreCorrection(tx, ctx, votes),
  ]);
  changed(items.every((doc) => doc.exists) && pinned.every((doc) => doc.exists));
  const states = new Map(
    batches.map((b) => [
      b.id,
      {
        batch: b.data(),
        ref: b.ref,
        definition: pinned[versions.indexOf(b.get('version'))].data(),
      },
    ]),
  );
  // If a withdrawn dissent resolves a previously open photo, the final
  // unresolved item can complete its batch. Paused batches stay paused.
  const remaining = new Map();
  for (const [id, s] of states) {
    if (s.batch.status === 'open' && items.some((doc, i) => votes[i].batch === id && doc.get('tier') > 0)) {
      const rest = await tx.get(
        s.ref
          .collection('items')
          .where('tier', '>', 0)
          .select()
          .limit(size + 1),
      );
      remaining.set(id, new Set(rest.docs.map((doc) => doc.id)));
    }
  }
  const open = new Set(openBatches(current.data()));
  let changedOpen = false;
  const corrections = votes.map((v, i) => {
    const s = states.get(v.batch);
    const item = items[i].data();
    changed(item.id === v.photo && s.batch.id === v.batch);
    const correction = invalidateReceipt(tx, ctx, s, item, v, job.requestId);
    if (correction.reopened) {
      job.reopened++;
      if (s.batch.status === 'complete' && !open.has(v.batch)) {
        tx.update(s.ref, { status: 'open', completedAt: null });
        open.add(v.batch);
        changedOpen = true;
      }
      remaining.get(v.batch)?.add(item.id);
    } else if (correction.resolved) remaining.get(v.batch)?.delete(item.id);
    job.detached += correction.detached;
    job.invalidated++;
    return correction;
  });
  changed(job.invalidated <= job.total);
  for (const [id, rest] of remaining) {
    const s = states.get(id);
    if (!rest.size && s.batch.staged === s.batch.size) {
      tx.update(s.ref, { status: 'complete', completedAt: timestamp() });
      open.delete(id);
      changedOpen = true;
    }
  }
  if (changedOpen) tx.update(ref, { openBatches: [...open] });
  applyScores(corrections);
  return page.size <= size;
}

export async function moderate(db, user, input, projects, contests, clock) {
  const { project, member, action, requestId, reason } = input;
  valid(
    typeof action === 'string' &&
      Object.hasOwn(actions, action) &&
      typeof project === 'string' &&
      /^[a-z0-9][a-z0-9-]{0,79}$/.test(project) &&
      typeof member === 'string' &&
      /^[a-zA-Z0-9_-]{1,128}$/.test(member) &&
      Object.keys(input).every((k) => ['project', 'member', 'action', ...actions[action]].includes(k)),
  );
  if (action !== 'memberPreview')
    valid(typeof requestId === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(requestId));
  if (action === 'advanceInvalidation') valid(Number.isSafeInteger(input.step) && input.step >= 0);
  if (actions[action].includes('reason'))
    valid(
      typeof reason === 'string' &&
        reason.trim().length > 0 &&
        reason.length <= 300 &&
        typeof input.preview === 'string' &&
        /^[a-f0-9]{64}$/.test(input.preview),
    );
  requireThat(user.uid !== member);
  const root = db.collection('projects').doc(project);
  const role = db.collection('projectAdmins');
  const profiles = db.collection('profiles');
  const locks = root.collection('memberModeration').doc(member);
  const records = root.collection('memberActions');
  const tasks = Object.hasOwn(projects, project) ? projects[project].map((t) => t.id) : [];
  return db.runTransaction(async (tx) => {
    const [actor, account, study, protectedUser, application, lock] = await tx.getAll(
      role.doc(user.uid),
      profiles.doc(user.uid),
      root,
      role.doc(member),
      root.collection('applications').doc(member),
      locks,
    );
    requireThat(
      actor.get('canModerateMembers') === true &&
        completeAccount(account.data()) &&
        study.exists &&
        !protectedUser.exists &&
        ['accepted', 'revoked'].includes(application.get('status')),
    );
    const active = lock.get('active');
    if (action === 'memberPreview') {
      if (active)
        return { status: application.get('status'), job: progress((await tx.get(records.doc(active))).data()) };
      return preview(tx, root, member, application, tasks);
    }

    const record = records.doc(requestId);
    const prior = (await tx.get(record)).data();
    if (prior) {
      requireThat(prior.member === member && prior.actor === user.uid);
      if (action !== 'advanceInvalidation') {
        changed(prior.action === action && prior.preview === input.preview && prior.reason === reason.trim());
        return action === 'removeMember' ? { removed: true } : progress(prior);
      }
      changed(prior.action === 'startInvalidation' && input.step <= prior.step);
      if (prior.finished || input.step < prior.step) return progress(prior);
      changed(active === requestId && tasks.includes(prior.tasks[prior.index]));
      const ref = root.collection('tasks').doc(prior.tasks[prior.index]);
      if (await correctPage(tx, { db, root, user, ref, clock, contests }, prior)) prior.index++;
      prior.step++;
      prior.finished = prior.index === prior.tasks.length;
      if (prior.finished) {
        tx.delete(locks);
        logModeration(tx, db, user.uid, project, 'votesInvalidated', member, requestId);
      }
      tx.update(record, {
        ...progress(prior),
        index: prior.index,
        updatedAt: timestamp(),
        ...(prior.finished ? { finishedAt: timestamp() } : {}),
      });
      return progress(prior);
    }
    changed(!active && action !== 'advanceInvalidation');
    const plan = await preview(tx, root, member, application, tasks);
    changed(plan.preview === input.preview);
    const audit = {
      requestId,
      project,
      member,
      actor: user.uid,
      action,
      reason: reason.trim(),
      preview: plan.preview,
      total: plan.total,
      at: timestamp(),
    };
    if (action === 'removeMember') {
      changed(plan.status === 'accepted');
      tx.update(application.ref, { status: 'revoked', revokedBy: user.uid, revokedAt: timestamp() });
      for (const [group, mirror] of [
        ['reviewers', 'projectReviews'],
        ['invitations', 'projectInvitations'],
      ]) {
        tx.delete(root.collection(group).doc(member));
        tx.delete(profiles.doc(member).collection(mirror).doc(project));
      }
      tx.create(record, { ...audit, finished: true });
      logModeration(tx, db, user.uid, project, 'membershipRevoked', member, requestId);
      return { removed: true };
    }
    changed(plan.total > 0);
    const job = {
      ...audit,
      cutoff: timestamp(),
      tasks,
      index: 0,
      step: 0,
      invalidated: 0,
      reopened: 0,
      detached: 0,
      finished: false,
    };
    tx.create(record, job);
    tx.set(locks, { active: requestId });
    return progress(job);
  });
}
