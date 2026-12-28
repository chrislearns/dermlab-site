import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import sharp from 'sharp';
import { server } from './server.mjs';
import { profilePhotos } from './profile-photos.mjs';

assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(localhost|127\.0\.0\.1):\d+$/);
const app = initializeApp({ projectId: 'demo-dermlab' });
const db = getFirestore(app);
after(() => deleteApp(app));

async function setup(t) {
  const owner = randomUUID(),
    peer = randomUUID(),
    incomplete = randomUUID();
  const files = new Map();
  const bucket = {
    file(key) {
      assert.match(key, /^originals\/v1\/[a-f0-9]{64}\/[a-f0-9-]{36}$/);
      return {
        async save(bytes, options) {
          assert.equal(options.preconditionOpts.ifGenerationMatch, 0);
          assert.equal(options.metadata.cacheControl, 'private, no-store');
          assert.equal(files.has(key), false);
          if (bucket.fail) throw Error('synthetic error');
          files.set(key, bytes);
        },
        async download() {
          return [files.get(key)];
        },
        async delete() {
          if (bucket.defer) throw Error('synthetic error');
          files.delete(key);
        },
      };
    },
  };
  const account = (uid) => db.collection('profiles').doc(uid);
  const record = (uid = owner) => account(uid).collection('media').doc('avatar');
  for (const uid of [owner, peer])
    await account(uid).set({ agreement: { version: 2, acceptedAt: new Date() } });
  const service = server(
    async (uid) => {
      if (![owner, peer, incomplete].includes(uid)) throw Error('denied');
      return { uid, email_verified: true, email: 'user@example.test' };
    },
    () => assert.fail('Photo requests must be separate from the review route'),
    profilePhotos(db, bucket),
  );
  await new Promise((resolve) => service.listen(0, '127.0.0.1', resolve));
  t.after(() => service.close());
  const url = 'http://127.0.0.1:' + service.address().port + '/profile-photo';
  const send = (
    method = 'POST',
    version = 'none',
    body,
    uid = owner,
    type = 'image/jpeg',
    origin = 'https://dermlab.ai',
  ) =>
    fetch(url, {
      method,
      body,
      headers: {
        Origin: origin,
        Authorization: 'Bearer ' + uid,
        'Content-Type': type,
        'X-Profile-Version': version,
      },
    });
  return { owner, peer, incomplete, account, record, send, files, bucket };
}

const create = () =>
  sharp({ create: { width: 480, height: 320, channels: 3, background: '#7c5245' } })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();

test('original is byte-exact, avatar is a separate metadata-free webp, owners can replace and remove', async (t) => {
  const f = await setup(t),
    source = await create();
  const preflight = await f.send('OPTIONS');
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('access-control-allow-headers'), /X-Profile-Version/);
  const first = await f.send('POST', 'none', source);
  assert.equal(first.status, 200);
  const { version, thumbnail } = await first.json();
  assert.deepEqual([...f.files.values()], [source]);
  const stored = (await f.record().get()).data();
  assert.equal(stored.version, version);
  assert.deepEqual(stored.thumbnail, Buffer.from(thumbnail, 'base64'));
  assert.ok((await sharp(source).metadata()).exif);
  const meta = await sharp(stored.thumbnail).metadata();
  assert.deepEqual(
    [meta.format, meta.width, meta.height, meta.exif, meta.xmp],
    ['webp', 256, 256, undefined, undefined],
  );
  const download = await f.send('GET', version);
  assert.equal(download.headers.get('cache-control'), 'private, no-store');
  assert.match(download.headers.get('content-disposition'), /^attachment;/);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), source);
  for (const action of ['GET', 'DELETE', 'POST']) {
    const response = await f.send(action, version, action === 'POST' ? source : undefined, f.peer);
    assert.equal(response.status, 409);
  }
  assert.equal((await f.send('POST', 'none', source)).status, 409);
  assert.equal((await f.send('POST', version, Buffer.from('bad'))).status, 415);
  f.bucket.fail = true;
  assert.equal((await f.send('POST', version, source)).status, 503);
  f.bucket.fail = false;
  assert.equal((await f.record().get()).data().version, version);
  const next = await sharp(source).png().toBuffer();
  const replaced = await f.send('POST', version, next, f.owner, 'image/png');
  assert.equal(replaced.status, 200);
  const current = (await replaced.json()).version;
  assert.notEqual(current, version);
  assert.deepEqual([...f.files.values()], [next]);
  assert.equal((await f.send('DELETE', version)).status, 409);
  assert.equal((await f.send('DELETE', current)).status, 200);
  assert.equal((await f.record().get()).exists, false);
  assert.equal(f.files.size, 0);
});

test('photo upload rejects spoofed formats, invalid or oversized images, wrong origins and stale sessions', async (t) => {
  const f = await setup(t),
    source = await create();
  assert.equal((await f.send('POST', 'none', source, 'bad')).status, 401);
  assert.equal((await f.send('POST', 'none', source, f.incomplete)).status, 403);
  assert.equal(
    (await f.send('POST', 'none', source, f.owner, 'image/jpeg', 'https://other.invalid')).status,
    403,
  );
  assert.equal((await f.send('POST', 'none', Buffer.from('<svg/>'), f.owner, 'image/svg+xml')).status, 415);
  assert.equal((await f.send('POST', 'none', source, f.owner, 'image/webp')).status, 415);
  assert.equal((await f.send('POST', 'none', source.subarray(0, 15))).status, 422);
  assert.equal((await f.send('POST', 'none', Buffer.alloc(10 * 1024 * 1024 + 1))).status, 413);
  await f.account(f.owner).update({ 'agreement.version': 1 });
  assert.equal((await f.send('POST', 'none', source)).status, 403);
  assert.equal(f.files.size, 0);
});

test('concurrent profile changes cannot orphan a loser or overwrite a newer photo', async (t) => {
  const f = await setup(t),
    source = await create();
  const race = await Promise.all([f.send('POST', 'none', source), f.send('POST', 'none', source)]);
  assert.deepEqual(race.map((a) => a.status).sort(), [200, 409]);
  const version = (await f.record().get()).data().version;
  assert.equal(f.files.size, 1);
  f.bucket.defer = true;
  await f.send('DELETE', version);
  assert.equal((await f.send('GET', version)).status, 409);
  f.bucket.defer = false;
  assert.equal((await f.send('POST', 'none', source)).status, 200);
  assert.equal(f.files.size, 1);
});
