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

// Only the sending admin can request names. The opaque cursor belongs
// to one notice and timestamps keep their order even for simultaneous reads.
async function readerPage(tx, db, readers, after) {
  requireThat(after === undefined || key(after), 400, 'Invalid page.');
  const cursor = after && await tx.get(readers.doc(after));
  requireThat(!after || cursor.exists, 400, 'Invalid page.');
  const query = readers.orderBy('readAt', 'desc');
  const page = await tx.get((cursor ? query.startAfter(cursor) : query).limit(41));
  const rows = page.docs.slice(0, 40);
  const profiles = rows.length ? await tx.getAll(
    ...rows.map(row => db.collection('profiles').doc(row.get('uid'))),
    { fieldMask: ['firstName', 'lastName'] },
  ) : [];
  return {
    readers: rows.map((row, i) => ({
      name: ['firstName', 'lastName'].map(k => profiles[i].get(k)?.trim()).filter(Boolean).join(' ') || 'Project member',
      readAt: row.get('readAt').toMillis(),
    })),
    next: page.size > rows.length ? rows.at(-1).id : null,
  };
}

// The immutable body is stored once. Each inbox gets only a private pointer.
// Nothing here creates a direct chat, a reply address, or an email job.
export async function projectNotice(tx, db, root, uid, input, notify) {
  const { action, text, group, requestId, confirm, id } = input;
  const signals = db.collection('messageSignals');
  const pointer = (who, notice) => signals.doc(who).collection('inbox').doc(notice);
  const notices = root.collection('projectAnnouncements');
  if (['announcement', 'readAnnouncement', 'announcementReaders'].includes(action)) {
    requireThat(key(id), 400, 'Invalid announcement.');
    const own = await tx.get(pointer(uid, id));
    requireThat(own.get('announcement') === true && own.get('project') === root.id);
    const [notice, study, admin, reviewer, member] = await tx.getAll(
      notices.doc(id), root, db.collection('projectAdmins').doc(uid),
      root.collection('reviewers').doc(uid), root.collection('applications').doc(uid),
    );
    const target = notice.get('group');
    const mine = notice.get('sender') === uid;
    const allowed = notice.exists && study.get('status') === 'active' &&
      ((mine && admin.exists) || (includesStaff(target) && (admin.exists || reviewer.exists)) ||
        (target !== 'staff' && accepted(member, target)));
    const readers = notice.ref.collection('readers');
    if (action === 'readAnnouncement') {
      // Clearing an unavailable notice or opening the sender's copy
      // must never record that somebody saw the announcement.
      const unread = own.get('unread') === 1;
      const first = allowed && !mine && !own.get('readAt');
      const sender = first && await tx.get(db.collection('projectAdmins').doc(notice.get('sender')));
      const at = FieldValue.serverTimestamp();
      if (unread || first) tx.update(own.ref, { unread: 0, ...(first ? { readAt: at } : {}) });
      if (unread) notify(tx, signals.doc(uid), -1);
      if (first) tx.create(readers.doc(hash(id + '/' + uid)), { uid, readAt: at });
      if (sender?.exists) notify(tx, signals.doc(sender.id), 0);
      return { read: Number(first) };
    }
    const canSeeReaders = allowed && admin.exists && mine && own.get('mine') === true;
    if (action === 'announcementReaders') requireThat(canSeeReaders);
    const receipts = canSeeReaders ? {
      total: notice.get('total'), read: (await tx.get(readers.count())).data().count,
    } : null;
    if (action === 'announcementReaders')
      return { ...receipts, ...await readerPage(tx, db, readers, input.after) };
    return {
      ...(receipts ? { receipts } : {}),
      id, project: root.id, projectName: own.get('projectName'), firstName: 'Announcement', lastName: '',
      allowed: false, exists: false, before: null,
      entries: [{ id, seq: 1, mine, sentAt: own.get('updatedAt').toMillis(),
        ...(!mine ? {seen:!!own.get('readAt')} : {}),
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
      preview: mine ? 'Sent to ' + total + (total === 1 ? ' person' : ' people') : 'Project update',
    });
    notify(tx, signals.doc(who), mine ? 0 : 1);
  }
  return { id: ref.id, total };
}
