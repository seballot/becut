import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { paths, loadConfig } from './config.mjs';

const run = promisify(execFile);
const git = async (...args) => (await run('git', args, { cwd: paths.root })).stdout.trim();

/**
 * Publish the images that the Drive document links to. They must be reachable
 * at a stable public URL, because the markdown preview cannot resolve relative
 * paths, and the URLs are what end up inside the document.
 */
export async function publishImages() {
  const config = await loadConfig();

  const status = await git('status', '--porcelain', '--', 'assets/images');
  if (!status) {
    console.log('Aucune image à publier.');
  } else {
    await git('add', '--', 'assets/images');
    const files = status.split('\n').length;
    await git('commit', '-m', `Update program images (${files} file(s))`);
    await git('push');
    console.log(`${files} fichier(s) poussé(s) vers ${config.images.publicBaseUrl}`);
  }

  // Sanity check: the documents are useless if the URL 404s.
  const sample = (await git('ls-files', 'assets/images')).split('\n').filter(Boolean)[0];
  if (sample) {
    const url = `${config.images.publicBaseUrl.replace(/\/$/, '')}/${sample.split('/').pop()}`;
    const res = await fetch(url, { method: 'HEAD' });
    console.log(`Vérification ${url} -> ${res.status}`);
    if (!res.ok) {
      console.log('Attention : cette URL ne répond pas encore. Le push est peut-être encore en cours.');
    }
  }

  console.log(`\nMarkdown prêt pour Drive : ${join(paths.content, 'source.md')}`);
}