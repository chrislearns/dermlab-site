import { Webhook } from 'svix';
import { FieldValue } from 'firebase-admin/firestore';
import { requireThat } from './batches.mjs';
import { idOK, notify } from './message-common.mjs';

const precedence = ['sent', 'delivery_delayed', 'delivered', 'failed', 'suppressed', 'bounced', 'complained'];
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const limited = (s, n) => (typeof s === 'string' ? s.slice(0, n) : '');
const category = (s) => (typeof s === 'string' && /^[\w .-]{1,80}$/.test(s) ? s : '');
const timestamp = FieldValue.serverTimestamp;

export function webhookSecret(credential, request = fetch) {
  const path =
    'https://secretmanager.googleapis.com/v1/projects/dermlab-223b5/secrets/dermlab-mail-events/versions/latest:access';
  let cached,
    expires = 0,
    pending;
  return async () => {
    if (cached && Date.now() < expires) return cached;
    pending ??= (async () => {
      const { access_token } = await credential.getAccessToken();
      const res = await request(path, {
        redirect: 'error',
        signal: AbortSignal.timeout(6000),
        headers: { Authorization: 'Bearer ' + access_token },
      });
      if (!res.ok) throw Error('Event verification unavailable');
      const value = Buffer.from((await res.json()).payload.data, 'base64')
        .toString()
        .trim();
      if (!/^whsec_[A-Za-z0-9+/=_-]{16,}$/.test(value)) throw Error('Event verification unavailable');
      cached = new Webhook(value);
      expires = Date.now() + 300000;
      return cached;
    })().finally(() => {
      pending = undefined;
    });
    return pending;
  };
}

// The signature covers the original bytes. Never store headers, raw event
// bodies, tracking URLs, diagnostic dumps, or recipient device information.
export function mailEvents(db, verifier) {
  return async (req) => {
    const id = req.headers['svix-id'];
    const headers = {
      'svix-id': id,
      'svix-timestamp': req.headers['svix-timestamp'],
      'svix-signature': req.headers['svix-signature'],
    };
    requireThat(
      /^msg_[a-zA-Z0-9_-]{4,128}$/.test(id) &&
        /^\d{10}$/.test(headers['svix-timestamp']) &&
        /^v1,\S+/.test(headers['svix-signature']),
      401,
      'Invalid signature',
    );
    const chunks = [];
    let count = 0;
    for await (const chunk of req) {
      count += chunk.length;
      requireThat(count <= 131072, 413, 'Request too large');
      chunks.push(chunk);
    }
    const checker = await verifier();
    let event;
    try {
      const raw = Buffer.concat(chunks);
      checker.verify(raw, headers);
      event = JSON.parse(raw.toString('utf8'));
    } catch {
      requireThat(false, 401, 'Invalid signature');
    }
    const { type, created_at, data } = event || {};
    const status = typeof type === 'string' && type.startsWith('email.') ? type.slice(6) : '';
    const providerId = data?.email_id;
    if (!precedence.includes(status) || !uuid.test(providerId) || !/@dermlab\.ai>?\s*$/i.test(data.from))
      return;
    const date = Date.parse(created_at);
    requireThat(Number.isFinite(date), 400, 'Invalid event date');
    const at = new Date(date);
    const recipients = (Array.isArray(data.to) ? data.to : []).slice(0, 50).map((v) => limited(v, 320));
    const tag = Array.isArray(data.tags)
      ? data.tags.find((x) => x?.name === 'dermlab_id')?.value
      : data.tags?.dermlab_id;
    const logs = db.collection('emailLog');
    await db.runTransaction(async (tx) => {
      let target;
      if (typeof tag === 'string' && /^[0-9a-f]{64}$/.test(tag)) {
        const linked = await tx.get(logs.doc(tag));
        const record = linked.data();
        if (
          record &&
          (record.providerId === providerId ||
            (!record.providerId &&
              ['approval', 'rejection', 'batch-announcement', 'message-nudge', 'member-email'].includes(record.kind) &&
              recipients.length === 1 &&
              record.recipient.toLowerCase() === recipients[0].toLowerCase() &&
              record.subject === data.subject))
        )
          target = linked;
      }
      // An untagged Resend send or an earlier template can still produce events.
      if (!target)
        target =
          (await tx.get(logs.where('providerId', '==', providerId).limit(1))).docs[0] ||
          (await tx.get(logs.doc('resend-' + providerId)));
      const entry = target.ref.collection('events').doc(id);
      if ((await tx.get(entry)).exists) return;
      const previous = target.data();
      const fields = { providerId, lastEventReceivedAt: timestamp() };
      if (!previous) {
        const sent = Date.parse(data.created_at);
        Object.assign(fields, {
          kind: 'provider',
          provider: 'resend',
          status: 'submitted',
          sender: limited(data.from, 320),
          recipient: recipients[0] || '',
          recipients,
          subject: limited(data.subject, 500),
          createdAt: Number.isFinite(sent) ? new Date(sent) : at,
        });
      }
      const detail = {
        deliveryStatus: status,
        deliveryUpdatedAt: at,
        needsAttention: ['bounced', 'failed', 'suppressed', 'complained', 'delivery_delayed'].includes(
          status,
        ),
      };
      if (status === 'bounced')
        Object.assign(detail, {
          bounceType: category(data.bounce?.type),
          bounceSubtype: category(data.bounce?.subType),
        });
      const before = previous?.deliveryUpdatedAt?.toMillis() || 0;
      const last = previous?.deliveryStatus;
      if (
        !last ||
        (precedence.indexOf(status) >= precedence.indexOf(last) &&
          (date >= before || precedence.indexOf(status) > precedence.indexOf(last)))
      )
        Object.assign(fields, detail);
      // The signed event can wake a sender, but only the stored receipt
      // identifies them. No delivery details go in the browser's signal.
      if (fields.deliveryStatus && last !== status && previous?.kind === 'message-nudge' &&
          idOK(previous.requestedBy))
        notify(tx, db.collection('messageSignals').doc(previous.requestedBy), 0);
      tx.set(target.ref, fields, { merge: true });
      tx.create(entry, { ...detail, receivedAt: timestamp() });
    });
  };
}
