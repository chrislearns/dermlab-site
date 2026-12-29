// The index is immutable and holds only the title and timestamp. Fetch an author's
// contact information and message only when an admin opens an individual proposal.
export function proposals(db, sdk) {
  const {
    collection,
    doc,
    writeBatch,
    serverTimestamp,
    getDocFromServer,
    getDocsFromServer,
    getCountFromServer,
    onSnapshot,
    query,
    orderBy,
    startAfter,
    where,
    documentId,
    limit,
    setDoc,
  } = sdk;
  const index = collection(db, 'collaborationProposals');
  const item = (id) => doc(index, id);
  const details = (id) => doc(item(id), 'private', 'submission');
  const opened = (uid) => collection(db, 'projectAdmins', uid, 'readProposals');
  const changes = (uid) => doc(db, 'projectAdmins', uid, 'proposalInbox', 'lastUnread');
  const pageSize = 20;
  return {
    submit(id, user, profile, title, message) {
      const batch = writeBatch(db);
      batch.set(item(id), { title, submittedAt: serverTimestamp() });
      batch.set(details(id), {
        message,
        uid: user.uid,
        email: user.email,
        firstName: profile.firstName,
        lastName: profile.lastName,
        institution: profile.institution,
        role: profile.qualification.type,
      });
      return batch.commit();
    },
    watch(uid, update, failed, onAvailability = () => {}) {
      // Neither counting nor live notifications require a scan of message bodies.
      const receipts = opened(uid);
      const ready = new Set();
      let generation = 0,
        stopped = false;
      const current = (id) => !stopped && generation === id;
      // The static client and rules can publish at different times. Existing
      // reads stay usable until the private unread signal is available.
      const listen = (source, field) =>
        onSnapshot(
          source,
          { includeMetadataChanges: true },
          async (snapshot) => {
            if (stopped || snapshot.metadata.hasPendingWrites) return;
            if (snapshot.metadata.fromCache) {
              if (field === 'unreadAt') {
                onAvailability(false);
                return;
              }
              ready.delete(field);
              generation++;
              failed();
              return;
            }
            if (field === 'unreadAt') onAvailability(true);
            ready.add(field);
            if (!ready.has('submittedAt') || !ready.has('readAt')) return;
            const run = ++generation;
            try {
              const [total, read] = await Promise.all([
                getCountFromServer(index),
                getCountFromServer(receipts),
              ]);
              if (current(run))
                update(Math.max(0, total.data().count - read.data().count), total.data().count);
            } catch {
              if (current(run)) failed();
            }
          },
          () => {
            if (stopped) return;
            if (field === 'unreadAt') {
              onAvailability(false);
              return;
            }
            ready.delete(field);
            generation++;
            failed();
          },
        );
      const stopIndex = listen(query(index, orderBy('submittedAt', 'desc'), limit(1)), 'submittedAt');
      const stopReceipts = listen(query(receipts, orderBy('readAt', 'desc'), limit(1)), 'readAt');
      // Removing an older receipt leaves the latest receipt query unchanged.
      // Watch one private timestamp to invalidate counts on every device.
      const stopChanges = listen(changes(uid), 'unreadAt');
      return () => {
        stopped = true;
        stopIndex();
        stopReceipts();
        stopChanges();
      };
    },
    async page(uid, after) {
      const list = await getDocsFromServer(
        query(index, orderBy('submittedAt', 'desc'), ...(after ? [startAfter(after)] : []), limit(pageSize)),
      );
      if (!list.docs.length) return { rows: [] };
      const markers = await getDocsFromServer(
        query(
          opened(uid),
          where(
            documentId(),
            'in',
            list.docs.map((d) => d.id),
          ),
          limit(pageSize),
        ),
      );
      const seen = new Set(markers.docs.map((d) => d.id));
      return {
        rows: list.docs.map((d) => ({ id: d.id, ...d.data(), unread: !seen.has(d.id) })),
        next: list.docs.length === pageSize ? list.docs.at(-1) : undefined,
      };
    },
    async read(id) {
      const snapshot = await getDocFromServer(details(id));
      if (!snapshot.exists()) throw Error('Missing proposal');
      return snapshot.data();
    },
    markUnread(uid, id) {
      const batch = writeBatch(db);
      batch.delete(doc(opened(uid), id));
      batch.set(changes(uid), { unreadAt: serverTimestamp() });
      return batch.commit();
    },
    markRead(uid, id) {
      return setDoc(doc(opened(uid), id), { readAt: serverTimestamp() });
    },
  };
}
