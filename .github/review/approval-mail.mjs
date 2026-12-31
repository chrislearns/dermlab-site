import { createHash } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';

import { validRejection } from './rejection-copy.mjs';
import { approvalMessage, rejectionMessage, day, mailCapacity } from './mail-template.mjs';
export { approvalMessage };

const retryWindow = 23 * 3_600_000;
const validProject = /^[a-z0-9][a-z0-9-]{0,79}$/;
const validAccount = /^[A-Za-z0-9_-]{1,128}$/;
// Older approval jobs have no decision field. Keep their identifiers stable.
export function approvalId({ project, uid, attempt, decision = 'accepted' }) {
  if (
    typeof project !== 'string' ||
    !validProject.test(project) ||
    typeof uid !== 'string' ||
    !validAccount.test(uid) ||
    !['accepted', 'rejected'].includes(decision) ||
    !Number.isSafeInteger(attempt) ||
    attempt < 1
  )
    throw Error('Invalid approval');
  return createHash('sha256')
    .update(JSON.stringify([project, uid, attempt, decision]))
    .digest('hex');
}

function isCurrent(data, config, { attempt, decision = 'accepted' }, catchUp = false) {
  const rejecting = decision === 'rejected';
  const since = rejecting ? config?.rejectionSince : config?.since;
  return (
    config?.enabled === true &&
    since?.toMillis?.() > 0 &&
    data?.status === decision &&
    (!rejecting || (!catchUp && validRejection(data.rejectionEmail))) &&
    !data.revokedAt &&
    data.attempt === attempt &&
    Number.isSafeInteger(attempt) &&
    attempt > 0 &&
    !!data.decidedBy &&
    (catchUp
      ? data.decidedAt?.toMillis() <= since.toMillis()
      : data.decidedAt?.toMillis() > since.toMillis()) &&
    data.decidedAt.toMillis() >= data.submittedAt?.toMillis()
  );
}

// Only the private Eventarc service can enqueue. Ignore event bodies entirely.
// The authoritative application and the activation watermark cover delayed and reordered events.
export async function queueApproval(db, path, enqueue) {
  const parts = path?.split('/');
  if (
    parts?.length !== 4 ||
    parts[0] !== 'projects' ||
    parts[2] !== 'applications' ||
    !validProject.test(parts[1]) ||
    !validAccount.test(parts[3])
  )
    return 'ignored';
  const [, project, , uid] = parts;
  const [entry, settings] = await db.getAll(db.doc(path), db.doc('approvalMail/settings'));
  const application = entry.data();
  const job = {
    project, uid, attempt: application?.attempt,
    ...(application?.status === 'rejected' ? { decision: 'rejected' } : {}),
  };
  if (!isCurrent(application, settings.data(), job)) return 'ignored';
  const id = approvalId(job);
  const log = db.doc('approvalMail/' + id);
  try {
    await log.create({
      status: 'queued',
      decidedAt: application.decidedAt,
      queuedAt: FieldValue.serverTimestamp(),
    });
  } catch (e) {
    if (e.code !== 6) throw e;
    if ((await log.get()).data()?.status !== 'queued') return 'duplicate';
  }
  // Name collisions in Cloud Tasks count as success, including retry after a lost acknowledgement.
  await enqueue(id, job);
  return 'queued';
}

export async function submitApproval(
  token,
  id,
  address,
  project,
  request = fetch,
  message = approvalMessage(project),
) {
  if (!token || !/^[a-f0-9]{64}$/.test(id)) throw Error('Missing mail configuration');
  const response = await request('https://api.resend.com/emails', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + token,
      'Idempotency-Key': 'approval/' + id,
    },
    body: JSON.stringify({ ...message, to: [address], tags: [{ name: 'dermlab_id', value: id }] }),
  });
  // Never log the response body. A rejection may echo account information.
  if (response.status === 429) return { status: 'limited' };
  if (response.status === 400 || response.status === 422) return { status: 'failed' };
  if (!response.ok) throw Error('Mail request failed');
  const value = await response.json();
  if (!/^[a-f0-9-]{36}$/i.test(value?.id)) throw Error('Invalid receipt');
  return { status: 'submitted', providerId: value.id };
}

const terminal = new Set(['submitted', 'failed', 'suppressed', 'check-receipt']);
export function deliverApproval(db, job, services) {
  const id = approvalId(job);
  return deliverNotice(db, job, services, {
    id,
    log: db.doc('approvalMail/' + id),
    prepare({ data, config, previous, address, root }) {
      // Only a provisioned receipt can cover an older approval.
      if (
        !isCurrent(data, config, job, previous.catchUp === true) ||
        !data.decidedAt.isEqual(previous.decidedAt) ||
        data.email?.toLowerCase() !== address.toLowerCase()
      )
        return null;
      if (job.decision === 'rejected') {
        return {
          message: rejectionMessage(job.project, data.rejectionEmail),
          metadata: { kind: 'rejection', templateId: 3, attempt: job.attempt, decidedAt: data.decidedAt },
        };
      }
      return {
        message: approvalMessage(job.project, root),
        metadata: {
          kind: 'approval',
          templateId: 1,
          catchUp: previous.catchUp === true,
          decidedAt: data.decidedAt,
        },
      };
    },
  });
}

// Every notification uses the same verified account lookup, quota, receipt,
// provider idempotency window and delivery audit. Each source must independently
// verify its own authorization and produce a server-owned message.
export async function deliverNotice(
  db,
  { project, uid },
  { lookup, submit, now = Date.now },
  { id, log, prepare, campaign, onStatus },
) {
  const settings = db.doc('approvalMail/settings');
  function tally(tx, status) {
    if (campaign)
      tx.update(campaign, {
        [status === 'check-receipt' ? 'uncertain' : status]: FieldValue.increment(1),
      });
  }
  const study = db.doc('projects/' + project);
  const entry = study.collection('applications').doc(uid);
  const mail = db.doc('emailLog/' + id);
  const quota = db.doc('approvalMail/quota');
  const record = (await log.get()).data();
  if (!record || terminal.has(record.status)) return 'ignored';

  let account;
  try {
    account = await lookup(uid);
  } catch (e) {
    if (e.code !== 'auth/user-not-found') throw Error('Account verification unavailable');
  }
  const address = account?.email;
  const verified =
    account?.uid === uid &&
    !account.disabled &&
    account.emailVerified === true &&
    typeof address === 'string' &&
    address.length <= 254 &&
    /^[^\s<>,;@"\\]+@[^\s<>,;@"\\]+$/.test(address);
  const outcome = await db.runTransaction(async (tx) => {
    const [receipt, config, current, root, usage, audit] = await tx.getAll(
      log,
      settings,
      entry,
      study,
      quota,
      mail,
    );
    const previous = receipt.data();
    if (!previous || terminal.has(previous.status)) return 'ignored';
    const data = current.data();
    const end = (status) => {
      onStatus?.(tx);
      if (audit.exists) tx.update(mail, { status, updatedAt: FieldValue.serverTimestamp() });
      tx.update(log, { status, finishedAt: FieldValue.serverTimestamp() });
      tally(tx, status);
      return status;
    };
    if (audit.data()?.providerId) {
      onStatus?.(tx);
      tx.update(log, {
        providerId: audit.data().providerId,
        status: 'submitted',
        finishedAt: FieldValue.serverTimestamp(),
      });
      tally(tx, 'submitted');
      return 'submitted';
    }
    const time = now();
    if (previous.leaseUntil > time) return 'retry';
    if (
      !verified ||
      config.get('enabled') !== true ||
      root.get('status') !== 'active' ||
      (audit.exists && audit.data().recipient !== address)
    )
      return end('suppressed');
    const prepared = await prepare({ tx, data, config: config.data(), previous, address, root: root.data() });
    if (!prepared) return end('suppressed');
    // Never risk resending after the provider's 24-hour idempotency window.
    if (previous.firstTry && time - previous.firstTry >= retryWindow) return end('check-receipt');
    if (!previous.reservedAt || time - previous.reservedAt >= day) {
      // A rolling window is conservative even across calendar and billing boundaries.
      const { recent, available } = mailCapacity(usage.data(), time);
      if (!available) return 'limited';
      tx.set(quota, { reservations: [...recent, time] });
      tx.update(log, { reservedAt: time });
    }
    tx.update(log, {
      status: 'sending',
      leaseUntil: time + 60_000,
      firstTry: previous.firstTry || time,
      uncertain: !!previous.firstTry,
      attempts: FieldValue.increment(1),
    });
    // Freeze the exact message before dispatch. Even a retry after an edit must
    // present identical content for the same provider idempotency key.
    const timestamp = FieldValue.serverTimestamp();
    const fields = { status: 'sending', attempts: FieldValue.increment(1), lastAttemptAt: timestamp };
    if (audit.exists) {
      tx.update(mail, fields);
      const { sender: from, subject, text, html } = audit.data();
      return { from, subject, text, html };
    }
    const { message, metadata } = prepared;
    if (prepared.claim) tx.create(prepared.claim, { id });
    const { from: sender, subject, text, html } = message;
    tx.create(mail, {
      ...fields,
      ...metadata,
      provider: 'resend',
      templateVersion: 1,
      project,
      recipient: address,
      sender,
      subject,
      text,
      html,
      actionUrl: html.match(/href="([^"]+)"/)[1],
      createdAt: timestamp,
    });
    return message;
  });
  if (typeof outcome === 'string') return outcome;

  let result;
  try {
    result = await submit(id, address, project, outcome);
  } catch {
    await mail.update({ status: 'awaiting-receipt', updatedAt: FieldValue.serverTimestamp() });
    throw Error('Mail request failed');
  }
  if (result.status === 'limited') {
    // A definite 429 did not submit the message. A lost earlier response may have.
    await db.runTransaction(async (tx) => {
      const state = (await tx.get(log)).data();
      if (state?.status !== 'sending') return;
      tx.update(mail, { status: 'limited', updatedAt: FieldValue.serverTimestamp() });
      tx.update(log, {
        status: 'limited',
        leaseUntil: 0,
        ...(!state.uncertain ? { firstTry: FieldValue.delete() } : {}),
      });
    });
    return 'limited';
  }
  const stamp = FieldValue.serverTimestamp();
  await db.runTransaction(async (tx) => {
    if ((await tx.get(log)).get('status') !== 'sending') return;
    onStatus?.(tx);
    tx.update(log, { ...result, leaseUntil: 0, finishedAt: stamp });
    tx.update(mail, { ...result, updatedAt: stamp, ...(result.providerId ? { submittedAt: stamp } : {}) });
    tally(tx, result.status);
  });
  return result.status;
}
