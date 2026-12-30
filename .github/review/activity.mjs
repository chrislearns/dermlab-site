import { FieldValue, FieldPath, Timestamp } from 'firebase-admin/firestore';
import { hash } from './policy.mjs';
import { requireThat } from './batches.mjs';

// Never spread input into a log. Browser events describe navigation and SDK
// activity, and cannot assert a verified login, API action or another actor.
const clientActions = new Set([
  'session',
  'signOutRequested',
  'home',
  'directory',
  'admin',
  'project',
  'adminProject',
  'propose',
  'edit',
  'complete',
  'problem',
  'reviewPage',
  'adminReviewPage',
  'tutorialPage',
  'profileSaved',
  'accountCreated',
  'emailChangeRequested',
  'applicationSubmitted',
  'applicationAccepted',
  'applicationRejected',
  'projectCreated',
  'projectUpdated',
  'reviewerAssigned',
  'reviewerRemoved',
  'invitationCreated',
  'invitationCancelled',
  'proposalSubmitted',
  'proposalViewed',
]);
const serverActions = new Set([
  'friendLink',
  'referralReport',
  'saveCompetition',
  'setLeaderboardExclusion',
  'setLeaderboardDisplay',
  'tutorial',
  'acknowledge',
  'browse',
  'comments',
  'adminComment',
  'configure',
  'pause',
  'resume',
  'release',
  'previewBatchEmail',
  'sendBatchEmail',
  'previewMemberEmail',
  'sendMemberEmail',
  'processMap',
  'report',
  'history',
  'reconcile',
  'profilePhotoSaved',
  'profilePhotoRemoved',
  'siteMemberList',
  'siteMemberProfile',
  'siteMemberActivity',
  'memberList',
  'memberProfile',
  'feedback',
  'feedbackImage',
  'createGroup',
  'sendGroup',
  'leaveGroup',
  'sendFeedback',
  'stopFeedback',
]);
// Coarse, best-effort display data only. Never persist the request headers
// or use them for identity, permissions, votes or contest scoring.
const devices = new Set(['computer', 'iphone', 'android', 'other']);
export function activityDevice(headers) {
  const ua = headers['user-agent'] || '';
  const platform = headers['sec-ch-ua-platform'] || '';
  if (/\b(?:Windows Phone|iPad|iPod|Smart-TV|HbbTV|Android TV)\b/i.test(ua)) return 'other';
  if (/\biPhone\b/i.test(ua)) return 'iphone';
  if (/\bAndroid\b/i.test(ua) || /^"Android"$/i.test(platform)) return 'android';
  if (/\b(?:Mobile|Tablet|Kindle|Silk|KaiOS)\b/i.test(ua) || headers['sec-ch-ua-mobile'] === '?1') return 'other';
  if (/^"(?:macOS|Windows|Linux|Chrome OS)"$/i.test(platform) ||
      /\b(?:Windows NT|Macintosh|CrOS|X11|Linux|FreeBSD)\b/i.test(ua)) return 'computer';
  return 'other';
}

const at = FieldValue.serverTimestamp;
const fields = (user, source, action, project) => ({
  uid: user.uid,
  device: devices.has(user.activityDevice) ? user.activityDevice : 'other',
  source,
  action,
  at: at(),
  ...(project ? { project } : {}),
});

// One server timestamp per active account keeps directory reads independent
// of a user's vote volume. Never accept a client-provided identity or date.
function latest(batch, db, uid, signedOut = false) {
  batch.set(db.collection('memberActivity').doc(uid), { lastAt: at(), ...(signedOut ? {signedOut:true} : {}) });
}

// Presence expires from the index query without scheduled writes. It conveys
// recent signed-in use, never an authorization decision or an exact connection.
const windowMs = 120000;
export function isOnline(doc, now = Date.now()) {
  const seen = doc?.get('lastAt')?.toMillis?.();
  return !!seen && !doc.get('signedOut') && seen <= now && seen > now - windowMs;
}

const blockRef=(db,pair)=>db.collection('directBlocks').doc(hash(JSON.stringify(pair)));
export function conversationRefs(db,project,uid,peer) {
  const pair=[uid,peer].sort();
  const key=hash(JSON.stringify([project,...pair]));
  return {pair,key,ref:db.collection('directThreads').doc(key),
    block:blockRef(db,pair)};
}

// Only call with peers already visible on this page. A block in either
// direction suppresses presence. No timestamp or activity record is shared.
export async function visibleOnline(tx,db,uid,peers,now) {
  const ids=[...new Set(peers)];
  if (!ids.length) return new Set();
  const states=await tx.getAll(...ids.map(id=>db.collection('memberActivity').doc(id)),
    {fieldMask:['lastAt','signedOut']});
  const active=states.filter(doc=>isOnline(doc,now)).map(doc=>doc.id);
  if (!active.length) return new Set();
  const blocks=await tx.getAll(...active.map(peer=>blockRef(db,[uid,peer].sort())),{fieldMask:['by']});
  return new Set(active.filter((id,i)=>!blocks[i].get('by')?.length));
}

export async function onlinePage(tx, collection, after, now) {
  let query = collection.where('lastAt','>',Timestamp.fromMillis(now-windowMs))
    .orderBy('lastAt','desc').orderBy(FieldPath.documentId(),'desc');
  if (after !== undefined) {
    requireThat(typeof after === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(after), 400, 'Invalid page');
    const cursor = await tx.get(collection.doc(after));
    requireThat(cursor.get('lastAt') instanceof Timestamp,400,'Invalid page');
    query = query.startAfter(cursor);
  }
  const docs = (await tx.get(query.select('lastAt','signedOut').limit(101))).docs;
  const rows = docs.slice(0,100);
  return { online:rows.filter(doc => isOnline(doc,now)).map(doc => ({
    id:doc.id, lastActive:doc.get('lastAt').toMillis(),
  })), next:docs.length > 100 ? rows.at(-1).id : null };
}

export function logModeration(tx, db, user, project, action, member, requestId) {
  latest(tx, db, user.uid);
  tx.create(db.collection('activityLog').doc(hash([project, 'moderation', requestId].join('/'))), {
    ...fields(user, 'service', action, project), member, requestId,
  });
}

export function logVote(tx, ctx, id, action, commented = false, view = {}) {
  latest(tx, ctx.db, ctx.user.uid);
  // This write and the vote share one commit and one idempotency boundary.
  tx.create(ctx.db.collection('activityLog').doc(hash([ctx.root.id, ctx.ref.id, id].join('/'))), {
    ...fields(ctx.user, 'service', action, ctx.root.id),
    task: ctx.ref.id,
    commented,
    ...view,
  });
}

export function activity(db, now = Date.now) {
  const log = db.collection('activityLog');
  return {
    async client(user, input) {
      const { action, project } = input;
      if (action === 'presence') {
        requireThat(Object.keys(input).length === 1, 400, 'Invalid event');
        // This is a coalesced signal, not a new entry in the audit log.
        return db.runTransaction(async tx => {
          const current = await tx.get(db.collection('memberActivity').doc(user.uid));
          if (current.get('signedOut') || !(current.get('lastAt')?.toMillis() > now()-45000))
            latest(tx, db, user.uid);
        });
      }
      requireThat(
        Object.keys(input).every((k) => k === 'action' || k === 'project') &&
          clientActions.has(action) &&
          (project === undefined ||
            (typeof project === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(project))),
        400,
        'Invalid event',
      );
      const { uid, auth_time } = user;
      const time = now();
      const authenticated = auth_time * 1000;
      // A restored Firebase session has the original auth_time, even when its ID token refreshes.
      const login =
        action === 'session' &&
        Number.isSafeInteger(auth_time) &&
        authenticated <= time + 60000 &&
        authenticated >= time - 300000;
      const key = hash(JSON.stringify([uid, action, project || '', auth_time, user.activityDevice, Math.floor(time / 1500)]));
      const activity = log.doc(key);
      const receipt = login && log.doc(hash(JSON.stringify(['login', uid, auth_time])));
      await db.runTransaction(async (tx) => {
        const [event, prior] = await tx.getAll(activity, ...(receipt ? [receipt] : []));
        if (receipt && !prior.exists)
          tx.create(receipt, {
            ...fields(user, 'firebase', 'signIn'),
            authenticatedAt: new Date(authenticated),
          });
        if (!event.exists) {
          tx.create(activity, fields(user, 'browser', action, project));
          latest(tx, db, uid, action === 'signOutRequested');
        }
      });
    },
    async service(user, action, project) {
      if (!serverActions.has(action)) return;
      const batch = db.batch();
      batch.create(log.doc(), fields(user, 'service', action, project));
      latest(batch, db, user.uid);
      await batch.commit();
    },
  };
}

// The event names come from the server's vocabulary. A log entry carries no
// authority to add fields or custom prose to an operator's view.
const groups = {
  signins: { signIn: 'Signed in' },
  reviews: {
    reviewPage: 'Opened photo review', tutorialPage: 'Opened the tutorial page',
    tutorial: 'Loaded the tutorial', acknowledge: 'Accepted review instructions',
    createGroup: 'Started a group chat', sendGroup: 'Sent a group message', leaveGroup: 'Left a group chat',
    sendFeedback: 'Sent selected feedback', stopFeedback: 'Stopped sharing selected feedback',
    feedback: 'Opened review feedback', feedbackImage: 'Viewed a feedback photo',
    vote: 'Reviewed a photo', lateVote: 'Reviewed a photo after the decision', undo: 'Undid a review',
  },
  account: {
    session: 'Opened a signed-in session', signOutRequested: 'Requested sign-out',
    home: 'Opened the account dashboard', edit: 'Opened profile settings',
    complete: 'Opened account setup', problem: 'Saw an account issue',
    profileSaved: 'Saved profile updates', accountCreated: 'Created an account',
    emailChangeRequested: 'Requested an email change',
    profilePhotoSaved: 'Updated profile photo', profilePhotoRemoved: 'Removed profile photo',
  },
  projects: {
    directory: 'Opened the project directory', project: 'Opened a project',
    propose: 'Opened the collaboration form', proposalSubmitted: 'Submitted a proposal',
    applicationSubmitted: 'Applied to a project', friendLink: 'Requested an invite link',
  },
  announcements: {
    previewBatchEmail: 'Viewed the batch email', sendBatchEmail: 'Confirmed a batch announcement',
    previewMemberEmail: 'Previewed a member email', sendMemberEmail: 'Confirmed a member email',
  },
  admin: {
    admin: 'Opened the admin dashboard', adminProject: 'Opened project administration',
    adminReviewPage: 'Opened review management', applicationAccepted: 'Approved an application',
    applicationRejected: 'Declined an application', membershipRevoked: 'Revoked membership',
    votesInvalidated: 'Invalidated project votes',
    feedbackEnabled: 'Shared review feedback', feedbackDisabled: 'Turned off review feedback',
    memberTiersSet: 'Updated member review tiers', memberTiersReset: 'Restored default review tiers',
    projectCreated: 'Created a project', projectUpdated: 'Updated a project',
    reviewerAssigned: 'Assigned a reviewer', reviewerRemoved: 'Removed a reviewer',
    invitationCreated: 'Created an invitation', invitationCancelled: 'Cancelled an invitation',
    proposalViewed: 'Viewed a proposal', referralReport: 'Opened the invite report',
    saveCompetition: 'Saved a competition', setLeaderboardExclusion: 'Changed contest eligibility',
    setLeaderboardDisplay: 'Updated leaderboard settings', browse: 'Browsed review photos',
    comments: 'Viewed photo comments', adminComment: 'Saved an admin comment',
    configure: 'Updated review settings', pause: 'Paused a batch', resume: 'Resumed a batch',
    release: 'Requested a batch release', report: 'Viewed the review report',
    processMap: 'Viewed the photo review process map', history: 'Viewed review history', reconcile: 'Checked review totals',
    memberList: 'Opened project members', memberProfile: 'Viewed a project member',
  },
  directory: {
    siteMemberList: 'Opened the site directory', siteMemberProfile: 'Viewed a member profile',
    siteMemberActivity: 'Viewed member activity',
  },
};
const labels = new Map(Object.values(groups).flatMap(group => Object.entries(group)));
const logFields = ['at','action','source','project','commented','device','reviewView','column'];
const pageSize = 30;

// The caller checks the live site directory grant and the selected profile in
// this same read-only transaction. Never enumerate a member's entire history.
export async function activityPage(tx, log, { member, activity, after, from, until }) {
  const valid = activity === 'all' || (typeof activity === 'string' && Object.hasOwn(groups,activity));
  const dated = from !== undefined || until !== undefined;
  requireThat(valid && (!dated || (Number.isSafeInteger(from) && Number.isSafeInteger(until) &&
    from >= 0 && until <= 253402300799999 && until > from && until - from <= 26*3600000)),
    400, 'Invalid activity filter');
  const actions = activity === 'all' ? null : Object.keys(groups[activity]);
  let cursor;
  if (after) {
    [cursor] = await tx.getAll(log.doc(after), {fieldMask:['uid','action','at']});
    const at = cursor.get('at');
    requireThat(cursor.get('uid') === member && at instanceof Timestamp &&
      (!actions || actions.includes(cursor.get('action'))) &&
      (!dated || (at.toMillis() >= from && at.toMillis() < until)),400,'Invalid activity page');
  }
  // Firestore permits at most 30 values per IN. Apply the same keyset
  // cursor to every slice and merge the bounded results in index order.
  const groupsOfActions = [];
  if (!actions) groupsOfActions.push(null);
  else for (let i=0; i<actions.length; i+=30) groupsOfActions.push(actions.slice(i,i+30));
  const chunks = await Promise.all(groupsOfActions.map(async subset=>{
    let query = log.where('uid','==',member);
    if (subset) query = query.where('action','in',subset);
    if (dated) query = query.where('at','>=',Timestamp.fromMillis(from)).where('at','<',Timestamp.fromMillis(until));
    query = query.orderBy('at','desc').orderBy(FieldPath.documentId(),'desc');
    if (cursor) query = query.startAfter(cursor.get('at'), cursor.id);
    return (await tx.get(query.select(...logFields).limit(pageSize+1))).docs;
  }));
  const docs = chunks.flat();
  if (chunks.length>1) docs.sort((a,b)=>{
    const left=a.get('at'), right=b.get('at');
    return right.seconds-left.seconds || right.nanoseconds-left.nanoseconds ||
      Buffer.compare(Buffer.from(b.id),Buffer.from(a.id));
  });
  const rows = docs.slice(0,pageSize);
  const events = rows.map(doc => {
    const {action,source,at,project,commented,device,reviewView,column} = doc.data();
    const origin = ['browser','firebase','service'].includes(source) ? source : 'unknown';
    const reviewed = origin === 'service' && (action === 'vote' || action === 'lateVote');
    return {
      at: at.toMillis(), source: origin,
      ...(devices.has(device) ? {device} : {}),
      label: labels.get(action) ?? 'Other activity',
      ...(typeof project === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(project) ? {project} : {}),
      ...(reviewed && commented === true ? {commented:true} : {}),
      ...(origin === 'service' && ['single','three'].includes(reviewView) ? {reviewView,
        ...(reviewView === 'three' && [1,2,3].includes(column) ? {column} : {})} : {}),
    };
  });
  return {events,next:docs.length > pageSize ? rows.at(-1).id : null};
}
