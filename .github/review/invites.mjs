import { randomBytes } from 'node:crypto';
import { FieldPath, FieldValue } from 'firebase-admin/firestore';
import { authorize, requireThat, timestamp } from './batches.mjs';

const shareable = (data) =>
  data?.status === 'active' &&
  ['unlisted', 'anyone'].includes(data.privacy) &&
  data.applicationMethod === 'apply';
const key = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{32}$/.test(value);
const uid = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const label = (app) => [app?.firstName, app?.lastName].filter(Boolean).join(' ') || 'Project member';

// A personal referral is separate from an invitation that grants private project access.
export function friendLink(ctx) {
  const pointer = ctx.root.collection('referrers').doc(ctx.user.uid);
  return ctx.db.runTransaction(async (tx) => {
    await authorize(ctx, tx);
    const [study, existing] = await tx.getAll(ctx.root, pointer);
    requireThat(shareable(study.data()), 409, 'Project applications are closed.');
    if (existing.exists) return { code: existing.get('code') };
    const code = randomBytes(24).toString('base64url');
    tx.create(pointer, { code, createdAt: timestamp() });
    tx.create(ctx.root.collection('referralLinks').doc(code), {
      uid: ctx.user.uid,
      opens: 0,
      createdAt: timestamp(),
    });
    return { code };
  });
}

// The public landing page can resolve one unguessable link, never look up a UID.
// Count page loads without storing IPs, device identifiers or visitor identities.
export function resolveInvite(db) {
  return async (input) => {
    requireThat(
      input &&
        typeof input.project === 'string' &&
        /^[a-z0-9][a-z0-9-]{0,79}$/.test(input.project) &&
        key(input.code) &&
        Object.keys(input).length === 2,
      400,
      'Invalid link',
    );
    const study = db.collection('projects').doc(input.project);
    const ref = study.collection('referralLinks').doc(input.code);
    return db.runTransaction(async (tx) => {
      const data = (await tx.get(ref)).data();
      if (!data) return { inviter: null };
      const [project, app, profile] = await tx.getAll(
        study,
        study.collection('applications').doc(data.uid),
        db.collection('profiles').doc(data.uid),
        { fieldMask: ['status', 'privacy', 'applicationMethod', 'revokedAt', 'firstName', 'lastName'] },
      );
      if (
        !shareable(project.data()) ||
        app.get('status') !== 'accepted' ||
        app.get('revokedAt') ||
        !profile.exists
      )
        return { inviter: null };
      const first = profile.get('firstName')?.trim().split(/\s+/)[0];
      const last = Array.from(profile.get('lastName')?.trim() || '')[0];
      if (!first || first.includes('@')) return { inviter: null };
      tx.update(ref, { opens: FieldValue.increment(1), lastOpenedAt: timestamp() });
      return { inviter: first + (last ? ' ' + last.toUpperCase() + '.' : '') };
    });
  };
}

// Live status comes from the application. Link codes never leave this admin
// read model. Page through both referrers and recipients without unbounded reads.
export function referralReport(ctx, input) {
  const { inviter, after } = input;
  requireThat(
    input.admin === true && (!inviter || uid(inviter)) && (!after || uid(after)),
    400,
    'Invalid page',
  );
  return ctx.db.runTransaction(
    async (tx) => {
      await authorize(ctx, tx, true);
      const pointers = ctx.root.collection('referrers');
      const applications = ctx.root.collection('applications');
      let refs;
      if (inviter) {
        const found = await tx.get(pointers.doc(inviter));
        requireThat(found.exists, 404, 'Invite unavailable');
        refs = [found];
      } else {
        let query = pointers.orderBy(FieldPath.documentId());
        if (after) query = query.startAfter(after);
        refs = (await tx.get(query.limit(13))).docs;
      }
      const page = refs.slice(0, 12);
      if (!page.length) return { rows: [], next: null };
      const [people, links, ...recipients] = await Promise.all([
        tx.getAll(...page.map((r) => applications.doc(r.id)), { fieldMask: ['firstName', 'lastName'] }),
        tx.getAll(...page.map((r) => ctx.root.collection('referralLinks').doc(r.get('code'))), {
          fieldMask: ['opens'],
        }),
        ...page.map((r) => {
          let q = ctx.root
            .collection('referrals')
            .where('code', '==', r.get('code'))
            .orderBy(FieldPath.documentId());
          if (inviter && after) q = q.startAfter(after);
          return tx.get(q.limit(31));
        }),
      ]);
      const rows = await Promise.all(
        page.map(async (r, i) => {
          const recipientsPage = recipients[i].docs.slice(0, 30);
          const reports = recipientsPage.length
            ? await tx.getAll(...recipientsPage.map((row) => applications.doc(row.id)), {
                fieldMask: ['firstName', 'lastName', 'status'],
              })
            : [];
          return {
            id: r.id,
            name: label(people[i].data()),
            opens: links[i].get('opens') || 0,
            applicants: reports
              .filter((doc) => doc.exists)
              .map((doc) => ({ name: label(doc.data()), status: doc.get('status') })),
            next: recipients[i].size === 31 ? recipientsPage.at(-1).id : null,
          };
        }),
      );
      return { rows, next: refs.length > 12 ? page.at(-1).id : null };
    },
    { readOnly: true },
  );
}
