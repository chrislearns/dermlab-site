import { createHash } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { deliverNotice } from './approval-mail.mjs';
import { approvedMember, day, nudgeMessage } from './mail-template.mjs';

const digest = (parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const key = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const account = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);

// Only a single opaque receipt identifier crosses the event/task boundary.
export function nudgeId(job) {
  if (!key(job?.nudge) || Object.keys(job).length !== 1) throw Error('Invalid nudge');
  return job.nudge;
}
export async function queueNudge(db, path, enqueue) {
  const match = /^messageNudges\/([a-f0-9]{64})$/.exec(path);
  if (!match) return 'ignored';
  const source = db.doc(path);
  const request = await source.get();
  if (request.get('status') !== 'queued' || request.get('enqueuedAt')) return 'ignored';
  const id = match[1];
  await enqueue(id, { nudge: id });
  await source.update({ enqueuedAt: FieldValue.serverTimestamp() });
  return 'queued';
}

export async function deliverNudge(db, job, services) {
  const id = nudgeId(job);
  const log = db.doc('messageNudges/' + id);
  const receipt = (await log.get()).data();
  if (!receipt) return 'ignored';
  const { uid, project, actor, thread, entry } = receipt;
  if (
    !account(uid) ||
    !account(actor) ||
    actor === uid ||
    typeof project !== 'string' ||
    !/^[a-z0-9][a-z0-9-]{0,79}$/.test(project) ||
    !key(thread) ||
    !key(entry)
  )
    return 'ignored';
  const pair = [uid, actor].sort();
  if (thread !== digest([project, ...pair]) || id !== digest(['message-nudge', thread, entry]))
    return 'ignored';
  return deliverNotice(db, { project, uid }, services, {
    id,
    log,
    // Wake the sender's existing listener even when no provider event will
    // arrive (for example, when the message was read before dispatch).
    onStatus: tx => tx.set(db.doc('messageSignals/'+actor),{version:FieldValue.increment(1)},{merge:true}),
    async prepare({ tx, previous, data, config }) {
      if (
        config.messageNudgesEnabled !== true ||
        previous.uid !== uid ||
        previous.actor !== actor ||
        previous.project !== project ||
        previous.thread !== thread ||
        previous.entry !== entry ||
        !previous.queuedAt ||
        (services.now || Date.now)() - previous.queuedAt.toMillis() >= day
      )
        return null;
      const conversation = db.doc('directThreads/' + thread);
      const [sender, admin, block, room, message, profile] = await tx.getAll(
        db.doc('projectAdmins/' + actor),
        db.doc('projectAdmins/' + uid),
        db.doc('directBlocks/' + digest(pair)),
        conversation,
        conversation.collection('entries').doc(entry),
        db.doc('profiles/' + uid),
        { fieldMask: ['by', 'members', 'sender', 'readAt', 'nudgeId'] },
      );
      if (
        !sender.exists ||
        !profile.exists ||
        (!admin.exists && !approvedMember(data)) ||
        block.get('by')?.length ||
        !room.get('members')?.includes(uid) ||
        !room.get('members')?.includes(actor) ||
        message.get('sender') !== actor ||
        message.get('readAt') ||
        message.get('nudgeId') !== id
      )
        return null;
      return {
        message: nudgeMessage(),
        metadata: { kind: 'message-nudge', templateId: 4, requestedBy: actor },
      };
    },
  });
}
