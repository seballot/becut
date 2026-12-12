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
  let inCover = true;

  for (const line of markdown.split('\n')) {
    const heading = line.match(/^#{1,6}\s+(.+)$/);
    if (heading) {
      section = heading[1].replace(/\u00a0/g, ' ').trim();
      // The cover is everything before the first level-2 heading.
      if (/^##\s/.test(line)) inCover = false;
      continue;
    }

    // Artist table rows: | ![…](…) | Groupe | … |
    if (/^\|.*!\[[^\]]*\]\([^)]+\).*\|/.test(line)) {
      const cells = line.split('|').map((c) => c.trim()).filter(Boolean);
      if (cells.length >= 2) {
        context = cells[1].split('—')[0].trim();
      }
    }
    const bold = line.match(/^\*\*([^*]+?)\*\*\s*$/);
    if (bold) {
      context = bold[1].split('—')[0].trim();
    }

    for (const match of line.matchAll(/!\[([^\]]*)\]\[([^\]]+)\]/g)) {
      const [, alt, name] = match;
      const target = defs.get(name);
      if (!target) continue;
      refs.push({ alt: alt.trim(), raw: match[0], definition: name, target, section, context, inCover, ...classify(target) });
    }

    for (const match of line.matchAll(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const [, alt, target] = match;
      refs.push({ alt: alt.trim(), raw: match[0], target, section, context, inCover, ...classify(target) });
    }
  }

  return refs;
}

/* ---------- Transform ---------- */

/**
 * Recompress a buffer to print resolution. Nothing in this document is
 * transparent, so JPEG is used everywhere: it keeps both the PDF and the
 * published payload small.
 *
 * `transparent` is for the cover logo, which is black artwork on a white
 * square: the white is keyed out so the mark sits directly on the paper
 * instead of showing a rectangle.
 */
export async function compress(buffer, { maxWidth = 1200, jpegQuality = 85 } = {}, { transparent = false } = {}) {
  const meta = await sharp(buffer).metadata();
  const resize = (input) =>
    meta.width > maxWidth ? sharp(input).resize({ width: maxWidth, withoutEnlargement: true }) : sharp(input);

  if (transparent) {
    const { data, info } = await resize(buffer)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    // Near-white pixels become fully transparent; the rest keeps its ink.
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
      if (r > 238 && g > 238 && b > 238) data[i + 3] = 0;
    }

    const output = await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } })
      .png({ compressionLevel: 9 })
      .toBuffer();

    return {
      buffer: output,
      extension: 'png',
      originalWidth: meta.width,
      originalHeight: meta.height,
      width: info.width,
      height: info.height,
      ratio: Number((info.width / info.height).toFixed(3)),
      originalBytes: buffer.length,
      bytes: output.length,
    };
  }

  const output = await resize(buffer).jpeg({ quality: jpegQuality, mozjpeg: true }).toBuffer();
  const outMeta = await sharp(output).metadata();

  return {
    buffer: output,
    extension: 'jpg',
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
 * renumbers the others. The cover logo is named explicitly.
 */
export function imageSlug(ref) {
  if (ref.inCover) return 'cover-logo';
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
