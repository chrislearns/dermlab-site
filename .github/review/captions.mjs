import { gunzipSync } from 'node:zlib';
import { hash, revision } from './policy.mjs';
import inventory from './manifest.json' with { type: 'json' };
import manifest from './captions.json' with { type: 'json' };

// The repository holds only fingerprints. Whole caption files stay inside
// the private archive and the worker. No client supplies a photo identifier.
export function captionReader(index = manifest, batches = inventory) {
  const loaded = new WeakMap();
  async function download(bucket, batch, expected) {
    const path = 'captions-' + revision + '/' + batch + '/' + expected.digest + '.json.gz';
    const [bytes] = await bucket.file(path).download({ decompress: false, end: expected.size });
    if (bytes.length !== expected.size || hash(bytes) !== expected.digest) throw Error('Caption file mismatch');
    const items = JSON.parse(gunzipSync(bytes, { maxOutputLength: 8 * 1024 * 1024 }).toString('utf8'));
    if (!items || Object.keys(items).length !== expected.count ||
        Object.entries(items).some(([key, value]) => !/^[a-f0-9]{64}$/.test(key) ||
          !key.startsWith(batch) || typeof value !== 'string' || value.length > 12000)) {
      throw Error('Invalid caption file');
    }
    return items;
  }
  return (bucket, batch, id) => {
    const expected = index.batches[batch];
    if (index.revision !== revision || !/^[a-f0-9]{2}$/.test(batch) ||
        !/^[a-f0-9]{64}$/.test(id) || !id.startsWith(batch) || !expected ||
        !/^[a-f0-9]{64}$/.test(expected.digest) || expected.count !== batches[batch]?.count ||
        !(expected.size > 0 && expected.size <= 1024 * 1024)) throw Error('Caption index mismatch');
    let cache = loaded.get(bucket);
    if (!cache) loaded.set(bucket, cache = new Map());
    const hit = cache.get(batch);
    if (hit?.data) return hit.data[id] ?? null;
    if (hit) return hit.pending.then(data => data[id] ?? null);
    // Share one load between concurrent requests and bound memory per instance.
    const slot = {};
    slot.pending = download(bucket, batch, expected).then(data => {
      slot.data = data;
      return data;
    }).catch(error => {
      if (cache.get(batch) === slot) cache.delete(batch);
      throw error;
    });
    if (cache.size >= 3) cache.delete(cache.keys().next().value);
    cache.set(batch, slot);
    return slot.pending.then(data => data[id] ?? null);
  };
}

export const caption = captionReader();
