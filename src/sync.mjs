import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { loadConfig, paths } from './config.mjs';
import { Drive, publicImageUrl } from './drive.mjs';
import { cleanMarkdown } from './markdown-source.mjs';
import {
  compress,
  findImageRefs,
  imageByDriveId,
  imageSlug,
  readManifest,
  upsertImage,
  writeManifest,
} from './images.mjs';

const dryRun = process.argv.includes('--dry-run');
const kb = (bytes) => `${(bytes / 1024).toFixed(0)} Ko`;

async function main() {
  const config = await loadConfig();
  const { fileId, credentialsPath } = config.drive;
  const credentials = join(paths.root, credentialsPath);

  if (!existsSync(credentials)) {
    console.error(
      `Clé de compte de service absente : ${credentialsPath}\n` +
        'Voir README.md, section « Compte de service Google ».',
    );
    process.exit(1);
  }

  const drive = await Drive.fromServiceAccount(credentials);
  console.log(`Téléchargement de ${fileId}…`);

  const raw = await drive.download(fileId);
  const markdown = raw.toString('utf8');
  console.log(`  ${kb(raw.length)}`);

  const refs = findImageRefs(markdown);
  console.log(`  ${refs.length} image(s) référencée(s)`);

  const manifest = await readManifest();
  await mkdir(paths.assets, { recursive: true });

  let folderId = config.drive.imagesFolderId ?? null;
  const needsUpload = refs.some((ref) => ref.kind === 'inline');

  if (needsUpload && !folderId && !dryRun) {
    folderId = await drive.ensureFolder(config.drive.imagesFolderName ?? 'becut-images');
    console.log(`Dossier Drive des images : ${folderId}`);
  }

  const replacements = new Map();

  for (const [position, ref] of refs.entries()) {
    const slug = imageSlug(ref.alt, position);

    // Already externalised and known: the PDF will read the local copy, and the
    // document already points at Drive, so there is nothing to rewrite.
    if (ref.kind === 'lh3' && imageByDriveId(manifest, ref.fileId)) {
      console.log(`  ${slug.padEnd(28)} déjà externalisée`);
      continue;
    }

    let buffer = ref.buffer;
    if (!buffer && ref.fileId) buffer = await drive.download(ref.fileId);
    if (!buffer) {
      console.log(`  ${slug.padEnd(28)} chemin local, ignorée`);
      continue;
    }

    const compressed = await compress(buffer, config.images);
    const filename = `${slug}.jpg`;
    await writeFile(join(paths.assets, filename), compressed.buffer);

    let driveFileId = ref.fileId ?? null;

    if (!driveFileId && folderId && !dryRun) {
      driveFileId = await drive.upload({
        name: filename,
        parentId: folderId,
        buffer: compressed.buffer,
        mimeType: 'image/jpeg',
      });
      await drive.makePublic(driveFileId);
    }

    upsertImage(manifest, {
      slug,
      filename,
      alt: ref.alt,
      driveFileId,
      width: compressed.width,
      height: compressed.height,
      ratio: compressed.ratio,
      bytes: compressed.bytes,
    });

    const delta = compressed.originalBytes - compressed.bytes;
    console.log(
      `  ${slug.padEnd(28)} ${String(compressed.originalWidth).padStart(5)}px ` +
        `${kb(compressed.originalBytes).padStart(8)} -> ${kb(compressed.bytes).padStart(8)}` +
        `${delta > 0 ? ` (-${kb(delta)})` : ''}` +
        `${driveFileId ? ` ${driveFileId}` : ''}`,
    );

    if (driveFileId) {
      replacements.set(ref.raw, `![${ref.alt}](${publicImageUrl(driveFileId, config.images.urlWidth)})`);
    }
  }

  await writeManifest(manifest);

  // Rewrite every reference in one pass; untouched refs keep their markdown.
  let output = markdown;
  for (const [from, to] of replacements) {
    output = output.split(from).join(to);
  }
  output = output.replace(/^\[[^\]]+\]:\s*<data:image\/[^>]+>\s*$\n?/gm, '');

  const cleaned = cleanMarkdown(output, config);

  await mkdir(paths.content, { recursive: true });
  await writeFile(paths.source, cleaned, 'utf8');
  console.log(`Écrit ${paths.source} (${kb(Buffer.byteLength(cleaned))})`);

  if (dryRun) {
    console.log('--dry-run : le document Drive n’a pas été modifié.');
    return;
  }

  if (replacements.size === 0) {
    console.log('Document Drive inchangé (aucune image à externaliser).');
    return;
  }

  await drive.updateContent(fileId, cleaned);
  console.log('Document Drive mis à jour.');

  if (!config.drive.imagesFolderId && folderId) {
    console.log(`\nPense à renseigner "imagesFolderId": "${folderId}" dans becut.config.json.`);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
