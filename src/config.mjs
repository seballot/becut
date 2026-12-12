import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

export const root = dirname(dirname(fileURLToPath(import.meta.url)));

export async function loadConfig() {
  const raw = await readFile(join(root, 'becut.config.json'), 'utf8');
  return JSON.parse(raw);
}

export const paths = {
  root,
  content: join(root, 'content'),
  source: join(root, 'content', 'source.md'),
  assets: join(root, 'assets', 'images'),
  public: join(root, 'public'),
  out: join(root, 'out'),
};

/** Same basename as the Drive markdown file, with a `.pdf` extension. */
export function pdfOutputPath(config) {
  const driveName = config.drive?.fileName;
  if (driveName) {
    const stem = driveName.replace(/\.md$/i, '');
    return join(paths.out, `${stem}.pdf`);
  }
  const fallback = config.pdf?.output;
  if (fallback) return join(root, fallback);
  const title = config.document?.title ?? 'document';
  return join(paths.out, `${title}.pdf`);
}
