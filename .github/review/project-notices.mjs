import { FieldValue } from 'firebase-admin/firestore';
import { requireThat } from './batches.mjs';
import { hash } from './policy.mjs';

const groups = new Set([
  'project', 'members', 'staff', 'medical', 'resident', 'attending', 'undergraduate',
  'ai_researcher', 'ai_engineer', 'researcher', 'data_scientist', 'software_engineer', 'other',
]);
const key = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const accepted = (member, group) => member.get('status') === 'accepted' && !!member.get('decidedAt') &&
  !member.get('revokedAt') && (['project', 'members'].includes(group) || member.get('qualification.type') === group);
const includesStaff = group => group === 'staff' || group === 'project';
const changed = ok => requireThat(ok, 409, 'The audience or message changed. Preview it again.');

async function audience(tx, db, root, group, sender) {
  const ids = new Set();
  if (group !== 'staff') {
    const members = await tx.get(root.collection('applications').where('status', '==', 'accepted')
      .select('status', 'decidedAt', 'revokedAt', 'qualification.type'));
    for (const member of members.docs) if (accepted(member, group)) ids.add(member.id);
  }
  if (includesStaff(group)) {
    const [admins, reviewers] = await Promise.all([
      tx.get(db.collection('projectAdmins').select()), tx.get(root.collection('reviewers').select()),
    ]);
    for (const doc of [...admins.docs, ...reviewers.docs]) ids.add(doc.id);
  }
  ids.delete(sender);
  return [...ids].sort();
}

// The immutable body is stored once. Each inbox gets only a private pointer.
// Nothing here creates a direct chat, a reply address, or an email job.
export async function projectNotice(tx, db, root, uid, input, notify) {
  const { action, text, group, requestId, confirm, id } = input;
  const signals = db.collection('messageSignals');
  const pointer = (who, notice) => signals.doc(who).collection('inbox').doc(notice);
  const notices = root.collection('projectAnnouncements');
  if (action === 'announcement' || action === 'readAnnouncement') {
    requireThat(key(id), 400, 'Invalid announcement.');
    const own = await tx.get(pointer(uid, id));
    requireThat(own.get('announcement') === true && own.get('project') === root.id);
    if (action === 'readAnnouncement') {
      const unseen = own.get('unread') === 1;
      if (unseen) {
        tx.update(own.ref, { unread: 0, readAt: FieldValue.serverTimestamp() });
        notify(tx, signals.doc(uid), -1);
      }
      return { read: Number(unseen) };
    }
    const [notice, study, admin, reviewer, member] = await tx.getAll(
      notices.doc(id), root, db.collection('projectAdmins').doc(uid),
      root.collection('reviewers').doc(uid), root.collection('applications').doc(uid),
    );
    const target = notice.get('group');
    const mine = notice.get('sender') === uid;
    const allowed = notice.exists && study.get('status') === 'active' &&
      ((mine && admin.exists) || (includesStaff(target) && (admin.exists || reviewer.exists)) ||
        (target !== 'staff' && accepted(member, target)));
    return {
      id, project: root.id, projectName: own.get('projectName'), firstName: 'Announcement', lastName: '',
      allowed: false, exists: false, before: null,
      entries: [{ id, seq: 1, mine, sentAt: own.get('updatedAt').toMillis(),
        readAt: own.get('readAt')?.toMillis() ?? null,
        text: allowed ? notice.get('text') : 'This announcement is no longer available.' }],
    };
  }
  const send = action === 'sendAnnouncement';
  requireThat(groups.has(group) && typeof requestId === 'string' &&
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(requestId) &&
    typeof text === 'string' && text.trim() && text.length <= 1600 &&
    !/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(text) &&
    (!send || key(confirm)), 400, 'Check the announcement and preview it again.');
  const ref = notices.doc(hash(JSON.stringify(['announcement', root.id, uid, requestId])));
  const [admin, study, prior] = await tx.getAll(db.collection('projectAdmins').doc(uid), root, ref);
  requireThat(admin.exists && study.get('status') === 'active');
  const body = text.trim();
  if (prior.exists) {
    changed(send && prior.get('confirm') === confirm && prior.get('text') === body &&
      prior.get('group') === group && prior.get('sender') === uid);
    return { id: ref.id, total: prior.get('total') };
  }
  const ids = await audience(tx, db, root, group, uid);
  const projectName = study.get('name') || root.id;
  const digest = hash(JSON.stringify([ref.path, uid, projectName, group, body, ids]));
  const total = ids.length;
  if (!send) return { total, confirm: digest };
  changed(confirm === digest && total > 0);
  const rate = db.collection('announcementLimits').doc(uid);
  const last = await tx.get(rate);
  requireThat(!last.exists || last.readTime.toMillis() - last.get('at').toMillis() >= 10000,
    429, 'Wait a moment before sending another announcement.');
  const at = FieldValue.serverTimestamp();
  tx.set(rate, { at });
  tx.create(ref, { sender: uid, text: body, group, confirm, total, sentAt: at });
  // One atomic commit for the exact previewed audience and all badge updates.
  for (const who of [...ids, uid]) {
    const mine = who === uid;
    tx.create(pointer(who, ref.id), {
      announcement: true, project: root.id, projectName, mine, updatedAt: at, unread: mine ? 0 : 1,
      person: { firstName: 'Announcement', lastName: '' },
      preview: mine ? 'Sent to ' + total + (total === 1 ? ' person' : ' people') : 'Project update · Read only',
    });
    notify(tx, signals.doc(who), mine ? 0 : 1);
  }
  return { id: ref.id, total };
}
