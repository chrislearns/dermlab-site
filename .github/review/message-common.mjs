import { FieldValue } from 'firebase-admin/firestore';
import { requireThat } from './batches.mjs';

export const idOK = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id);
export const keyOK = (id) => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
export const invalid = (ok) => requireThat(ok, 400, 'Check the message and try again.');
export const unavailable = (ok) => requireThat(ok, 409, 'This conversation is unavailable.');
export const approved = (snap) =>
  snap.get('status') === 'accepted' && !snap.get('revokedAt') && !!snap.get('decidedAt');
// The client watches only its aggregate signal. Content, receipts, and
// per-conversation indexes are served through the authenticated API.
export function notify(tx, ref, delta) {
  tx.set(ref, { version: FieldValue.increment(1), unread: FieldValue.increment(delta) }, { merge: true });
}

export function validateSend({ text, requestId }) {
  invalid(
    typeof requestId === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(requestId) &&
    typeof text === 'string' &&
    text.trim().length > 0 &&
    text.length <= 1600 &&
    !/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(text),
  );
}

export function sendTimes(limit, now) {
  const recent = (limit.get('times') || []).filter((at) => at > now - 60000);
  requireThat(recent.length < 30, 429, 'Please wait a minute before sending more messages.');
  return [...recent, now];
}
