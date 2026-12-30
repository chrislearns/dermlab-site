import { authorize, batchRef, openBatches, requireThat, timestamp } from './batches.mjs';
import { approvedMember, batchNotice, memberNotice, mailCapacity, day } from './mail-template.mjs';
import { matchesMilestones } from './requirements.mjs';
import { hash } from './policy.mjs';

// The private sender needs no permission to list members. Each immutable page
// produces one creation event, and the worker fans it out to named, individual tasks.
const pageSize = 40;

// Estimate the next available dispatch time for each person so a large
// announcement doesn't flood the queue with rate-limited tasks. The worker
// still reserves actual capacity in a transaction shared with approval mail.
function dispatchTimes(reservations, total, now) {
  const slots = reservations.slice().sort((a, b) => a - b);
  const schedule = [];
  for (let i = 0; i < total; i++) {
    const next = Math.max(now, (slots.at(-100) ?? 0) + day + 1000, (slots.at(-3000) ?? 0) + 31 * day + 1000);
    slots.push(next);
    schedule.push(Math.min(next, now + 29 * day));
  }
  return schedule;
}

async function audience(tx, ctx) {
  const [members, reviewers, admins] = await Promise.all([
    tx.get(
      ctx.root
        .collection('applications')
        .where('status', '==', 'accepted')
        .select('status', 'decidedAt', 'revokedAt'),
    ),
    tx.get(ctx.root.collection('reviewers').select()),
    tx.get(ctx.db.collection('projectAdmins').select()),
  ]);
  const ids = new Set();
  for (const doc of members.docs) if (approvedMember(doc.data())) ids.add(doc.id);
  for (const doc of [...reviewers.docs, ...admins.docs]) ids.add(doc.id);
  return [...ids].sort();
}

function summary(campaign) {
  const { model, total, submitted = 0, suppressed = 0, failed = 0, uncertain = 0 } = campaign;
  return { queued: true, model, total, submitted, suppressed, failed, uncertain };
}

function queuePages(tx, ref, campaign, ids, schedule, approvals) {
  tx.create(ref, campaign);
  for (let start = 0; start < ids.length; start += pageSize) {
    tx.create(ref.collection('pages').doc(String(start / pageSize)), {
      accounts: ids.slice(start, start + pageSize),
      schedule: schedule.slice(start, start + pageSize),
      ...(approvals ? { approvals: approvals.slice(start, start + pageSize) } : {}),
    });
  }
}

// Freeze the accounts actually displayed, including search and local filters.
// Check the selected milestones against the same records as the member chart.
async function groupApprovals(tx, ctx, task, ids, group) {
  const approvals = [];
  for (let start = 0; start < ids.length; start += 200) {
    const part = ids.slice(start, start + 200);
    const read = (collection, fieldMask) =>
      tx.getAll(...part.map(id => collection.doc(id)), { fieldMask });
    const [members, receipts, totals] = await Promise.all([
      read(ctx.root.collection('applications'), ['status', 'decidedAt', 'revokedAt']),
      group.onboarded === undefined ? [] : read(ctx.ref.collection('acknowledgements'), ['requirements']),
      group.reviewed === undefined ? [] : read(ctx.ref.collection('totals'), ['count']),
    ]);
    for (const [i, doc] of members.entries()) {
      const member = doc.data();
      requireThat(
        approvedMember(member) && member.decidedAt.isEqual &&
          matchesMilestones(ctx, task, group, receipts[i]?.data(), totals[i]?.data()),
        409, 'This group has changed. Refresh the members list and select the group again.',
      );
      approvals.push(member.decidedAt);
    }
  }
  return approvals;
}

export async function memberEmail(ctx, input) {
  const send = input.action === 'sendMemberEmail';
  const { accounts, group, draft, subject, body } = input;
  const keys = ['project', 'action', 'accounts', 'group', 'draft', 'subject', 'body', ...(send ? ['confirm'] : [])];
  requireThat(
    Object.keys(input).every(key => keys.includes(key)) &&
      typeof draft === 'string' && /^[a-f0-9-]{36}$/.test(draft) &&
      Array.isArray(accounts) && accounts.length > 0 && accounts.length <= 3000 &&
      accounts.every(id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id)) &&
      new Set(accounts).size === accounts.length &&
      group && typeof group === 'object' && !Array.isArray(group) &&
      Object.entries(group).every(([key, value]) => ['onboarded','reviewed'].includes(key) && typeof value === 'boolean') &&
      (!send || (typeof input.confirm === 'string' && /^[a-f0-9]{64}$/.test(input.confirm))),
    400, 'Select up to 3,000 project members and preview the email first.',
  );
  const copy = memberNotice(ctx.root.id, subject, body);
  requireThat(copy, 400, 'Use plain text without links or email addresses. Keep the subject on one line.');
  const { model, message } = copy;
  const actor = ctx.user.uid;
  const ids = [...accounts].sort();
  const total = ids.length;
  const ref = ctx.ref.collection('batchAnnouncements').doc('members-' + hash(JSON.stringify([actor, draft])));
  const fingerprint = hash(JSON.stringify([ref.path, message, ids, group.onboarded, group.reviewed]));
  return ctx.db.runTransaction(async tx => {
    const { task } = await authorize(ctx, tx, true);
    const [existing, config, usage] = await tx.getAll(
      ref, ctx.db.doc('approvalMail/settings'), ctx.db.doc('approvalMail/quota'),
    );
    // Repeating a confirmation after a lost response returns the original
    // receipt, even if someone already acted on their email.
    if (existing.exists) {
      requireThat(send && existing.get('preview') === input.confirm && existing.get('fingerprint') === fingerprint,
        409, 'This draft has already been queued.');
      return summary(existing.data());
    }
    requireThat(config.get('enabled') === true && config.get('memberEmailsEnabled') === true,
      409, 'Member email is unavailable. Try again later.');
    const approvals = await groupApprovals(tx, ctx, task, ids, group);
    const preview = hash(JSON.stringify([fingerprint, approvals.map(at => [at.seconds, at.nanoseconds])]));
    const now = ctx.clock();
    const { available, recent } = mailCapacity(usage.data(), now);
    if (!send) return { queued: false, model, total, available, preview };
    requireThat(input.confirm === preview, 409, 'The email or group changed. Preview it again before sending.');
    const campaign = {
      kind: 'member-email', actor, model, message, group, total, createdAt: timestamp(), preview, fingerprint,
    };
    queuePages(tx, ref, campaign, ids, dispatchTimes(recent, total, now), approvals);
    tx.create(ctx.ref.collection('operations').doc(), {
      action: 'sendMemberEmail', uid: actor, campaign: ref.id, total, at: timestamp(),
    });
    return summary(campaign);
  }, { readOnly: !send });
}

// Neither the preview nor an ordinary batch release writes a delivery request.
// A confirmation belongs to one operator, one open release, one message and
// one exact set of accounts. The client supplies no copy or recipient list.
export async function announcement(ctx, input) {
  requireThat(input.admin === true);
  const send = input.action === 'sendBatchEmail';
  const keys = ['action', 'project', 'task', 'admin', 'batch', ...(send ? ['confirm'] : [])];
  requireThat(
    Object.keys(input).every((k) => keys.includes(k)) &&
      (!send || (typeof input.confirm === 'string' && /^[a-f0-9]{64}$/.test(input.confirm))),
    400,
    'Preview the announcement first.',
  );
  const batch = batchRef(ctx, input.batch);
  const ref = ctx.ref.collection('batchAnnouncements').doc(batch.id);
  return ctx.db.runTransaction(
    async (tx) => {
      const { task } = await authorize(ctx, tx, true);
      const [release, existing, project, config, usage] = await tx.getAll(
        batch,
        ref,
        ctx.root,
        ctx.db.doc('approvalMail/settings'),
        ctx.db.doc('approvalMail/quota'),
      );
      if (existing.exists) return summary(existing.data());
      const current = release.data();
      requireThat(
        current?.status === 'open' &&
          current.openedAt &&
          openBatches(task).includes(batch.id) &&
          current.staged === current.size &&
          current.size > 0,
        409,
        'Select a released batch that is open for review.',
      );
      requireThat(
        config.get('enabled') === true && config.get('batchAnnouncementsEnabled') === true,
        409,
        'Batch email is unavailable. Please refresh before trying again.',
      );
      const ids = await audience(tx, ctx);
      requireThat(
        ids.length > 0 && ids.every((id) => /^[A-Za-z0-9_-]{1,128}$/.test(id)),
        409,
        'Check the project roster before sending.',
      );
      const study = { name: project.get('name') || '', privacy: project.get('privacy') || 'private' };
      const { model, message } = batchNotice(ctx.root.id, study, current.size);
      const actor = ctx.user.uid;
      const total = ids.length;
      const preview = hash(JSON.stringify([actor, ref.path, current.openedAt.toMillis(), message, ids]));
      const now = ctx.clock();
      const { available, recent } = mailCapacity(usage.data(), now);
      if (!send) return { queued: false, model, total, available, preview };
      requireThat(
        input.confirm === preview,
        409,
        'The recipients or email changed. Preview the latest version before sending.',
      );
      const schedule = dispatchTimes(recent, total, now);
      const campaign = {
        actor,
        model,
        message,
        study,
        total,
        createdAt: timestamp(),
        openedAt: current.openedAt,
        preview,
      };
      queuePages(tx, ref, campaign, ids, schedule);
      tx.update(batch, { announcementQueued: true });
      tx.create(ctx.ref.collection('operations').doc(), {
        action: 'sendBatchEmail',
        uid: actor,
        batch: batch.id,
        total,
        at: timestamp(),
      });
      return summary(campaign);
    },
    { readOnly: !send },
  );
}
