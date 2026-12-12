import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { paths } from '../src/config.mjs';
import { loadConfig } from '../src/config.mjs';
import { cleanMarkdown } from '../src/markdown-source.mjs';
import { compress, findImageRefs, imageSlug, readManifest, upsertImage, writeManifest } from '../src/images.mjs';

/**
 * Bootstrap content/source.md and assets/images from a markdown export that
 * still contains inline base64 images. Lets the layout be developed before the
 * Drive service account is configured.
 */
const input = process.argv[2];
if (!input) {
  console.error('usage: node scripts/seed-local.mjs <export.md>');
  process.exit(1);
}

const config = await loadConfig();
const markdown = await readFile(input, 'utf8');
const manifest = await readManifest();

await mkdir(paths.assets, { recursive: true });

let output = markdown;

for (const [position, ref] of findImageRefs(markdown).entries()) {
  if (ref.kind !== 'inline' || !ref.buffer) continue;

  const slug = imageSlug(ref.alt, position);
  const compressed = await compress(ref.buffer, config.images);
  const filename = `${slug}.jpg`;

  await writeFile(join(paths.assets, filename), compressed.buffer);
  upsertImage(manifest, {
    slug,
    filename,
    alt: ref.alt,
    driveFileId: null,
    width: compressed.width,
    height: compressed.height,
    ratio: compressed.ratio,
    bytes: compressed.bytes,
  });

  output = output.split(ref.raw).join(`![${ref.alt}](assets/images/${filename})`);
  console.log(`${slug.padEnd(28)} ${String(compressed.originalWidth).padStart(5)}px -> ${filename}`);
}

// The base64 definitions are no longer referenced.
output = output.replace(/^\[[^\]]+\]:\s*<data:image\/[^>]+>\s*$\n?/gm, '');

await writeManifest(manifest);

const cleaned = cleanMarkdown(output, config);
await mkdir(paths.content, { recursive: true });
await writeFile(paths.source, cleaned, 'utf8');

console.log(`\nÉcrit ${paths.source} (${(Buffer.byteLength(cleaned) / 1024).toFixed(0)} Ko)`);
