import { FieldPath, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { completeAccount, requireThat, catalog, archive } from './batches.mjs';
import { prepareAttachment } from './feedback.mjs';
import { conversationRefs, visibleOnline } from './activity.mjs';
import { calendar } from './competitions.mjs';
import { isDeepStrictEqual } from 'node:util';
import { hash } from './policy.mjs';
import { approved, heartSummary, idOK, invalid, keyOK, messagePeople, notify, sendTimes, setHeart, unavailable, validateHeart, validateSend } from './message-common.mjs';
import { groupChat, groupFields, groupLimit, visibleGroups } from './group-messages.mjs';
import { projectNotice } from './project-notices.mjs';

const projectOK = (id) => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(id);
const pageSize = 40;
const order = FieldPath.documentId();
const alphabet = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const byName = (a, b) =>
  alphabet.compare(a.firstName, b.firstName) ||
  alphabet.compare(a.lastName, b.lastName) ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const searchKey = (value) =>
  value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().trim().replace(/\s+/gu, ' ');
const name = (doc) => ({
  firstName: doc.get('firstName')?.trim() || 'Member',
  lastName: Array.from(doc.get('lastName')?.trim() || '')[0] || '',
});
const publicMessage = (doc, uid, receipts) => ({
  id: doc.id,
  ...heartSummary(doc.data(), uid),
  seq: doc.get('seq'),
  mine: doc.get('sender') === uid,
  text: doc.get('text'),
  ...(doc.get('feedback') ? { feedback: {
    task:doc.get('feedback.task'), count:doc.get('feedback.items').length,
    stopped:!!doc.get('feedbackStoppedAt'),
  } } : {}),
  sentAt: doc.get('sentAt').toMillis(),
  ...(doc.get('sender')!==uid ? {seen:!!doc.get('readAt')} :
    receipts ? {readAt:doc.get('readAt')?.toMillis() ?? null} : {}),
  ...(receipts && doc.get('sender') === uid && doc.get('nudgeId') ? { nudged: true } : {}),
});
// Delivery is separate from the in-app read receipt. Only a signed delivery
// event confirms arrival. A submitted message may still bounce.
function nudgeStatus(receipt, mail) {
  const delivery = mail.get('deliveryStatus');
  if (delivery === 'delivered') return 'delivered';
  if (['bounced','failed','suppressed','complained'].includes(delivery)) return 'failed';
  if (delivery === 'delivery_delayed') return 'delayed';
  if (delivery === 'sent') return 'sent';
  switch (receipt.get('status')) {
    case 'submitted': return 'sent';
    case 'failed': return 'failed';
    case 'suppressed': return 'skipped';
    case 'limited': case 'sending': case 'queued': return 'queued';
    default: return 'unknown';
  }
}

async function threadEntries(db, tx, page, uid, receipts, key) {
  const entries = page.map(row => publicMessage(row, uid, receipts));
  const nudges = [];
  for (const [index,entry] of entries.entries()) {
    if (!entry.nudged) continue;
    const id = hash(JSON.stringify(['message-nudge',key,entry.id]));
    if (id === page[index].get('nudgeId')) nudges.push({entry,id});
  }
  if (nudges.length) {
    const refs = nudges.flatMap(({id})=>[db.doc('messageNudges/'+id),db.doc('emailLog/'+id)]);
    const docs = await tx.getAll(...refs,{fieldMask:['status','deliveryStatus']});
    nudges.forEach(({entry},i)=>{entry.nudgeStatus=nudgeStatus(docs[i*2],docs[i*2+1]);});
  }
  return entries;
}
const fields = {
  ...groupFields,
  groupContacts: ['project'],
  projects: ['after', 'peer'],
  contacts: ['project', 'after', 'query'],
  inbox: ['after'],
  online: ['targets'],
  previewAnnouncement: ['project', 'group', 'text', 'requestId'],
  sendAnnouncement: ['project', 'group', 'text', 'requestId', 'confirm'],
  announcement: ['project', 'id'],
  readAnnouncement: ['project', 'id'],
  announcementReaders: ['project', 'id', 'after'],
  thread: ['project', 'peer', 'before'],
  messagePeople: ['project', 'peer', 'entry', 'kind'],
  heart: ['project', 'peer', 'entry', 'active'],
  send: ['project', 'peer', 'text', 'requestId'],
  sendFeedback: ['project', 'peer', 'text', 'requestId', 'feedback'],
  stopFeedback: ['project', 'peer', 'entry'],
  read: ['project', 'peer', 'ids'],
  block: ['project', 'peer', 'blocked'],
  nudge: ['project', 'peer', 'entry'],
};

export function messaging(db, clock = Date.now, {projects:reviewProjects=catalog,store=archive}={}) {
  const profiles = db.collection('profiles');
  const admins = db.collection('projectAdmins');
  const projects = db.collection('projects');
  const signals = db.collection('messageSignals');
  const inbox = (uid) => signals.doc(uid).collection('inbox');
  const getProfiles = (tx, ids) =>
    ids.length
      ? tx.getAll(...ids.map((id) => profiles.doc(id)), { fieldMask: ['firstName', 'lastName'] })
      : [];

  // Resolve membership from current grants on the server. No contact email,
  // phone number, application data or site directory is shared with peers.
  async function access(tx, root, uid, peer) {
    const membership = (id) => root.collection('applications').doc(id);
    const [study, admin, member, otherAdmin, otherMember] = await tx.getAll(
      root,
      admins.doc(uid),
      membership(uid),
      ...(peer ? [admins.doc(peer), membership(peer)] : []),
      { fieldMask: ['status', 'name', 'decidedAt', 'revokedAt', 'canBrowseSiteMembers'] },
    );
    return {
      allowed:
        study.get('status') === 'active' &&
        (admin.exists || approved(member)) &&
        (!peer || otherAdmin.exists || approved(otherMember)),
      name: study.get('name'),
      admin: admin.exists,
      operator: admin.get('canBrowseSiteMembers') === true,
    };
  }

  async function projectList(tx, uid, after) {
    invalid(after === undefined || projectOK(after));
    const admin = (await tx.get(admins.doc(uid))).exists;
    const root = admin ? projects : profiles.doc(uid).collection('projectApplications');
    const query = root.orderBy(order).select('name', 'status');
    const result = await tx.get((after ? query.startAfter(after) : query).limit(pageSize + 1));
    const page = result.docs.slice(0, pageSize);
    const rows = await Promise.all(
      page.map(async (doc) => {
        const grant = admin
          ? { allowed: doc.get('status') === 'active', name: doc.get('name') }
          : await access(tx, projects.doc(doc.id), uid);
        return grant.allowed ? { id: doc.id, name: grant.name } : null;
      }),
    );
    return { projects: rows.filter(Boolean), next: result.size > pageSize ? page.at(-1).id : null };
  }

  async function contacts(tx, root, uid, after, query = '', group = false) {
    invalid((after === undefined || idOK(after)) && typeof query === 'string' && query.length <= 80);
    const grant = await access(tx, root, uid);
    unavailable(grant.allowed);
    if (group) requireThat(grant.admin);
    const [accepted, staff] = await Promise.all([
      tx.get(
        root
          .collection('applications')
          .where('status', '==', 'accepted')
          .select('status', 'revokedAt', 'decidedAt', ...(group ? ['qualification.type'] : [])),
      ),
      tx.get(admins.select()),
    ]);
    const staffIds = new Set(staff.docs.map((doc) => doc.id));
    const ids = new Set([...staffIds, ...accepted.docs.filter(approved).map((doc) => doc.id)]);
    ids.delete(uid);
    const roles = group && new Map(accepted.docs.filter(approved).map(doc => [doc.id,doc.get('qualification.type')]));
    // Resolve current display names within this authorized project snapshot.
    // Filtering and paging both follow the same global sort, including staff.
    const needle = searchKey(query);
    const people = [];
    const roster = [...ids];
    for (let i = 0; i < roster.length; i += 250) {
      const profiles = await getProfiles(tx, roster.slice(i, i + 250));
      for (const doc of profiles) {
        if (!doc.exists) continue;
        const firstName = doc.get('firstName')?.trim() || 'Member';
        const lastName = doc.get('lastName')?.trim() || '';
        if (needle && !searchKey(firstName + ' ' + lastName).includes(needle)) continue;
        people.push({ id: doc.id, firstName, lastName, admin: staffIds.has(doc.id),
          ...(group && { role: roles.get(doc.id) || null }) });
      }
    }
    people.sort(byName);
    if (group) return { people, limit: groupLimit };
    const start = after === undefined ? 0 : people.findIndex((person) => person.id === after) + 1;
    invalid(after === undefined || start > 0);
    const page = people.slice(start, start + pageSize);
    return { people: page, next: people.length > start + page.length ? page.at(-1).id : null };
  }

  // Only the open conversation and currently displayed contacts are queried.
  // Old messages never confer access. Return booleans in request order only.
  async function online(tx,uid,targets) {
    invalid(Array.isArray(targets) && targets.length>0 && targets.length<=20 &&
      targets.every(t=>t && Object.keys(t).length===2 && projectOK(t.project) && idOK(t.peer) && t.peer!==uid));
    const now=clock();
    const admin=(await tx.get(admins.doc(uid))).exists;
    const grants=new Map();
    for (const id of new Set(targets.map(t=>t.project))) {
      const root=projects.doc(id);
      const allowed=(async()=>{
        const [study,member]=await tx.getAll(root,root.collection('applications').doc(uid),
          {fieldMask:['status','decidedAt','revokedAt']});
        if (study.get('status')!=='active') return false;
        if (admin) return true;
        if (!approved(member) || !Object.hasOwn(reviewProjects,id)) return false;
        const schedules=await Promise.all(reviewProjects[id].map(task=>calendar(tx,root.collection('tasks').doc(task.id),[])));
        return schedules.some(s=>s.periods.some(p=>p.project===id && p.from<=now && now<p.until && p.showOnline===true));
      })();
      grants.set(id,allowed);
    }
    const visible=await Promise.all(targets.map(t=>grants.get(t.project)));
    const peers=targets.filter((_,i)=>visible[i]);
    if (!peers.length) return {online:visible};
    const access=new Map();
    for (const t of peers) {
      const root=projects.doc(t.project);
      for (const doc of [admins.doc(t.peer),root.collection('applications').doc(t.peer)]) access.set(doc.path,doc);
    }
    const docs=await tx.getAll(...access.values(),{fieldMask:['status','revokedAt','decidedAt']});
    const byPath=new Map(docs.map(doc=>[doc.ref.path,doc]));
    const allowed=targets.map((t,i)=>visible[i] && (byPath.get(admins.doc(t.peer).path).exists ||
      approved(byPath.get(projects.doc(t.project).collection('applications').doc(t.peer).path))));
    const active=await visibleOnline(tx,db,uid,targets.filter((_,i)=>allowed[i]).map(t=>t.peer),now);
    return {online:targets.map((t,i)=>allowed[i] && active.has(t.peer))};
  }

  // Only resolve the latest outgoing item on the operator's current page.
  // Recheck the sender and current grants, including for pre-existing chats.
  // Never use the inbox preview as authorization to read a conversation.
  async function receiptPreviews(tx, admin, threads) {
    const uid = admin.id;
    const outgoing = threads.filter(row => row.mine && !row.unavailable);
    if (!outgoing.length) return;
    const refs = new Map();
    const need = ref => refs.set(ref.path, ref);
    for (const row of outgoing) {
      const root = projects.doc(row.project);
      need(root);
      if (row.announcement) need(root.collection('projectAnnouncements').doc(row.id));
      else if (row.group) need(root.collection('groupThreads').doc(row.id));
      else {
        const {ref,block} = conversationRefs(db, row.project, uid, row.peer);
        need(ref);
        need(block);
        need(admins.doc(row.peer));
        need(profiles.doc(row.peer));
        need(root.collection('applications').doc(row.peer));
      }
    }
    const checked = await tx.getAll(...refs.values(), { fieldMask: [
      'status','decidedAt','revokedAt','members','by','participants','sender','total',
    ] });
    const docs = new Map(checked.map(doc => [doc.ref.path, doc]));
    const get = ref => docs.get(ref.path);
    await Promise.all(outgoing.map(async row => {
      const root = projects.doc(row.project);
      if (get(root).get('status') !== 'active') return;
      if (row.announcement) {
        const notice = get(root.collection('projectAnnouncements').doc(row.id));
        if (notice.get('sender') !== uid) return;
        const count = await tx.get(notice.ref.collection('readers').count());
        row.receipt = { readCount:count.data().count, total:notice.get('total') };
        return;
      }
      let thread;
      if (row.group) {
        thread = root.collection('groupThreads').doc(row.id);
        const stamp = 'admin-' + admin.createTime.valueOf();
        if (!get(thread).get('participants')?.some(p => p.uid === uid && p.grant === stamp)) return;
      } else {
        const {key,ref,block} = conversationRefs(db, row.project, uid, row.peer);
        if (key !== row.id || !get(ref).get('members')?.includes(uid) || get(block).get('by')?.length ||
            !get(profiles.doc(row.peer)).exists || !(get(admins.doc(row.peer)).exists ||
              approved(get(root.collection('applications').doc(row.peer))))) return;
        thread = ref;
      }
      const last = await tx.get(thread.collection('entries').orderBy('seq','desc')
        .select('sender','readAt','readBy').limit(1));
      const entry = last.docs[0];
      if (entry?.get('sender') !== uid) return;
      row.receiptEntry = entry.id;
      row.receipt = row.group ? { readCount:entry.get('readBy').length }
        : { readAt:entry.get('readAt')?.toMillis() ?? null };
    }));
  }

  async function conversations(tx, uid, after) {
    invalid(after === undefined || keyOK(after));
    const list = inbox(uid);
    const cursor = after && (await tx.get(list.doc(after)));
    if (after) unavailable(cursor.exists);
    const query = list.orderBy('updatedAt', 'desc');
    const snapshot = await tx.get((after ? query.startAfter(cursor) : query).limit(pageSize + 1));
    const page = snapshot.docs.slice(0, pageSize);
    const visible = await visibleGroups(tx, db, uid, page);
    return {
      threads: page.map((doc) => {
        const { project, projectName, peer, person, preview, mine, unread, updatedAt } = doc.data();
        if (doc.get('group') && !visible.has(doc.id)) return {
          id: doc.id, project, projectName: '', group: true, unavailable: true, firstName: 'Group unavailable',
          lastName: '', preview: '', mine: false, unread, at: updatedAt.toMillis(),
        };
        return {
          id: doc.id,
          project,
          projectName,
          ...(doc.get('announcement') === true ? { announcement: true } :
            doc.get('group') === true ? { group: true, size: doc.get('size') } : { peer }),
          ...person,
          preview: doc.get('announcement') && !mine ? 'Project update' : preview,
          mine,
          unread,
          at: updatedAt.toMillis(),
        };
      }),
      next: snapshot.size > pageSize ? page.at(-1).id : null,
    };
  }

  return async (user, input) => {
    const uid = user?.uid;
    requireThat(idOK(uid) && !!user.email && user.email_verified === true);
    const { action, project, peer, after } = input;
    invalid(
      typeof action === 'string' &&
        Object.hasOwn(fields, action) &&
        Object.keys(input).every((key) => key === 'action' || fields[action].includes(key)),
    );
    const reacting = action === 'heart' || action === 'heartGroup';
    if (reacting) validateHeart(input);
    const writes = reacting || ['createGroup', 'sendGroup', 'readGroup', 'leaveGroup', 'send', 'sendFeedback', 'stopFeedback', 'read', 'block', 'nudge', 'sendAnnouncement', 'readAnnouncement'].includes(action);
    const run = () => db.runTransaction(
      async (tx) => {
        const profile = await tx.get(profiles.doc(uid));
        requireThat(completeAccount(profile.data()));
        if (action === 'online') return online(tx,uid,input.targets);
        if (action === 'inbox') {
          const [admin, list] = await Promise.all([tx.get(admins.doc(uid)), conversations(tx, uid, after)]);
          if (admin.exists) list.canAnnounce = list.canCreateGroup = true;
          if (admin.get('canBrowseSiteMembers') === true) {
            list.canPreviewReceipts = true;
            await receiptPreviews(tx, admin, list.threads);
          }
          return list;
        }
        if (action === 'projects') {
          if (peer === undefined) return projectList(tx, uid, after);
          // Only the site directory operator may look up another profile's
          // active projects. Thread and send still check both current grants.
          invalid(idOK(peer) && peer !== uid);
          requireThat((await tx.get(admins.doc(uid))).get('canBrowseSiteMembers') === true);
          return projectList(tx, peer, after);
        }
        invalid(projectOK(project));
        const root = projects.doc(project);
        if (action === 'groupContacts') return contacts(tx, root, uid, undefined, '', true);
        if (Object.hasOwn(groupFields, action)) return groupChat(tx, db, root, uid, input, clock);
        if (action === 'contacts') return contacts(tx, root, uid, after, input.query);
        if (['previewAnnouncement', 'sendAnnouncement', 'announcement', 'readAnnouncement', 'announcementReaders'].includes(action))
          return projectNotice(tx, db, root, uid, input, notify);
        invalid(idOK(peer) && peer !== uid);
        const {pair,key,ref,block}=conversationRefs(db,project,uid,peer);
        const messages = ref.collection('entries');
        const mine = inbox(uid).doc(key);
        const theirs = inbox(peer).doc(key);
        const [current, blocked, self] = await tx.getAll(ref, block, mine);
        const deny = blocked.get('by') || [];
        const ownBlock = deny.includes(uid);
        if (current.exists) requireThat(self.exists && current.get('members')?.includes(uid));
        if (action === 'read') {
          const { ids } = input;
          invalid(
            Array.isArray(ids) &&
              ids.length > 0 &&
              ids.length <= pageSize &&
              new Set(ids).size === ids.length &&
              ids.every(keyOK),
          );
          unavailable(current.exists);
          const rows = await tx.getAll(...ids.map((id) => messages.doc(id)));
          unavailable(rows.every((row) => row.exists && row.get('sender') === peer));
          const unseen = rows.filter((row) => !row.get('readAt'));
          if (unseen.length) {
            unavailable(self.get('unread') >= unseen.length);
            const senderAdmin = await tx.get(admins.doc(peer));
            for (const row of unseen) tx.update(row.ref, { readAt: FieldValue.serverTimestamp() });
            tx.update(mine, { unread: FieldValue.increment(-unseen.length) });
            notify(tx, signals.doc(uid), -unseen.length);
            if (senderAdmin.exists && !deny.length) notify(tx, signals.doc(peer), 0);
          }
          return { read: unseen.length };
        }
        if (action==='stopFeedback') {
          invalid(keyOK(input.entry));
          const entry=await tx.get(messages.doc(input.entry));
          requireThat(current.exists && entry.get('sender')===uid && entry.get('feedback'));
          if (!entry.get('feedbackStoppedAt')) {
            tx.update(entry.ref,{feedbackStoppedAt:FieldValue.serverTimestamp()});
            notify(tx,signals.doc(uid),0);
            notify(tx,signals.doc(peer),0);
          }
          return {stopped:true};
        }
        if (action === 'block') {
          unavailable(current.exists);
          invalid(typeof input.blocked === 'boolean');
          if (input.blocked !== ownBlock) {
            tx.set(
              block,
              { by: input.blocked ? FieldValue.arrayUnion(uid) : FieldValue.arrayRemove(uid) },
              { merge: true },
            );
            notify(tx, signals.doc(uid), 0);
            notify(tx, signals.doc(peer), 0);
          }
          return { blocked: input.blocked };
        }
        const grant = await access(tx, root, uid, peer);
        // Former members retain their own history. They cannot open a new
        // conversation or send again without the corresponding active grants.
        unavailable(current.exists || grant.allowed);
        const [other] = await getProfiles(tx, [peer]);
        unavailable(current.exists || other.exists);
        const allowed = grant.allowed && other.exists && !deny.length;
        const receipts = grant.admin && allowed;
        if (action === 'messagePeople') {
          requireThat(grant.operator && allowed && current.exists);
          const ids = await messagePeople(tx, messages, uid, input, peer);
          const people = [];
          if (ids.includes(uid)) people.push('You');
          if (ids.includes(peer))
            people.push([other.get('firstName'), other.get('lastName')].filter(Boolean).join(' ').trim() || 'Member');
          return {people};
        }
        if (action === 'heart') {
          unavailable(allowed && current.exists);
          return setHeart(tx, db, messages, uid, input, pair, clock);
        }
        if (action === 'nudge') {
          requireThat(grant.admin);
          invalid(keyOK(input.entry));
          unavailable(allowed && current.exists);
          const entry = messages.doc(input.entry);
          const id = hash(JSON.stringify(['message-nudge', key, input.entry]));
          const limit = db.collection('messageNudgeLimits').doc(peer);
          const [message, settings, recent] = await tx.getAll(entry, db.doc('approvalMail/settings'), limit);
          unavailable(message.exists && message.get('sender') === uid);
          if (message.get('nudgeId') === id) return { queued: true };
          requireThat(!message.get('readAt'), 409, 'This message was already read.');
          requireThat(
            settings.get('enabled') === true && settings.get('messageNudgesEnabled') === true,
            409,
            'Email nudges are unavailable.',
          );
          requireThat(
            !recent.exists || clock() - recent.get('at').toMillis() >= 3600000,
            429,
            'Please wait an hour between reminders.',
          );
          tx.create(db.doc('messageNudges/' + id), {
            status: 'queued',
            project,
            actor: uid,
            uid: peer,
            thread: key,
            entry: input.entry,
            queuedAt: FieldValue.serverTimestamp(),
          });
          tx.update(entry, { nudgeId: id });
          tx.set(limit, { at: FieldValue.serverTimestamp() });
          notify(tx, signals.doc(uid), 0);
          return { queued: true };
        }
        if (action === 'thread') {
          const settings = grant.admin && allowed ? await tx.get(db.doc('approvalMail/settings')) : null;
          const { before } = input;
          invalid(before === undefined || (Number.isSafeInteger(before) && before > 0));
          const query = messages.orderBy('seq', 'desc');
          const snapshot = await tx.get((before ? query.startAfter(before) : query).limit(pageSize + 1));
          const page = snapshot.docs.slice(0, pageSize);
          return {
            id: key,
            project,
            peer,
            ...(grant.allowed && other.exists
              ? { ...name(other), lastName: other.get('lastName')?.trim() || '', fullName: true }
              : self.get('person')),
            projectName: grant.allowed ? grant.name : self.get('projectName'),
            allowed,
            canHeart: allowed,
            ...(grant.operator && allowed ? {canSeeMessagePeople:true} : {}),
            blocked: ownBlock,
            ...(settings?.get('enabled') === true && settings.get('messageNudgesEnabled') === true
              ? { canNudge: true }
              : {}),
            exists: current.exists,
            unread: self.get('unread') || 0,
            before: snapshot.size > pageSize ? page.at(-1).get('seq') : null,
            ...(receipts ? {canSeeReceipts:true} : {}),
            entries: await threadEntries(db,tx,page.reverse(),uid,receipts,key),
          };
        }
        const { text, requestId } = input;
        invalid(action === 'send' || action === 'sendFeedback');
        validateSend(input);
        const attached = action==='sendFeedback';
        if (attached) invalid(!!input.feedback && text.length<=1200);
        const entry = messages.doc(hash(JSON.stringify([uid, requestId])));
        const rate = db.collection('messageLimits').doc(uid);
        const [prior, limit] = await tx.getAll(entry, rate);
        if (prior.exists) {
          const priorSelection=prior.get('feedback');
          unavailable(prior.get('sender') === uid && prior.get('text') === text.trim() &&
            (attached ? priorSelection && isDeepStrictEqual(input.feedback,
              {task:priorSelection.task,items:priorSelection.items}) : !priorSelection));
          return { entry: publicMessage(prior, uid, receipts) };
        }
        unavailable(allowed);
        const now = clock();
        const times = sendTimes(limit, now);
        const feedback=attached ? await prepareAttachment({db,user,root,projects:reviewProjects,store},tx,peer,input.feedback) : null;
        const seq = (current.get('seq') || 0) + 1;
        const sentAt = Timestamp.fromMillis(now);
        const body = text.trim();
        const preview = Array.from(body.replace(/\s+/g, ' ')).slice(0, 110).join('');
        const summary = {
          project,
          projectName: grant.name,
          preview,
          updatedAt: FieldValue.serverTimestamp(),
        };
        tx.set(rate, { times });
        tx.set(ref, { members: pair, seq });
        tx.create(entry, { seq, text: body, sender: uid, sentAt, ...(attached ? {feedback} : {}) });
        tx.set(mine, { ...summary, peer, person: name(other), mine: true, unread: self.get('unread') || 0 });
        tx.set(
          theirs,
          { ...summary, peer: uid, person: name(profile), mine: false, unread: FieldValue.increment(1) },
          { merge: true },
        );
        notify(tx, signals.doc(uid), 0);
        notify(tx, signals.doc(peer), 1);
        return { entry: { id: entry.id, seq, mine: true, text: body, sentAt: now, ...(receipts ? {readAt:null} : {}),
          ...(attached ? {feedback:{task:feedback.task,count:feedback.items.length,stopped:false}} : {}) } };
      },
      { readOnly: !writes },
    );
    try {
      return await run();
    } catch (error) {
      // Firestore may report a closed transaction instead of ABORTED.
      // Only retry idempotent actions with their original keys.
      if (error.code !== 3 || error.details !== 'Transaction is invalid or closed.' ||
          !reacting && !['createGroup', 'sendGroup', 'readGroup', 'leaveGroup', 'send', 'sendFeedback', 'stopFeedback', 'read', 'sendAnnouncement', 'readAnnouncement'].includes(action)) throw error;
      return run();
    }
  };
}
