import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { paths } from './config.mjs';
import { slugify } from './slug.mjs';

/* ---------- Discovery ---------- */

const DEFINITION = /^\[([^\]]+)\]:\s*<((?:data:image\/[^>]+)|(?:https:\/\/lh3[^>]+))>\s*$/gm;
const LHD_URL = /https:\/\/lh3\.googleusercontent\.com\/d\/([A-Za-z0-9_-]+)/;

const decodeDataUri = (uri) => {
  const match = uri.match(/^data:image\/([a-z+]+);base64,(.+)$/s);
  if (!match) return null;
  return { subtype: match[1], buffer: Buffer.from(match[2], 'base64') };
};

function classify(target) {
  if (target.startsWith('data:image/')) {
    const decoded = decodeDataUri(target);
    return { kind: 'inline', subtype: decoded?.subtype, buffer: decoded?.buffer };
  }
  if (LHD_URL.test(target)) {
    return { kind: 'lh3', fileId: target.match(LHD_URL)[1] };
  }
  return { kind: 'local' };
}

/**
 * Every image reference in the document, whether written as a Google Docs
 * reference definition (`[image3]: <data:...>` + `![alt][image3]`) or as a
 * plain inline link (`![alt](data:...)`, `![alt](https://lh3...)`).
 */
export function findImageRefs(markdown) {
  const defs = new Map();
  for (const match of markdown.matchAll(DEFINITION)) {
    defs.set(match[1], match[2].trim());
  }

  const refs = [];

  // Reference-style usages: ![alt][imageN]
  for (const match of markdown.matchAll(/!\[([^\]]*)\]\[([^\]]+)\]/g)) {
    const [, alt, name] = match;
    const target = defs.get(name);
    if (!target) continue;
    refs.push({ alt: alt.trim(), raw: match[0], definition: name, target, ...classify(target) });
  }

  // Inline usages: ![alt](target)
  for (const match of markdown.matchAll(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const [, alt, target] = match;
    if (target.startsWith('assets/')) {
      refs.push({ alt: alt.trim(), raw: match[0], target, kind: 'local' });
      continue;
    }
    refs.push({ alt: alt.trim(), raw: match[0], target, ...classify(target) });
  }

  return refs;
}

/* ---------- Transform ---------- */

/**
 * Recompress a buffer to print resolution. Nothing in this document is
 * transparent, so JPEG is used everywhere: it keeps both the PDF and the
 * Drive payload small.
 */
export async function compress(buffer, { maxWidth = 1200, jpegQuality = 85 } = {}) {
  const meta = await sharp(buffer).metadata();
  const pipeline = meta.width > maxWidth
    ? sharp(buffer).resize({ width: maxWidth, withoutEnlargement: true })
    : sharp(buffer);

  const output = await pipeline.jpeg({ quality: jpegQuality, mozjpeg: true }).toBuffer();
  const outMeta = await sharp(output).metadata();

  return {
    buffer: output,
    originalWidth: meta.width,
    originalHeight: meta.height,
    width: outMeta.width,
    height: outMeta.height,
    ratio: Number((outMeta.width / outMeta.height).toFixed(3)),
    originalBytes: buffer.length,
    bytes: output.length,
  };
}

/* ---------- Manifest ---------- */

/**
 * The manifest remembers, per image, its local filename and its Drive id, so
 * repeated syncs never re-upload and a fresh clone can re-download.
 */
export async function readManifest() {
  const file = join(paths.assets, 'manifest.json');
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'));
    return { images: parsed.images ?? [] };
  } catch {
    return { images: [] };
  }
}

export async function writeManifest(manifest) {
  await mkdir(paths.assets, { recursive: true });
  const sorted = [...manifest.images].sort((a, b) => a.slug.localeCompare(b.slug));
  await writeFile(
    join(paths.assets, 'manifest.json'),
    `${JSON.stringify({ images: sorted }, null, 2)}\n`,
    'utf8',
  );
}

export function upsertImage(manifest, entry) {
  const index = manifest.images.findIndex(
    (image) => image.slug === entry.slug || (entry.driveFileId && image.driveFileId === entry.driveFileId),
  );
  if (index === -1) manifest.images.push(entry);
  else manifest.images[index] = { ...manifest.images[index], ...entry };
  return manifest.images[index];
}

export function imageByDriveId(manifest, driveFileId) {
  return manifest.images.find((image) => image.driveFileId === driveFileId) ?? null;
}

/** Name an image after its caption, falling back to its position. */
export function imageSlug(alt, position) {
  return slugify(alt, `image-${position + 1}`);
}
