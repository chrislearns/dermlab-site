import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { advance, replay, withoutVote, task, hash, prefix, sampleDraw } from './policy.mjs';
import { preview, inventory, counts } from './images.mjs';
import { movieDuration } from './requirements.mjs';
import { authentication, server } from './server.mjs';

const sample = (a = 0, b = 0) => ({ seed: 'fixture', samplePercent: [a, b] });
const answer = { Y: 'yes', N: 'no', U: 'unsure', X: 'exclude' };
function run(sequence, batch = sample()) {
  const votes = [];
  let result = replay('test', [], batch, task);
  for (const key of sequence) {
    const { tier, route } = result.state;
    const id = String(votes.length + 1);
    votes.push({ id, uid: id, tier, route, answer: answer[key] });
    result = replay('test', votes, batch, task);
  }
  return result;
}

test('all ordered student sequences terminate on the required vote', () => {
  for (const decisive of ['Y', 'N']) {
    const opposite = decisive === 'Y' ? 'N' : 'Y';
    assert.equal(run(decisive + decisive).state.final, answer[decisive]);
    for (const prefix of ['U' + decisive, decisive + 'U']) {
      assert.equal(run(prefix).state.tier, 1);
      assert.equal(run(prefix + decisive).state.final, answer[decisive]);
      for (const last of ['U', opposite]) assert.equal(run(prefix + last).state.tier, 2);
    }
    const split = decisive + opposite;
    assert.equal(run(split + 'U').state.reason, 'lateUnsure');
    for (const vote of ['Y', 'N']) {
      const lead = split + vote;
      assert.equal(run(lead).state.tier, 1);
      assert.equal(run(lead + 'U').state.reason, 'lateUnsure');
      assert.equal(run(lead + vote).state.final, answer[vote]);
      assert.equal(run(lead + (vote === 'Y' ? 'N' : 'Y')).state.reason, 'tie');
    }
  }
  assert.equal(run('UU').state.tier, 2);
});

test('samples, escalations, final adjudication and exact overturn action IDs', () => {
  const all = sample(100, 100);
  assert.equal(run('YY', all).state.route, 'sample');
  assert.equal(run('YYY', all).state.tier, 3);
  assert.equal(run('YYYY', all).state.final, 'yes');
  assert.equal(run('YYN', all).state.reason, 'conflict');
  assert.equal(run('YYNU', all).state.tier, 4);
  assert.equal(run('YYYN', all).state.tier, 4);
  assert.equal(run('UUY', all).state.route, 'sample');
  assert.equal(run('UUUY').state.final, 'yes');
  assert.equal(run('UUUUX').state.final, 'exclude');
  const result = run('YNYY');
  assert.deepEqual(result.results[1].overturns, [
    { kind: 'same-tier', by: '4', tier: 1, decision: 'yes', actionIds: ['1', '2', '3', '4'] },
  ]);
  const escalated = run('YUUN');
  assert.deepEqual(escalated.results[0].overturns, [
    { kind: 'higher-tier', by: '4', tier: 2, decision: 'no', actionIds: ['1', '2', '3', '4'] },
  ]);
  assert.equal(escalated.results[1].outcome, 'unsure');
  const sampled = sample(10, 10);
  for (const tier of [1, 2]) {
    let selected = 0;
    for (let i = 0; i < 10000; i++) {
      const item = { tier, id: String(i), step: 'oneYes' };
      const result = advance(item, 'yes', sampled);
      assert.equal(result.route === 'sample', sampleDraw(item.id, sampled, tier) < 10);
      assert.deepEqual(result, advance(item, 'yes', sampled));
      if (result.route === 'sample') selected++;
    }
    assert.ok(selected > 890 && selected < 1110);
  }
});

test('inventory mismatch fails closed and every supported format produces a metadata-free preview', async () => {
  assert.equal(Object.keys(counts).length, 256);
  assert.equal(
    Object.values(counts).reduce((a, b) => a + b),
    423016,
  );
  await assert.rejects(inventory({ getFiles: async () => [[]] }, '00'), /mismatch/);
  for (const ext of ['jpg', 'png', 'gif', 'bmp']) {
    const key = hash('fixture') + '.' + ext;
    const base = sharp({ create: { width: 2, height: 1, channels: 3, background: 'red' } });
    let bytes;
    if (ext === 'bmp') {
      bytes = Buffer.alloc(62);
      bytes.write('BM');
      bytes.writeUInt32LE(54, 10);
      bytes.writeUInt32LE(2, 18);
      bytes.writeUInt32LE(1, 22);
      bytes.writeUInt16LE(24, 28);
    } else bytes = await base.withMetadata({ orientation: 6 }).toFormat(ext).toBuffer();
    const bucket = {
      file(path, opts) {
        assert.equal(path, prefix('00') + key);
        assert.equal(opts.generation, '1');
        return { download: async () => [bytes] };
      },
    };
    const result = await sharp(await preview(bucket, '00', { key, generation: '1' })).metadata();
    assert.equal(result.format, 'webp');
    assert.equal(result.exif, undefined);
    assert.equal(result.xmp, undefined);
    if (ext === 'jpg') assert.equal(result.height, 2);
  }
});

test('HTTP checks origin, Firebase verification, revocation, request size and no-store', async (t) => {
  const claims = { uid: 'test', email: 'test@example.org', email_verified: true, auth_time: 12 };
  let validSince = 10;
  const auth = authentication(
    {
      verifyIdToken: async (token) => {
        assert.equal(token, 'test-only');
        return claims;
      },
    },
    async (url) =>
      Response.json(
        url.endsWith('json')
          ? { projectId: 'dermlab-223b5', apiKey: 'test' }
          : { users: [{ localId: 'test', email: claims.email, emailVerified: true, validSince }] },
      ),
  );
  const app = server(auth, async (_user, input) =>
    input.action === 'tutorial'
      ? { bytes: Buffer.from('fixture'), playback: { token: 'scoped' } }
      : Buffer.from('fixture'),
  );
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const url = 'http://127.0.0.1:' + app.address().port + '/review';
  const headers = {
    Origin: 'https://dermlab.ai',
    'Content-Type': 'application/json',
    Authorization: 'Bearer test-only',
  };
  const send = (extra = {}, body = JSON.stringify({ action: 'image', project: 'a', task: 'b' })) =>
    fetch(url, { method: 'POST', headers: { ...headers, ...extra }, body });
  assert.equal((await send({ Origin: 'https://other.invalid' })).status, 403);
  assert.equal((await send({ Authorization: '' })).status, 401);
  assert.equal((await send({ Authorization: 'Bearer invalid' })).status, 401);
  assert.equal((await send({}, 'a'.repeat(9000))).status, 413);
  const image = await send();
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('cache-control'), 'private, no-store');
  assert.equal(image.headers.get('content-type'), 'image/webp');
  const encrypted = await send({}, JSON.stringify({ action: 'preview', project: 'a', task: 'b' }));
  assert.equal(encrypted.headers.get('content-type'), 'application/octet-stream');
  assert.equal(encrypted.headers.get('cache-control'), 'private, no-store');
  assert.equal(await encrypted.text(), 'fixture');
  const body = JSON.stringify({ action: 'tutorial', project: 'a', task: 'b' });
  assert.equal((await send({ Authorization: '' }, body)).status, 401);
  const video = await send({}, body);
  assert.equal(video.headers.get('content-type'), 'video/mp4');
  assert.equal(video.headers.get('cache-control'), 'private, no-store');
  assert.equal(video.headers.get('access-control-expose-headers'), 'X-Tutorial-Playback');
  assert.equal(JSON.parse(video.headers.get('x-tutorial-playback')).token, 'scoped');
  assert.equal(await video.text(), 'fixture');
  validSince = 13;
  assert.equal((await send({}, body)).status, 401);
  assert.equal((await send()).status, 401);
});

test('movie runtime comes from the movie header, including large boxes and wide timestamps', () => {
  const makeBox = (tag, body, extended = false) => {
    const h = Buffer.alloc(extended ? 16 : 8);
    h.writeUInt32BE(extended ? 1 : body.length + 8);
    h.write(tag, 4);
    if (extended) h.writeBigUInt64BE(BigInt(body.length + 16), 8);
    return Buffer.concat([h, body]);
  };
  const header = Buffer.alloc(112);
  header[0] = 1;
  header.writeUInt32BE(90000, 20);
  header.writeBigUInt64BE(12775680n, 24);
  const wrap = () => makeBox('moov', makeBox('mvhd', header), true);
  const video = wrap();
  assert.equal(movieDuration(video), 141952);
  assert.equal(movieDuration(video.subarray(0, 31)), null);
  assert.equal(movieDuration(Buffer.concat([video, video])), null);
  assert.equal(movieDuration(makeBox('mdat', video)), null);
  header.writeUInt32BE(0, 20);
  assert.equal(movieDuration(wrap()), null);
  header[0] = 3;
  assert.equal(movieDuration(wrap()), null);
});

test('withdrawing any counted vote keeps only valid independent reviews under the pinned sampling rules',()=>{
  let paths=0;
  for (const batch of [sample(),sample(100,100),sample(100,0),sample(0,100)]) {
    function visit(votes) {
      const {state}=replay('test',votes,batch,task);
      if (!state.final) {
        for (const value of state.tier===4?['yes','no','exclude']:['yes','no','unsure']) {
          const id=String(votes.length+1);
          visit([...votes,{id,uid:id,tier:state.tier,route:state.route,answer:value}]);
        }
      }
      for (const target of votes) {
        const {kept,detached}=withoutVote('test',votes,target.id,batch,task);
        assert.equal(kept.length+detached.length,votes.length-1);
        assert(!kept.some(v=>v.uid===target.uid));
        const after=replay('test',kept,batch,task);
        assert(!after.results.some(r=>r.decisionActions.includes(target.id) ||
          r.overturns.some(reason=>reason.actionIds.includes(target.id))));
        paths++;
      }
    }
    visit([]);
  }
  assert(paths>1000);
});
