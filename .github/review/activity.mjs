import { FieldValue } from 'firebase-admin/firestore';
import { hash } from './policy.mjs';
import { requireThat } from './batches.mjs';

// Never spread input into a log. Browser events describe navigation and SDK
// activity, and cannot assert a verified login, API action or another actor.
const clientActions = new Set([
  'session',
  'signOutRequested',
  'home',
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
  'membershipRevoked',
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
  'report',
  'history',
  'reconcile',
  'profilePhotoSaved',
  'profilePhotoRemoved',
  'siteMemberList',
  'siteMemberProfile',
  'memberList',
  'memberProfile',
]);
const at = FieldValue.serverTimestamp;
const fields = (uid, source, action, project) => ({
  uid,
  source,
  action,
  at: at(),
  ...(project ? { project } : {}),
});

// One server timestamp per active account keeps directory reads independent
// of a user's vote volume. Never accept a client-provided identity or date.
function latest(batch, db, uid) {
  batch.set(db.collection('memberActivity').doc(uid), { lastAt: at() });
}

export function logVote(tx, ctx, id, action, commented = false) {
  latest(tx, ctx.db, ctx.user.uid);
  // This write and the vote share one commit and one idempotency boundary.
  tx.create(ctx.db.collection('activityLog').doc(hash([ctx.root.id, ctx.ref.id, id].join('/'))), {
    ...fields(ctx.user.uid, 'service', action, ctx.root.id),
    task: ctx.ref.id,
    commented,
  });
}

export function activity(db, now = Date.now) {
  const log = db.collection('activityLog');
  return {
    async client(user, input) {
      const { action, project } = input;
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
      const key = hash(JSON.stringify([uid, action, project || '', auth_time, Math.floor(time / 1500)]));
      const activity = log.doc(key);
      const receipt = login && log.doc(hash(JSON.stringify(['login', uid, auth_time])));
      await db.runTransaction(async (tx) => {
        const [event, prior] = await tx.getAll(activity, ...(receipt ? [receipt] : []));
        if (receipt && !prior.exists)
          tx.create(receipt, {
            ...fields(uid, 'firebase', 'signIn'),
            authenticatedAt: new Date(authenticated),
          });
        if (!event.exists) {
          tx.create(activity, fields(uid, 'browser', action, project));
          latest(tx, db, uid);
        }
      });
    },
    async service(user, action, project) {
      if (!serverActions.has(action)) return;
      const batch = db.batch();
      batch.create(log.doc(), fields(user.uid, 'service', action, project));
      latest(batch, db, user.uid);
      await batch.commit();
    },
  };
}
