import { randomUUID, createHash } from 'node:crypto';
import sharp from 'sharp';
import { requireThat, ReviewError, timestamp } from './batches.mjs';

const maxBytes = 10 * 1024 * 1024;
const formats = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const versionPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const changed = 'Your photo changed elsewhere. Reload your profile before trying again.';
const unsupported = 'Choose a single JPG, PNG or WebP photo up to 10 MB and 50 megapixels.';

async function receive(req) {
  const type = req.headers['content-type'];
  requireThat(Object.values(formats).includes(type) && !req.headers['content-encoding'], 415, unsupported);
  requireThat(Number(req.headers['content-length'] || 0) <= maxBytes, 413, unsupported);
  const parts = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    requireThat(size <= maxBytes, 413, unsupported);
    parts.push(part);
  }
  const bytes = Buffer.concat(parts, size);
  const signature =
    bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
      ? 'jpeg'
      : bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
        ? 'png'
        : bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP'
          ? 'webp'
          : '';
  requireThat(signature && formats[signature] === type, 415, unsupported);
  try {
    const source = sharp(bytes, { limitInputPixels: 50000000, failOn: 'warning' });
    const metadata = await source.metadata();
    if (metadata.format !== signature || (metadata.pages || 1) !== 1) throw Error();
    // Never re-encode the original. Only the new, orientation-corrected
    // thumbnail leaves this service for display in a normal account session.
    const thumbnail = await source
      .autoOrient()
      .resize(256, 256, { fit: 'cover', position: 'centre' })
      .webp({ quality: 84 })
      .toBuffer();
    return { bytes, thumbnail, type };
  } catch {
    throw new ReviewError(422, unsupported);
  }
}

function checkProfile(snapshot) {
  const profile = snapshot.data();
  requireThat(
    profile?.agreement?.version === 2 && profile.agreement.acceptedAt?.toMillis,
    403,
    'Complete your profile and accept the current agreement first.',
  );
}

// All object paths are generated here, independent of filenames and form data.
// A new unique object becomes current only after the matching thumbnail commits.
export function profilePhotos(db, bucket) {
  let decoding = 0;
  return async function handlePhoto(user, req, res) {
    requireThat(user?.uid && user.email_verified === true && user.email);
    const expected = req.headers['x-profile-version'];
    const upload = req.method === 'POST';
    requireThat(
      (upload && expected === 'none') || (typeof expected === 'string' && versionPattern.test(expected)),
      400,
      'Reload your profile.',
    );
    const profile = db.collection('profiles').doc(user.uid);
    const current = profile.collection('media').doc('avatar');
    const jobs = profile.collection('photoCleanup');
    const folder = 'originals/v1/' + createHash('sha256').update(user.uid).digest('hex') + '/';
    const object = (version) => {
      requireThat(versionPattern.test(version), 409, changed);
      return bucket.file(folder + version);
    };
    const [account, previous] = await db.getAll(profile, current);
    checkProfile(account);
    requireThat((previous.data()?.version || 'none') === expected, 409, changed);
    if (req.method === 'GET') {
      const type = previous.data().type;
      requireThat(Object.values(formats).includes(type), 409, changed);
      const [bytes] = await object(expected).download();
      const [again, latest] = await db.getAll(profile, current);
      checkProfile(again);
      requireThat(latest.data()?.version === expected, 409, changed);
      res.setHeader('Content-Type', type);
      res.setHeader('Content-Disposition', 'attachment; filename="profile.' + type.split('/')[1] + '"');
      res.end(bytes);
      return;
    }
    requireThat(upload || req.method === 'DELETE', 405);
    // Only retired versions can be deleted. An interrupted upload expires
    // after the request timeout and is reclaimed on the next photo change.
    async function cleanup(job) {
      try {
        await object(job.id).delete({ ignoreNotFound: true });
        await job.delete();
      } catch {
        console.warn('Profile photo cleanup pending');
      }
    }
    async function recover() {
      const due = await jobs.where('after', '<=', Date.now()).limit(4).get();
      for (const job of due.docs) {
        const retired = await db.runTransaction(async (tx) => {
          const [item, active] = await tx.getAll(job.ref, current);
          if (!item.exists || active.data()?.version === job.id || item.data().after > Date.now())
            return false;
          tx.update(job.ref, { retired: true });
          return true;
        });
        if (retired) await cleanup(job.ref);
      }
    }
    let source;
    if (upload) {
      requireThat(decoding < 2, 429, 'The photo service is busy. Try again shortly.');
      decoding++;
      try {
        source = await receive(req);
      } finally {
        decoding--;
      }
    }
    await recover();
    const version = upload ? randomUUID() : null;
    const stage = upload && jobs.doc(version);
    if (upload) {
      await stage.create({ after: Date.now() + 300000, retired: false });
      await object(version).save(source.bytes, {
        resumable: false,
        validation: 'crc32c',
        preconditionOpts: { ifGenerationMatch: 0 },
        metadata: {
          contentType: 'application/octet-stream',
          cacheControl: 'private, no-store',
          contentDisposition: 'attachment',
        },
      });
    }
    const old = previous.exists && jobs.doc(expected);
    await db
      .runTransaction(async (tx) => {
        const [account, record] = await tx.getAll(profile, current);
        checkProfile(account);
        requireThat((record.data()?.version || 'none') === expected, 409, changed);
        if (upload) {
          requireThat((await tx.get(stage)).data()?.retired === false, 409, changed);
          tx.delete(stage);
          tx.set(current, {
            version,
            type: source.type,
            thumbnail: source.thumbnail,
            updatedAt: timestamp(),
          });
        } else tx.delete(current);
        if (old) tx.set(old, { retired: true, after: 0 });
      })
      .catch(async (error) => {
        if (stage && error instanceof ReviewError) await cleanup(stage);
        throw error;
      });
    if (old) await cleanup(old);
    res.end(
      JSON.stringify(
        upload ? { version, thumbnail: source.thumbnail.toString('base64') } : { version: null },
      ),
    );
  };
}
