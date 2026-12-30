import { createHash } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { deliverNotice } from './approval-mail.mjs';
import { approvedMember, batchNotice, memberNotice } from './mail-template.mjs';
import { matchesMilestones } from './requirements.mjs';
import { isDeepStrictEqual } from 'node:util';

// A batch of photos has exactly one announcement. An account with several
// roles still owns just one receipt and one named task for this release.
const digest = (value) => createHash('sha256').update(value).digest('hex');
const pagePath =
  /^projects\/([a-z0-9][a-z0-9-]{0,79})\/tasks\/([a-z0-9_-]{1,80})\/batchAnnouncements\/([a-f0-9]{2}|members-[a-f0-9]{64})\/pages\/(0|[1-9]\d{0,7})$/;
const campaignPath = ({ project, task, batch }) =>
  'projects/' + project + '/tasks/' + task + '/batchAnnouncements/' + batch;
export function batchMailId(job) {
  const { project, task, batch, page, uid } = job;
  if (
    ![project, task, batch, page, uid].every((v) => typeof v === 'string' && !v.includes('/')) ||
    !pagePath.test(campaignPath(job) + '/pages/' + page) ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(uid)
  )
    throw Error('Invalid batch mail job');
  return digest(JSON.stringify(['batch-announcement', project, task, batch, uid]));
}

// Event bodies never supply recipients. Only the private immutable roster
// written by the review service on a confirmed send is authoritative.
export async function queueBatchPage(db, path, enqueue, now = Date.now) {
  const found = pagePath.exec(path);
  if (!found) return 'ignored';
  const [, project, task, batch, page] = found;
  const ref = db.doc(path);
  const [source, campaign] = await db.getAll(ref, ref.parent.parent);
  const data = source.data();
  if (
    !campaign.exists ||
    !data?.accounts?.length ||
    data.accounts.length > 40 ||
    data.accounts.length !== data.schedule?.length ||
    source.get('enqueuedAt')
  )
    return 'ignored';
  const jobs = data.accounts.map((uid, i) => {
    const job = { project, task, batch, page, uid };
    return { id: batchMailId(job), job, time: data.schedule[i] };
  });
  for (let i = 0; i < jobs.length; i += 5) {
    await Promise.all(
      jobs.slice(i, i + 5).map(({ id, job, time }) => enqueue(id, job, time > now() ? time : undefined)),
    );
  }
  await ref.update({ enqueuedAt: FieldValue.serverTimestamp() });
  return 'queued';
}

// Unlike a release, a hand-written email is only for the selected members.
// A queued reminder may become obsolete while waiting for a quota slot.
async function prepareMemberEmail({ db, tx, root, campaign, source, claim, job, id, data }) {
  if (!approvedMember(data)) return null;
  const { task, project, uid } = job;
  const ref = root.collection('tasks').doc(task);
  const [notice, roster, prior, current] = await tx.getAll(campaign, source, claim, ref);
  const original = notice.data();
  const index = roster.get('accounts')?.indexOf(uid);
  if (original?.kind !== 'member-email' || !(index >= 0) ||
      !roster.get('approvals')?.[index]?.isEqual(data.decidedAt) ||
      (prior.exists && prior.get('id') !== id)) return null;
  const { group, actor, model } = original;
  const [admin, receipt, totals] = await Promise.all([
    tx.get(db.collection('projectAdmins').doc(actor)),
    group.onboarded !== undefined && tx.get(ref.collection('acknowledgements').doc(uid)),
    group.reviewed !== undefined && tx.get(ref.collection('totals').doc(uid)),
  ]);
  if (!admin.exists || !matchesMilestones({ root, ref }, current.data(), group,
    receipt && receipt.data(), totals && totals.data())) return null;
  const copy = memberNotice(project, model.subject, model.intro);
  if (!copy || !isDeepStrictEqual(copy.model, model) || !isDeepStrictEqual(copy.message, original.message)) return null;
  return {
    message: copy.message,
    claim: prior.exists ? null : claim,
    metadata: { kind: 'member-email', templateId: 5, task, campaign: campaign.id, announcedBy: actor },
  };
}

export async function deliverBatchMail(db, job, services) {
  const id = batchMailId(job);
  const { project, task, batch, uid, page } = job;
  const root = db.collection('projects').doc(project);
  const campaign = db.doc(campaignPath(job));
  const source = campaign.collection('pages').doc(page);
  if (!(await source.get()).get('accounts')?.includes(uid)) return 'ignored';
  const log = campaign.collection('receipts').doc(id);
  try {
    await log.create({ status: 'queued', uid, queuedAt: FieldValue.serverTimestamp() });
  } catch (e) {
    if (e.code !== 6) throw e;
  }
  return deliverNotice(db, job, services, {
    id,
    log,
    campaign,
    async prepare({ tx, data, config, address }) {
      const claim = campaign.collection('addresses').doc(digest(address.toLowerCase()));
      if (batch.startsWith('members-')) {
        if (config.memberEmailsEnabled !== true) return null;
        return prepareMemberEmail({ db, tx, root, campaign, source, claim, job, id, data });
      }
      if (config.batchAnnouncementsEnabled !== true) return null;
      const [notice, release, admin, reviewer, prior, roster] = await tx.getAll(
        campaign,
        root.collection('tasks').doc(task).collection('batches').doc(batch),
        db.collection('projectAdmins').doc(uid),
        root.collection('reviewers').doc(uid),
        claim,
        source,
      );
      const original = notice.data();
      if (
        !original ||
        !roster.get('accounts')?.includes(uid) ||
        (!admin.exists && !reviewer.exists && !approvedMember(data)) ||
        release.get('announcementQueued') !== true ||
        release.get('status') !== 'open' ||
        !release.get('openedAt')?.isEqual(original.openedAt) ||
        (prior.exists && prior.get('id') !== id)
      )
        return null;
      // Use exactly the reviewed copy, even after a later project rename.
      // The template owns all links and HTML, never a browser field.
      const { model, message } = batchNotice(project, original.study, release.get('size'));
      if (!isDeepStrictEqual(model, original.model) || !isDeepStrictEqual(message, original.message))
        return null;
      return {
        message,
        claim: prior.exists ? null : claim,
        metadata: { kind: 'batch-announcement', templateId: 2, task, batch, announcedBy: original.actor },
      };
    },
  });
}
