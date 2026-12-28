import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { captionReader } from './captions.mjs';
import { hash, revision } from './policy.mjs';
import photos from './manifest.json' with { type:'json' };
import captions from './captions.json' with { type:'json' };

test('the private caption index covers each released archive partition with no text or source names', () => {
  assert.equal(captions.revision,revision);
  assert.deepEqual(Object.keys(captions.batches),Object.keys(photos));
  for(const [key,meta] of Object.entries(captions.batches)) {
    assert.deepEqual(Object.keys(meta).sort(),['count','digest','size']);
    assert.equal(meta.count,photos[key].count);
    assert.match(meta.digest,/^[a-f0-9]{64}$/);
    assert.ok(meta.size>0 && meta.size<1024*1024);
  }
});

test('caption downloads are private, bounded, shared, verified and isolated by bucket', async ()=>{
  const first='00'+'a'.repeat(62), second='00'+'b'.repeat(62);
  const bytes=gzipSync(JSON.stringify({[first]:'A sample caption.',[second]:''}));
  const digest=hash(bytes);
  const read=captionReader({revision,batches:{'00':{count:2,digest,size:bytes.length}}},{'00':{count:2}});
  let downloads=0;
  const bucket={file(path) {
    assert.equal(path,'captions-'+revision+'/00/'+digest+'.json.gz');
    return {download:async()=>{downloads++;return [bytes]}};
  }};
  assert.deepEqual(await Promise.all([read(bucket,'00',first),read(bucket,'00',second)]),['A sample caption.','']);
  assert.equal(read(bucket,'00',first),'A sample caption.');
  assert.equal(read(bucket,'00','0'.repeat(64)),null);
  assert.equal(downloads,1);
  assert.throws(()=>read(bucket,'00','01'+'a'.repeat(62)));
  assert.throws(()=>read(bucket,'../','00'));
  const other={file:()=>({download:async()=>[Buffer.alloc(bytes.length)]})};
  await assert.rejects(read(other,'00',first),/mismatch/);
  other.file=bucket.file;
  assert.equal(await read(other,'00',first),'A sample caption.');
  assert.equal(downloads,2);
});
