import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { loadConfig, paths } from './config.mjs';
import { Drive } from './drive.mjs';
import { cleanMarkdown } from './markdown-source.mjs';
import {
  compress,
  findImageRefs,
  imageSlug,
  readManifest,
  uniqueSlug,
  upsertImage,
  writeManifest,
} from './images.mjs';
import { publishImages } from './publish-images.mjs';

/* ---------- Download ---------- */

/**
 * The document is readable by anyone with the link, so the plain export URL is
 * enough for a read. A service account is only needed to write back, and is
 * therefore optional.
 */
async function fetchDocument(fileId, credentialsPath) {
  const credentials = join(paths.root, credentialsPath);

  if (existsSync(credentials)) {
    console.log('  via compte de service');
    const drive = await Drive.fromServiceAccount(credentials);
    return drive.download(fileId);
  }

  const res = await fetch(`https://drive.google.com/uc?export=download&id=${fileId}`, {
    headers: { 'user-agent': 'Mozilla/5.0 (compatible; becut-sync)' },
    redirect: 'follow',
  });

  if (!res.ok) {
    throw new Error(
      `Téléchargement refusé (${res.status}). Vérifie que le document est partagé par lien.`,
    );
  }

  const bytes = Buffer.from(await res.arrayBuffer());
  // A Google interstitial comes back as HTML instead of the file contents.
  if (bytes.subarray(0, 200).toString('utf8').includes('<!DOCTYPE html')) {
    throw new Error(
      'Drive a renvoyé une page HTML au lieu du fichier. Configure un compte de service (voir README) ' +
        'pour les documents trop volumineux.',
    );
  }

  return bytes;
}

/** Best-effort write-back; only available with a service account configured. */
async function pushToDrive(fileId, credentialsPath, markdown) {
  const credentials = join(paths.root, credentialsPath);
  if (!existsSync(credentials)) return { written: false };

  const drive = await Drive.fromServiceAccount(credentials);
  await drive.updateContent(fileId, markdown);
  return { written: true };
}

/* ---------- Transform ---------- */

const kb = (bytes) => `${(bytes / 1024).toFixed(0)} Ko`;

async function main() {
  const config = await loadConfig();
  const { fileId, credentialsPath } = config.drive;
  const dryRun = process.argv.includes('--dry-run');

  console.log(`Téléchargement de ${fileId}…`);
  const raw = await fetchDocument(fileId, credentialsPath);
  const markdown = raw.toString('utf8');
  console.log(`  ${kb(raw.length)}`);

  const refs = findImageRefs(markdown);
  console.log(`  ${refs.length} image(s) référencée(s)`);

  const manifest = await readManifest();
  const publicBase = config.images.publicBaseUrl.replace(/\/$/, '');

  // Nothing touches the disk until the dry-run check below.
  const pending = [];
  const replacements = new Map();
  const taken = new Set(manifest.images.map((image) => image.slug));

  for (const [position, ref] of refs.entries()) {
    const label = ref.alt || `image ${position + 1}`;

    // Already published by us: keep the existing filename, skip the download.
    if (ref.kind === 'remote' && ref.target.startsWith(publicBase)) {
      const filename = ref.target.split('/').pop();
      const slug = filename.replace(/\.[a-z]+$/i, '');
      if (existsSync(join(paths.assets, filename))) {
        console.log(`  ${slug.padEnd(28)} publiée`);
        continue;
      }
    }

    let buffer = ref.buffer;
    if (!buffer) {
      if (ref.target.startsWith('http')) {
        const res = await fetch(ref.target);
        if (!res.ok) {
          console.log(`  ${label.slice(0, 28).padEnd(28)} inaccessible (${res.status})`);
          continue;
        }
        buffer = Buffer.from(await res.arrayBuffer());
      } else if (existsSync(join(paths.root, ref.target))) {
        buffer = await readFile(join(paths.root, ref.target));
      } else {
        console.log(`  ${label.slice(0, 28).padEnd(28)} source introuvable, ignorée`);
        continue;
      }
    }

    const slug = uniqueSlug(imageSlug(ref), taken);
    const compressed = await compress(buffer, config.images, { transparent: ref.inCover });
    const filename = `${slug}.${compressed.extension}`;

    pending.push({ filename, compressed });
    upsertImage(manifest, {
      slug,
      filename,
      alt: ref.alt,
      width: compressed.width,
      height: compressed.height,
      ratio: compressed.ratio,
      bytes: compressed.bytes,
    });

    const delta = compressed.originalBytes - compressed.bytes;
    console.log(
      `  ${slug.padEnd(28)} ${String(compressed.originalWidth).padStart(5)}px ` +
        `${kb(compressed.originalBytes).padStart(8)} -> ${kb(compressed.bytes).padStart(8)}` +
        `${delta > 0 ? ` (-${kb(delta)})` : ''}`,
    );

    // Absolute URLs: the Drive preview cannot resolve relative paths, so the
    // document must point at the published copies.
    replacements.set(ref.raw, `![${ref.alt}](${publicBase}/${filename})`);
  }

  // One document, two readers: the markdown stored here uses public URLs, and
  // the build maps them to the local copies before rendering the PDF.
  let output = markdown;
  for (const [from, to] of replacements) {
    output = output.replace(from, to);
  }
  output = output.replace(/^\[[^\]]+\]:\s*<data:image\/[^>]+>\s*$\n?/gm, '');

  const cleaned = cleanMarkdown(output, config);

  if (dryRun) {
    console.log(`\n--dry-run : ${pending.length} image(s), rien n’a été écrit.`);
    console.log(`Markdown résultant : ${kb(Buffer.byteLength(cleaned))}`);
    return;
  }

  await mkdir(paths.assets, { recursive: true });
  for (const item of pending) {
    await writeFile(join(paths.assets, item.filename), item.compressed.buffer);
  }
  await writeManifest(manifest);

  await mkdir(paths.content, { recursive: true });
  await writeFile(paths.source, cleaned, 'utf8');
  console.log(`\nÉcrit ${paths.source} (${kb(Buffer.byteLength(cleaned))})`);

  console.log('\nPublication des images…');
  await publishImages();

  if (replacements.size === 0) {
    console.log('Aucune image à externaliser.');
    return;
  }

  const result = await pushToDrive(fileId, credentialsPath, cleaned);

  if (result.written) {
    console.log('Document Drive mis à jour automatiquement.');
  } else {
    console.log('\nÉtape suivante : remplacer le document Drive par content/source.md');
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
