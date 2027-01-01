import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { requireThat } from './batches.mjs';
import { conversationRefs } from './activity.mjs';
import { hash } from './policy.mjs';
import { approved, heartSummary, idOK, invalid, keyOK, messagePeople, notify, sendTimes, setHeart, unavailable, validateSend } from './message-common.mjs';

// Two writes per person (inbox and badge), plus the chat, entry and sender limit.
export const groupLimit = 240;
export const groupFields = {
  createGroup: ['project', 'title', 'members', 'text', 'requestId'],
  groupThread: ['project', 'id', 'before'],
  groupMessagePeople: ['project', 'id', 'entry', 'kind'],
  heartGroup: ['project', 'id', 'entry', 'active'],
  sendGroup: ['project', 'id', 'text', 'requestId'],
  readGroup: ['project', 'id', 'ids'],
  leaveGroup: ['project', 'id'],
};
const digest = (...values) => hash(JSON.stringify(values));
const grants = { fieldMask: ['status', 'name', 'decidedAt', 'revokedAt'] };
const inbox = (db, who, key) => db.doc('messageSignals/' + who + '/inbox/' + key);
const membership = (root, who) => root.collection('applications').doc(who);

// A project readmission or new admin appointment never restores an old invitation.
function grant(admin, member) {
  if (admin.exists) return 'admin-' + admin.createTime.valueOf();
  if (approved(member)) return 'member-' + member.get('decidedAt').valueOf();
  return null;
}

export async function visibleGroups(tx, db, uid, page) {
  const groups = page.filter(doc => doc.get('group') === true);
  const visible = new Set();
  if (!groups.length) return visible;
  const roots = [...new Set(groups.map(doc => doc.get('project')))].map(id => db.doc('projects/' + id));
  const [admin, ...docs] = await tx.getAll(db.doc('projectAdmins/' + uid),
    ...roots.flatMap(root => [root, membership(root, uid)]), grants);
  const access = new Map(roots.map((root, i) => [root.id,
    docs[2*i].get('status') === 'active' ? grant(admin, docs[2*i+1]) : null]));
  for (const row of groups) {
    const active = access.get(row.get('project'));
    if (active && active === row.get('grant')) visible.add(row.id);
  }
  return visible;
}

async function checkBlocks(tx, db, root, ids, uid, creating) {
  if (!creating) {
    const refs = ids.filter(id => id !== uid).map(id => conversationRefs(db, root.id, uid, id).block);
    const blocks = await tx.getAll(...refs);
    unavailable(blocks.every(doc => !doc.get('by')?.length));
    return;
  }
  // Prevent even a third party from introducing two people who blocked each other.
  // Query existing blocks in small chunks rather than reading every possible pair.
  for (let i = 0; i < ids.length; i += 30) {
    const blocked = await tx.get(db.collection('directBlocks')
      .where('by', 'array-contains-any', ids.slice(i, i + 30)).select('by'));
    for (const doc of blocked.docs) {
      for (const actor of doc.get('by')) {
        if (!ids.includes(actor)) continue;
        unavailable(!ids.some(peer => peer !== actor && digest(...[actor, peer].sort()) === doc.id));
      }
    }
  }
}

function displayEntry(data, id, uid, admin) {
  const mine = data.sender === uid;
  return {
    id, mine, seq: data.seq, text: data.text, sentAt: data.sentAt.toMillis(),
    ...heartSummary(data, uid),
    ...(!mine ? { author: data.author, seen: data.readBy.includes(uid) } :
      admin ? { readCount: data.readBy.length } : {}),
  };
}

async function acknowledge(tx, db, entries, self, uid, ids, participants) {
  invalid(Array.isArray(ids) && ids.length > 0 && ids.length <= 40 &&
    new Set(ids).size === ids.length && ids.every(keyOK));
  const rows = await tx.getAll(...ids.map(id => entries.doc(id)));
  unavailable(rows.every(row => row.exists && row.get('sender') !== uid));
  const unseen = rows.filter(row => !row.get('readBy').includes(uid));
  if (unseen.length) {
    unavailable(self.get('unread') >= unseen.length);
    const senders = new Set(unseen.map(row => row.get('sender')));
    const eligible = participants.filter(p => senders.has(p.uid) && p.grant.startsWith('admin-'));
    const admins = eligible.length ? await tx.getAll(...eligible.map(p=>db.doc('projectAdmins/'+p.uid))) : [];
    for (const row of unseen) tx.update(row.ref, { readBy: FieldValue.arrayUnion(uid) });
    tx.update(self.ref, { unread: FieldValue.increment(-unseen.length) });
    notify(tx, db.doc('messageSignals/' + uid), -unseen.length);
    for (const [i, admin] of admins.entries()) if (admin.exists && eligible[i].grant==='admin-'+admin.createTime.valueOf())
      notify(tx, db.doc('messageSignals/' + admin.id), 0);
  }
  return { read: unseen.length };
}

function removeInbox(tx, db, pointer) {
  const signal = pointer.ref.parent.parent;
  tx.delete(pointer.ref);
  notify(tx, signal, -(pointer.get('unread') || 0));
}

export async function groupChat(tx, db, root, uid, input, clock) {
  const { action, text, requestId, before } = input;
  const creating = action === 'createGroup';
  const sending = creating || action === 'sendGroup';
  if (sending) validateSend(input);
  if (creating) {
    invalid(typeof input.title === 'string' && input.title.trim().length > 0 && input.title.length <= 80 &&
      !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(input.title));
    invalid(Array.isArray(input.members) && input.members.length >= 2 && input.members.length < groupLimit &&
      input.members.every(id => idOK(id) && id !== uid) && new Set(input.members).size === input.members.length);
  } else invalid(keyOK(input.id));
  const key = creating ? digest('group', root.id, uid, requestId) : input.id;
  const ref = root.collection('groupThreads').doc(key);
  const entries = ref.collection('entries');
  const [thread, self, study, admin, member] = await tx.getAll(ref, inbox(db, uid, key), root,
    db.doc('projectAdmins/' + uid), membership(root, uid));
  if (creating) requireThat(admin.exists);
  const participants = thread.get('participants') || [];
  const me = participants.find(person => person.uid === uid);
  if (action === 'leaveGroup' && !self.exists) return { left: true };
  if (!creating || thread.exists) {
    requireThat(me && self.get('group') === true && self.get('project') === root.id);
    if (action === 'leaveGroup') {
      const remaining = participants.filter(p => p.uid !== uid);
      tx.update(ref, { participants: remaining });
      removeInbox(tx, db, self);
      for (const p of remaining) {
        tx.update(inbox(db, p.uid, key), { size: remaining.length });
        notify(tx, db.doc('messageSignals/' + p.uid), 0);
      }
      return { left: true };
    }
    requireThat(me.grant === grant(admin, member) && self.get('grant') === me.grant);
  }
  unavailable(study.get('status') === 'active');
  const operator = admin.get('canBrowseSiteMembers') === true;
  if (action === 'groupMessagePeople') {
    requireThat(operator);
    const ids = new Set(await messagePeople(tx, entries, uid, input));
    const actors = participants.filter(p => ids.has(p.uid) && p.uid !== uid);
    // A departure, a new appointment, revoked approval or a block must not
    // reveal an old association between a participant and a message.
    const checks = actors.length ? await tx.getAll(...actors.flatMap(p => [
      db.doc('projectAdmins/' + p.uid), membership(root, p.uid), conversationRefs(db, root.id, uid, p.uid).block,
    ]), {fieldMask:['status','decidedAt','revokedAt','by']}) : [];
    const people = actors.filter((p,i) => grant(checks[3*i], checks[3*i+1]) === p.grant &&
      !checks[3*i+2].get('by')?.length).map(p => p.name);
    people.sort((a,b) => a.localeCompare(b,'en',{sensitivity:'base'}));
    if (ids.has(uid)) people.unshift('You');
    return { people, unavailableCount: ids.size - people.length };
  }
  if (action === 'readGroup') return acknowledge(tx, db, entries, self, uid, input.ids, participants);
  if (action === 'groupThread') {
    invalid(before === undefined || (Number.isSafeInteger(before) && before > 0));
    const query = entries.orderBy('seq', 'desc');
    const result = await tx.get((before ? query.startAfter(before) : query).limit(41));
    const rows = result.docs.slice(0, 40);
    return {
      id: key, group: true, projectName: study.get('name'), firstName: thread.get('title'), lastName: '',
      participants: participants.map(p => ({ name: p.name, me: p.uid === uid })),
      allowed: participants.length > 1, exists: true, before: result.size > 40 ? rows.at(-1).get('seq') : null,
      canHeart: participants.length > 1,
      ...(operator ? {canSeeMessagePeople:true} : {}),
      ...(admin.exists ? {canSeeReceipts:true} : {}),
      entries: rows.reverse().map(row => displayEntry(row.data(), row.id, uid, admin.exists)),
    };
  }

  const reacting = action === 'heartGroup';
  invalid(sending || reacting);
  const requested = creating ? [uid, ...input.members].sort() : participants.map(p => p.uid);
  const title = creating ? input.title.trim() : thread.get('title');
  const audience = creating ? digest(title, requested) : null;
  let entry, rate, times;
  const now = clock();
  if (sending) {
    entry = entries.doc(digest(uid, requestId));
    rate = db.doc('messageLimits/' + uid);
    const [prior, limit] = await tx.getAll(entry, rate);
    if (prior.exists) {
      unavailable(prior.get('sender') === uid && prior.get('text') === text.trim() &&
        prior.get('audience') === audience);
      return { id: key, entry: displayEntry(prior.data(), prior.id, uid, admin.exists) };
    }
    unavailable(!creating || !thread.exists);
    times = sendTimes(limit, now);
  }
  const permissions = await tx.getAll(...requested.flatMap(id => [
    db.doc('projectAdmins/' + id), membership(root, id),
  ]), grants);
  const profiles = creating && await tx.getAll(...requested.map(id => db.doc('profiles/' + id)),
    { fieldMask: ['firstName', 'lastName'] });
  const roster = [], removed = [];
  for (const [i, id] of requested.entries()) {
    const stamp = grant(permissions[2*i], permissions[2*i+1]);
    if (creating) {
      unavailable(stamp && profiles[i].exists);
      const name = ['firstName','lastName'].map(field => profiles[i].get(field)?.trim()).filter(Boolean).join(' ');
      roster.push({ uid: id, name: name || 'Member', grant: stamp });
    } else if (stamp && participants[i].grant === stamp) roster.push(participants[i]);
    else removed.push(inbox(db, id, key));
  }
  const author = roster.find(p => p.uid === uid);
  unavailable(author && roster.length > 1);
  await checkBlocks(tx, db, root, roster.map(p => p.uid), uid, creating);
  if (reacting) return setHeart(tx, db, entries, uid, input, roster.map(p => p.uid), clock);
  if (removed.length) {
    const stale = await tx.getAll(...removed);
    for (const pointer of stale) if (pointer.exists) removeInbox(tx, db, pointer);
  }
  const seq = (thread.get('seq') || 0) + 1;
  const body = { seq, text: text.trim(), sender: uid, author: author.name, readBy: [],
    sentAt: Timestamp.fromMillis(now), audience };
  tx.set(rate, { times });
  tx.set(ref, { title, participants: roster, seq });
  tx.create(entry, body);
  const summary = {
    group: true, project: root.id, projectName: study.get('name'), size: roster.length,
    person: { firstName: title, lastName: '' }, updatedAt: FieldValue.serverTimestamp(),
    preview: Array.from(body.text.replace(/\s+/g, ' ')).slice(0, 110).join(''),
  };
  for (const p of roster) {
    const mine = p.uid === uid;
    const delta = mine ? 0 : 1;
    tx.set(inbox(db, p.uid, key), { ...summary, mine, grant: p.grant, unread: FieldValue.increment(delta) },
      { merge: true });
    notify(tx, db.doc('messageSignals/' + p.uid), delta);
  }
  return { id: key, entry: displayEntry(body, entry.id, uid, admin.exists) };
}
