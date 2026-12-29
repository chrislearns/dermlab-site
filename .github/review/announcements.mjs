import { authorize, batchRef, openBatches, requireThat, timestamp } from './batches.mjs';
import { approvedMember, batchNotice, mailCapacity, day } from './mail-template.mjs';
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
      tx.create(ref, campaign);
      for (let start = 0; start < total; start += pageSize) {
        tx.create(ref.collection('pages').doc(String(start / pageSize)), {
          accounts: ids.slice(start, start + pageSize),
          schedule: schedule.slice(start, start + pageSize),
        });
      }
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
