import { completeQualification } from './qualification.mjs?v=16';

// Supply the same modular Firestore SDK used by the signed-in account.
// Firestore rules enforce permissions and transitions even for raw SDK callers.
export function projects(db, sdk, record = () => {}) {
  const { doc, collection, getDocFromServer, getDocsFromServer, setDoc, updateDoc,
    writeBatch, query, where, limit, startAfter, serverTimestamp } = sdk;
  const project = id => doc(db, 'projects', id);
  const child = (id, group, uid) => doc(project(id), group, uid);
  const application = (id, uid) => child(id, 'applications', uid);

  const index = (uid, group) => collection(db, 'profiles', uid, group);
  function assignment(id, uid, group, enable) {
    const batch = writeBatch(db);
    const grant = child(id, group, uid);
    const link = doc(index(uid, group === 'reviewers' ? 'projectReviews' : 'projectInvitations'), id);
    if (enable) {
      batch.set(grant, { createdAt: serverTimestamp() });
      batch.set(link, {});
    } else {
      batch.delete(grant);
      batch.delete(link);
    }
    return batch.commit().then(() => record(group === 'reviewers'
      ? enable ? 'reviewerAssigned' : 'reviewerRemoved'
      : enable ? 'invitationCreated' : 'invitationCancelled', id));
  }

  // Pass the last DocumentSnapshot to fetch the next page, without an offset.
  function page(ref, filters, after) {
    return getDocsFromServer(query(ref, ...filters, ...(after ? [startAfter(after)] : []), limit(50)));
  }
  return {
    create({ id, name, type = 'general', approvalEmail, synopsis = '', description, startDate = null, endDate = null, questions = [] }) {
      return setDoc(project(id), {
        name, type, ...(approvalEmail ? {approvalEmail} : {}), synopsis, description, startDate, endDate, questions, privacy: 'private', status: 'draft',
        applicationMethod: 'closed', createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
      }).then(() => record('projectCreated', id));
    },
    update(id, changes) {
      return updateDoc(project(id), { ...changes, updatedAt: serverTimestamp() }).then(() => record('projectUpdated', id));
    },
    get: id => getDocFromServer(project(id)),
    list: after => page(collection(db, 'projects'), [], after),
    discover: (after, signedIn = true) => page(collection(db, 'projects'),
      [signedIn ? where('privacy', 'in', ['public', 'anyone', 'unlisted']) : where('privacy', '==', 'anyone'),
        where('status', '==', 'active')], after),
    activity: (uid, group, after) => page(index(uid, group), [], after),
    invited: (id, uid) => getDocFromServer(child(id, 'invitations', uid)),
    reviewing: (id, uid) => getDocFromServer(child(id, 'reviewers', uid)),
    assignReviewer: (id, uid) => assignment(id, uid, 'reviewers', true),
    removeReviewer: (id, uid) => assignment(id, uid, 'reviewers', false),
    invite: (id, uid) => assignment(id, uid, 'invitations', true),
    cancelInvite: (id, uid) => assignment(id, uid, 'invitations', false),
    async apply(id, user, questions = [], answers = [], displayedProfile, referral) {
      const snapshot = await getDocFromServer(doc(db, 'profiles', user.uid));
      if (!snapshot.exists()) throw new Error('Complete your profile before applying.');
      const { firstName, lastName, institution, qualification } = snapshot.data();
      if (displayedProfile && (Object.keys(qualification).some(k => qualification[k] !== displayedProfile.qualification?.[k]) || ['firstName', 'lastName', 'institution'].some(key =>
        displayedProfile[key] !== snapshot.data()[key]))) throw new Error('Profile changed');
      // Bind answers to the exact prompts displayed, even if the form changed meanwhile.
      const target = application(id, user.uid);
      const previous = (await getDocFromServer(target)).data();
      const batch = writeBatch(db);
      if (!previous) {
        const current = await getDocFromServer(project(id));
        batch.set(doc(index(user.uid, 'projectApplications'), id), { name: current.data().name });
        if (referral) batch.set(child(id,'referrals',user.uid),{code:referral,at:serverTimestamp()});
      }
      if (previous?.status === 'rejected' || (previous?.status === 'pending' && !completeQualification(previous.qualification))) {
        batch.set(doc(target, 'history', String(previous.attempt)), previous);
      }
      batch.set(target, {
        attempt: (previous?.attempt ?? 0) + 1,
        firstName, lastName, institution, qualification, email: user.email, questions, answers,
        status: 'pending', submittedAt: serverTimestamp(),
      });
      try {
        await batch.commit();
        record('applicationSubmitted', id);
      } catch (error) {
        // A retired link must not block an otherwise eligible first application.
        if (!previous && referral && error.code==='permission-denied') {
          if ((await getDocFromServer(target)).exists()) throw error;
          return this.apply(id,user,questions,answers,displayedProfile);
        }
        throw error;
      }
    },
    history: (id, uid, after) => page(collection(application(id, uid), 'history'), [], after),
    getApplication: (id, uid) => getDocFromServer(application(id, uid)),
    watchApplication(id, uid, changed, failed) {
      return sdk.onSnapshot(application(id, uid), { includeMetadataChanges: true }, snapshot => {
        if (!snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites) changed(snapshot.data());
      }, failed);
    },
    async pendingCount(id, skipOwn) {
      const pending = query(collection(project(id), 'applications'), where('status','==','pending'), limit(50));
      const total = (await sdk.getCountFromServer(pending)).data().count;
      if (!total) return '';
      const own = skipOwn && (await getDocFromServer(application(id, skipOwn))).data()?.status === 'pending';
      const due = total - (own ? 1 : 0);
      return due ? String(due) + (total === 50 ? '+' : '') : '';
    },
    applications: (id, status = 'pending', after) =>
      page(collection(project(id), 'applications'), [where('status', '==', status)], after),
    // Include the attempt shown to the reviewer. Rules forbid changing it on a decision.
    decide(id, uid, reviewer, status, attempt, independentReview = false) {
      return updateDoc(application(id, uid), {
        status, attempt, decidedBy: reviewer.uid, decidedAt: serverTimestamp(),
        ...(independentReview ? { independentReview: true } : {}),
      }).then(() => record(status === 'accepted' ? 'applicationAccepted' : 'applicationRejected', id));
    },
    revoke(id, uid, reviewer) {
      return updateDoc(application(id, uid), {
        status: 'revoked', revokedBy: reviewer.uid, revokedAt: serverTimestamp(),
      }).then(() => record('membershipRevoked', id));
    },
  };
}
