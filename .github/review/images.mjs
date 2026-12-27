import sharp from 'sharp';
import { prefix, hash } from './policy.mjs';
import manifest from './manifest.json' with { type: 'json' };

export const counts = Object.fromEntries(Object.entries(manifest).map(([k, v]) => [k, v.count]));
export async function inventory(bucket, batch) {
  const root = prefix(batch);
  const [files] = await bucket.getFiles({ prefix: root, autoPaginate: true });
  const rows = [],
    items = [];
  for (const file of files) {
    if (file.name === root && Number(file.metadata.size) === 0) continue;
    const key = file.name.slice(root.length);
    if (!/^[0-9a-f]{64}\.(jpg|png|gif|bmp)$/.test(key) || !key.startsWith(batch))
      throw Error('Unexpected object');
    rows.push([key, file.metadata.size, file.metadata.crc32c].join(':'));
    if (
      !/^[1-9][0-9]*$/.test(String(file.metadata.generation)) ||
      !(Number(file.metadata.size) > 0 && Number(file.metadata.size) <= 25000000)
    )
      throw Error('Invalid metadata');
    items.push({ id: key.slice(0, 64), key, generation: String(file.metadata.generation) });
  }
  if (
    items.length !== counts[batch] ||
    new Set(items.map((x) => x.id)).size !== counts[batch] ||
    hash(rows.sort().join('\n')) !== manifest[batch].digest
  )
    throw Error('Inventory mismatch');
  return items.sort((a, b) => a.id.localeCompare(b.id));
}

// The 22 BMPs in this release are uncompressed 24-bit BGR.
function bmp(bytes) {
  const width = bytes.readInt32LE(18),
    h = bytes.readInt32LE(22),
    height = Math.abs(h);
  const stride = Math.ceil((width * 3) / 4) * 4,
    base = bytes.readUInt32LE(10);
  if (
    bytes.toString('ascii', 0, 2) !== 'BM' ||
    bytes.readUInt16LE(28) !== 24 ||
    bytes.readUInt32LE(30) !== 0 ||
    width <= 0 ||
    !height ||
    base + stride * height > bytes.length
  )
    throw Error('Invalid BMP');
  const rgb = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    let index = base + (h > 0 ? height - y - 1 : y) * stride;
    for (let x = 0; x < width; x++, index += 3) {
      const to = (y * width + x) * 3;
      rgb[to] = bytes[index + 2];
      rgb[to + 1] = bytes[index + 1];
      rgb[to + 2] = bytes[index];
    }
  }
  return sharp(rgb, { raw: { width, height, channels: 3 } });
}
export async function preview(bucket, batch, item) {
  const [bytes] = await bucket.file(prefix(batch) + item.key, { generation: item.generation }).download();
  const input = item.key.endsWith('.bmp') ? bmp(bytes) : sharp(bytes, { limitInputPixels: 100000000 });
  return input
    .autoOrient()
    .resize(1800, 1800, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 88 })
    .toBuffer();
}
