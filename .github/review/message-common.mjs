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

// Thread loads only include the count and the viewer's own choice. Keep a
// revision even at zero so an older thread response can't restore a heart.
export function heartSummary({ heartBy = [], heartVersion = 0 }, uid) {
  return heartVersion ? { hearts: { count: heartBy.length, mine: heartBy.includes(uid), version: heartVersion } } : {};
}

export function validateHeart({ entry, active }) {
  invalid(keyOK(entry) && typeof active === 'boolean');
}

// A lookup is scoped to a single authorized conversation and a single
// existing entry. Reader identities are only available to its sender.
export async function messagePeople(tx, entries, uid, {entry, kind}, peer) {
  invalid(keyOK(entry) && (kind === 'read' || kind === 'heart'));
  const [row] = await tx.getAll(entries.doc(entry),
    {fieldMask:['sender','readAt','readBy','heartBy']});
  unavailable(row.exists);
  if (kind === 'heart') return row.get('heartBy') || [];
  requireThat(row.get('sender') === uid);
  if (peer) return row.get('readAt') ? [peer] : [];
  return row.get('readBy') || [];
}

// Both callers supply the authorized thread and current participants. Set
// an explicit state so duplicate taps/retries cannot create duplicate hearts.
export async function setHeart(tx, db, entries, uid, { entry, active }, participants, clock) {
  const limit = db.doc('messageHeartLimits/' + uid);
  const [message, rate] = await tx.getAll(entries.doc(entry), limit,
    { fieldMask: ['heartBy', 'heartVersion', 'times'] });
  unavailable(message.exists);
  const people = new Set(message.get('heartBy') || []);
  if (people.has(uid) === active) return {
    hearts: { count: people.size, mine: active, version: message.get('heartVersion') || 0 }, changed: false,
  };
  const now = clock();
  const recent = (rate.get('times') || []).filter(at => at > now - 60000);
  requireThat(recent.length < 30, 429, 'Please wait a minute before reacting again.');
  if (active) people.add(uid);
  else people.delete(uid);
  const update = { heartBy: [...people], heartVersion: (message.get('heartVersion') || 0) + 1 };
  tx.set(limit, { times: [...recent, now] });
  tx.update(message.ref, update);
  for (const who of participants) notify(tx, db.doc('messageSignals/' + who), 0);
  return { ...heartSummary(update, uid), changed: true };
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
