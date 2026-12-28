import { createHash } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';

const day = 86_400_000;
const retryWindow = 23 * 3_600_000;
const validProject = /^[a-z0-9][a-z0-9-]{0,79}$/;
const validAccount = /^[A-Za-z0-9_-]{1,128}$/;
const dashboard = 'https://dermlab.ai/projects/';

export function approvalMessage(project) {
  if (typeof project !== 'string' || !validProject.test(project)) throw Error('Invalid project');
  const derm = project === 'derm1m-review';
  const url = derm ? dashboard + 'derm1m-review/review/?task=relevance' : dashboard + '?project=' + project;
  const title = derm ? 'Welcome to Derm1M Review' : 'Welcome to the project';
  const subject = derm
    ? 'You’re approved for Derm1M Review'
    : 'Your DermLab project application was approved';
  const action = derm ? 'Start reviewing' : 'Open project';
  const intro = derm
    ? 'Your application was approved. Thank you for helping us improve the Derm1M dataset.'
    : 'Your application was approved. Thank you for contributing to research at DermLab.';
  const instructions =
    'Sign in with the account you used to apply.' +
    (derm ? ' If you haven’t finished the short tutorial yet, you’ll see it before your first review.' : '');
  const footer = 'You received this notice because you applied to a DermLab project.';
  return {
    from: 'DermLab <notifications@dermlab.ai>',
    subject,
    text: [title, intro, instructions, action + '\n' + url, 'The DermLab team', footer].join('\n\n'),
    html: `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${subject}</title></head>
<body style="margin:0;background:#f6f4ef;color:#211f1c;font:16px Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:25px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:545px;background:#fff;border:1px solid #e4e0d9;border-radius:14px;border-spacing:0">
<tr><td style="padding:22px 6%;background:#131210;color:#fff;border-radius:13px 13px 0 0;font-size:24px;font-weight:bold;letter-spacing:-1px">DermLab<span style="color:#ff7950">.</span></td></tr>
<tr><td style="padding:32px 6%;line-height:1.55">
<h1 style="margin:0 0 16px;letter-spacing:-.7px;font-size:28px;line-height:1.15">${title.replace('Derm1M Review', 'Derm1M&nbsp;Review')}</h1>
<p style="margin:0 0 14px">${intro}</p>
<p style="margin:0 0 24px">${instructions}</p>
<table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="background:#ff855d;border-radius:30px;mso-padding-alt:14px 24px">
<a href="${url}" style="display:inline-block;padding:14px 24px;color:#1a1411;text-decoration:none;font-size:16px;line-height:20px;font-weight:bold">${action} &nbsp;→</a></td></tr></table>
<p style="margin:25px 0 0">The DermLab team</p></td></tr>
<tr><td style="border-top:1px solid #eeeae4;padding:18px 6%;font-size:13px;line-height:1.55;color:#726d68">${footer}</td></tr>
</table></td></tr></table></body></html>`,
  };
}

export function approvalId({ project, uid, attempt }) {
  if (
    typeof project !== 'string' ||
    !validProject.test(project) ||
    typeof uid !== 'string' ||
    !validAccount.test(uid) ||
    !Number.isSafeInteger(attempt) ||
    attempt < 1
  )
    throw Error('Invalid approval');
  return createHash('sha256')
    .update(JSON.stringify([project, uid, attempt, 'accepted']))
    .digest('hex');
}

function isCurrent(data, config, attempt) {
  return (
    config?.enabled === true &&
    config.since?.toMillis() > 0 &&
    data?.status === 'accepted' &&
    data.attempt === attempt &&
    Number.isSafeInteger(attempt) &&
    attempt > 0 &&
    !!data.decidedBy &&
    data.decidedAt?.toMillis() > config.since.toMillis() &&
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
  if (!isCurrent(application, settings.data(), application?.attempt)) return 'ignored';
  const job = { project, uid, attempt: application.attempt };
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

export async function submitApproval(token, id, address, project, request = fetch) {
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
    body: JSON.stringify({ ...approvalMessage(project), to: [address] }),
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
export async function deliverApproval(db, job, { lookup, submit, now = Date.now }) {
  const id = approvalId(job);
  const { project, uid, attempt } = job;
  const settings = db.doc('approvalMail/settings');
  const log = db.doc('approvalMail/' + id);
  const study = db.doc('projects/' + project);
  const entry = study.collection('applications').doc(uid);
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
    const [receipt, config, current, root, usage] = await tx.getAll(log, settings, entry, study, quota);
    const previous = receipt.data();
    if (!previous || terminal.has(previous.status)) return 'ignored';
    const data = current.data();
    const end = (status) => {
      tx.update(log, { status, finishedAt: FieldValue.serverTimestamp() });
      return status;
    };
    if (
      !verified ||
      !isCurrent(data, config.data(), attempt) ||
      !data.decidedAt.isEqual(previous.decidedAt) ||
      data.email?.toLowerCase() !== address.toLowerCase() ||
      root.data()?.status !== 'active'
    )
      return end('suppressed');

    const time = now();
    // Never risk resending after the provider's 24-hour idempotency window.
    if (previous.firstTry && time - previous.firstTry >= retryWindow) return end('check-receipt');
    if (previous.leaseUntil > time) return 'retry';
    if (!previous.reservedAt || time - previous.reservedAt >= day) {
      // A rolling window is conservative even across calendar and billing boundaries.
      const recent = (usage.data()?.reservations ?? []).filter((t) => t > time - 31 * day);
      if (recent.length >= 3000 || recent.filter((t) => t > time - day).length >= 100) return 'limited';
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
    return 'sending';
  });
  if (outcome !== 'sending') return outcome;

  const result = await submit(id, address, project);
  if (result.status === 'limited') {
    // A definite 429 did not submit the message. A lost earlier response may have.
    await db.runTransaction(async (tx) => {
      const state = (await tx.get(log)).data();
      if (state?.status !== 'sending') return;
      tx.update(log, {
        status: 'limited',
        leaseUntil: 0,
        ...(!state.uncertain ? { firstTry: FieldValue.delete() } : {}),
      });
    });
    return 'limited';
  }
  await log.update({ ...result, leaseUntil: 0, finishedAt: FieldValue.serverTimestamp() });
  return result.status;
}
