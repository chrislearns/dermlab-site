import { createHash } from 'node:crypto';

const route = 'https://dermlab.ai/account/#home';
const messages = {
  pending: {
    subject: 'DermLab received your application',
    text: 'Your application is with the project team for review. No further action is needed.',
  },
  accepted: {
    subject: 'Your DermLab application was approved',
    text: 'Welcome to the project! You can now open it from My projects. Sign in with the account you used to apply.',
  },
};

// The sender deduplicates requests for 24 hours. Never retry or replay a receipt outside that window.
const maxAgeMs = 23 * 60 * 60 * 1000;
export async function notify(event, { lookup, send, now = Date.now }) {
  const change = event.data;
  const after = change?.after.data();
  const before = change?.before.data();
  if (!after || !Number.isSafeInteger(after.attempt) || after.attempt < 1) return 'ignored';
  const submitted = after.status === 'pending' &&
    (!before ? after.attempt === 1 :
      ['pending', 'rejected'].includes(before.status) && after.attempt === before.attempt + 1);
  const approved = after.status === 'accepted' && before?.status === 'pending' &&
    after.attempt === before.attempt;
  if (!submitted && !approved) return 'ignored';
  const { uid, project } = event.params;
  const { ref, updateTime } = change.after;
  if (ref.path !== 'projects/' + project + '/applications/' + uid) return 'ignored';
  const age = now() - updateTime.toMillis();
  if (age > maxAgeMs || age < -60000) return 'expired';

  // Only Firebase Auth can supply the recipient. Never send to a form field or old account address.
  let user;
  try {
    user = await lookup(uid);
  } catch (error) {
    if (error.code === 'auth/user-not-found') return 'unavailable';
    throw new Error('Account verification failed');
  }
  if (user.uid !== uid || user.disabled || !user.emailVerified || typeof user.email !== 'string' ||
      !/^[^\s<>@,;]+@[^\s<>@,;]+$/.test(user.email)) return 'unavailable';

  // A fast approval, revocation or later attempt can overtake a queued message.
  const [latest, study] = await Promise.all([ref.get(), ref.parent.parent.get()]);
  if (!latest.exists || !latest.updateTime.isEqual(updateTime) || study.data()?.status !== 'active') return 'superseded';

  const key = createHash('sha256').update(JSON.stringify([project, uid, after.attempt, after.status])).digest('hex');
  const template = messages[after.status];
  await send(key, {
    to: [user.email],
    subject: template.subject,
    text: template.text + '\n\nView my projects\n' + route + '\n\nDermLab',
  });
  return 'sent';
}

export async function sendReceipt(token, key, message, request = fetch) {
  if (!token) throw new Error('Missing sender configuration');
  const response = await request('https://api.resend.com/emails', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      'Idempotency-Key': 'application/' + key,
    },
    body: JSON.stringify({ ...message, from: 'DermLab <notifications@updates.dermlab.ai>' }),
  });
  // A provider error can echo an address. Do not log the response body or request.
  if (!response.ok || !(await response.json())?.id) throw new Error('Email delivery request failed');
}
