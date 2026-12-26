// Supply the same modular Firestore SDK used by the signed-in account.
// Firestore rules enforce permissions and transitions even for raw SDK callers.
export function projects(db, sdk) {
  const { doc, collection, getDocFromServer, getDocsFromServer, setDoc, updateDoc,
    deleteDoc, writeBatch, query, where, limit, startAfter, serverTimestamp } = sdk;
  const project = id => doc(db, 'projects', id);
  const child = (id, group, uid) => doc(project(id), group, uid);
  const application = (id, uid) => child(id, 'applications', uid);

  // Pass the last DocumentSnapshot to fetch the next page, without an offset.
  function page(ref, filters, after) {
    return getDocsFromServer(query(ref, ...filters, ...(after ? [startAfter(after)] : []), limit(50)));
  }
  return {
    create({ id, name, type = 'general', description, startDate = null, endDate = null, questions = [] }) {
      return setDoc(project(id), {
        name, type, description, startDate, endDate, questions, privacy: 'private', status: 'draft',
        applicationMethod: 'closed', createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
      });
    },
    update(id, changes) {
      return updateDoc(project(id), { ...changes, updatedAt: serverTimestamp() });
    },
    get: id => getDocFromServer(project(id)),
    list: after => page(collection(db, 'projects'), [], after),
    discover: after => page(collection(db, 'projects'),
      [where('privacy', '==', 'public'), where('status', '==', 'active')], after),
    assignReviewer: (id, uid) => setDoc(child(id, 'reviewers', uid), { createdAt: serverTimestamp() }),
    removeReviewer: (id, uid) => deleteDoc(child(id, 'reviewers', uid)),
    invite: (id, uid) => setDoc(child(id, 'invitations', uid), { createdAt: serverTimestamp() }),
    cancelInvite: (id, uid) => deleteDoc(child(id, 'invitations', uid)),
    async apply(id, user, questions = [], answers = []) {
      const snapshot = await getDocFromServer(doc(db, 'profiles', user.uid));
      if (!snapshot.exists()) throw new Error('Complete your profile before applying.');
      const { firstName, lastName, institution } = snapshot.data();
      // Bind answers to the exact prompts displayed, even if the form changed meanwhile.
      const target = application(id, user.uid);
      const previous = (await getDocFromServer(target)).data();
      const batch = writeBatch(db);
      if (previous?.status === 'rejected') {
        batch.set(doc(target, 'history', String(previous.attempt)), previous);
      }
      batch.set(target, {
        attempt: (previous?.attempt ?? 0) + 1,
        firstName, lastName, institution, email: user.email, questions, answers,
        status: 'pending', submittedAt: serverTimestamp(),
      });
      return batch.commit();
    },
    history: (id, uid, after) => page(collection(application(id, uid), 'history'), [], after),
    getApplication: (id, uid) => getDocFromServer(application(id, uid)),
    applications: (id, status = 'pending', after) =>
      page(collection(project(id), 'applications'), [where('status', '==', status)], after),
    // Include the attempt shown to the reviewer. Rules forbid changing it on a decision.
    decide(id, uid, reviewer, status, attempt) {
      return updateDoc(application(id, uid), {
        status, attempt, decidedBy: reviewer.uid, decidedAt: serverTimestamp(),
      });
    },
    revoke(id, uid, reviewer) {
      return updateDoc(application(id, uid), {
        status: 'revoked', revokedBy: reviewer.uid, revokedAt: serverTimestamp(),
      });
    },
  };
}
