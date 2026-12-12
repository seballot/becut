import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { paths } from './config.mjs';
import { slugify } from './slug.mjs';

/* ---------- Discovery ---------- */

const DEFINITION = /^\[([^\]]+)\]:\s*<((?:data:image\/[^>]+)|(?:https?:\/\/[^>]+))>\s*$/;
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
  if (/^https?:\/\//.test(target)) {
    return { kind: 'remote' };
  }
  return { kind: 'local' };
}

/**
 * Every image reference in the document, whether written as a Google Docs
 * reference definition (`[image3]: <data:...>` + `![alt][image3]`) or as a
 * plain inline link (`![alt](data:...)`, `![alt](https://...)`).
 *
 * Each ref also carries the heading it sits under and the last bold title that
 * preceded it, so an untitled image can be named meaningfully instead of by an
 * anonymous counter.
 */
export function findImageRefs(markdown) {
  const defs = new Map();
  for (const line of markdown.split('\n')) {
    const match = line.match(DEFINITION);
    if (match) defs.set(match[1], match[2].trim());
  }

  const refs = [];
  let section = '';
  let context = '';

  for (const line of markdown.split('\n')) {
    const heading = line.match(/^#{1,6}\s+(.+)$/);
    if (heading) {
      section = heading[1].replace(/\u00a0/g, ' ').trim();
      continue;
    }

    // Band and section intros are authored as a bold line, e.g.
    // "**Clòsc — Toulouse (Occitanie)**" or "**Trencadit — Sabres (Landes)**".
    const bold = line.match(/^\*\*([^*]+?)\*\*\s*$/);
    if (bold) {
      context = bold[1].split('—')[0].trim();
    }

    for (const match of line.matchAll(/!\[([^\]]*)\]\[([^\]]+)\]/g)) {
      const [, alt, name] = match;
      const target = defs.get(name);
      if (!target) continue;
      refs.push({ alt: alt.trim(), raw: match[0], definition: name, target, section, context, ...classify(target) });
    }

    for (const match of line.matchAll(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const [, alt, target] = match;
      refs.push({ alt: alt.trim(), raw: match[0], target, section, context, ...classify(target) });
    }
  }

  return refs;
}

/* ---------- Transform ---------- */

/**
 * Recompress a buffer to print resolution. Nothing in this document is
 * transparent, so JPEG is used everywhere: it keeps both the PDF and the
 * published payload small.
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
 * The manifest remembers each image's local filename, so the build knows the
 * geometry of every picture and repeated syncs never re-encode one.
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
  const index = manifest.images.findIndex((image) => image.slug === entry.slug);
  if (index === -1) manifest.images.push(entry);
  else manifest.images[index] = { ...manifest.images[index], ...entry };
  return manifest.images[index];
}

/**
 * Name an image after its caption. Untitled images take the nearest preceding
 * bold title (a band or a section intro), so adding a photo mid-document never
 * renumbers the others.
 */
export function imageSlug(ref) {
  if (ref.alt) return slugify(ref.alt, 'image');
  if (ref.context) return slugify(ref.context, 'image');
  return slugify(ref.section, 'image') || 'image';
}

/** Disambiguate two untitled images that share a section. */
export function uniqueSlug(slug, taken) {
  if (!taken.has(slug)) {
    taken.add(slug);
    return slug;
  }
  let index = 2;
  while (taken.has(`${slug}-${index}`)) index += 1;
  const name = `${slug}-${index}`;
  taken.add(name);
  return name;
}
