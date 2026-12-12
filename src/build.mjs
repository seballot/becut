import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { loadConfig, paths } from './config.mjs';
import { readManifest } from './images.mjs';
import {
  buildTocHtml,
  readLayout,
  removeTocMarker,
  renderBody,
  splitCover,
} from './markdown-source.mjs';

/* ---------- Cover ---------- */

/** The cover is authored in the markdown itself; this only reflows it. */
function parseCover(markdown) {
  const titles = [];
  const contacts = [];
  const prose = [];
  let logo = null;

  for (const line of markdown.split('\n')) {
    const heading = line.match(/^#\s+(.*)$/);
    if (heading) {
      titles.push(heading[1].replace(/\u00a0/g, ' ').trim());
      continue;
    }

    const image = line.match(/!\[[^\]]*\]\(([^)]+)\)/);
    if (image) {
      logo = image[1];
      continue;
    }

    if (!line.trim() || line.trim() === '\u00a0') continue;

    const email = line.match(/^\[([^\]]+)\]\(mailto:[^)]+\)/);
    if (email) {
      contacts.push({ type: 'email', value: email[1] });
      continue;
    }

    const site = line.match(/^\[([^\]]+)\]\(https?:/);
    if (site) {
      contacts.push({ type: 'site', value: site[1].replace(/\\/g, '') });
      continue;
    }

    if (/^[\d\s+\-–—·]+$/.test(line)) {
      contacts.push({ type: 'phone', value: line.trim() });
      continue;
    }

    prose.push(line.trim());
  }

  return { titles, contacts, prose, logo };
}

function renderCover(coverMarkdown, config) {
  const { titles, contacts, prose, logo } = parseCover(coverMarkdown);
  const [title = config.document.title, association = config.document.association] = titles;

  const authorLine = prose.find((line) => /^Par\s/i.test(line)) ?? '';
  const authors = authorLine
    .replace(/^Par\s+/i, '')
    .replace(/\s+et\s+/i, ', ')
    .split(/,\s*/)
    .filter(Boolean);

  const contactLine = contacts
    .map((c) => `<li class="cover__contact cover__contact--${c.type}">${c.value}</li>`)
    .join('\n        ');

  const authorList = authors
    .map((name) => `<span class="cover__author">${name}</span>`)
    .join('\n          ');

  return `
  <section class="cover">
    <div class="cover__inner">
      ${logo ? `<img class="cover__logo" src="${logo}" alt="">` : ''}
      <p class="cover__eyebrow">${config.document.eyebrow ?? ''}</p>
      <h1 class="cover__title">${title}</h1>
      <p class="cover__association">${association}</p>
      <div class="cover__rule" aria-hidden="true"></div>
      <p class="cover__label">${config.document.authorsLabel ?? 'Document rédigé par'}</p>
      <p class="cover__authors">
          ${authorList}
      </p>
      <ul class="cover__contacts">
        ${contactLine}
      </ul>
    </div>
  </section>`;
}

/* ---------- Images ---------- */

/**
 * The synced markdown points at public Drive URLs so the document stays
 * readable in Drive. For the PDF the same pixels are read from assets/images,
 * which keeps the build offline and avoids depending on link permissions.
 */
function localiseImages(markdown, manifest) {
  let output = markdown;

  for (const image of manifest.images) {
    if (!image.driveFileId) continue;
    const remote = new RegExp(`https://lh3\\.googleusercontent\\.com/d/${image.driveFileId}(=[^)\\s]*)?`, 'g');
    // Fall back to the remote URL only when the local copy is missing.
    const local = existsSync(join(paths.root, 'assets', 'images', image.filename))
      ? `assets/images/${image.filename}`
      : `https://lh3.googleusercontent.com/d/${image.driveFileId}=w1200`;
    output = output.replace(remote, local);
  }

  return output;
}

/* ---------- Build ---------- */

export async function render() {
  const config = await loadConfig();

  if (!existsSync(paths.source)) {
    throw new Error('content/source.md manquant : lance `npm run sync` d’abord.');
  }

  const { images } = await readManifest();
  const imageMeta = Object.fromEntries(images.map((image) => [image.slug, image]));

  const markdown = localiseImages(await readFile(paths.source, 'utf8'), { images });
  const { cover, body } = splitCover(markdown);
  const { html, headings } = await renderBody(removeTocMarker(body), config, imageMeta);

  const template = await readLayout('document.html');
  const css = ['tokens.css', 'fonts.css', 'print.css', 'preview.css']
    .map((name) => `<link rel="stylesheet" href="/src/styles/${name}">`)
    .join('\n    ');

  return template
    .replaceAll('{{CSS}}', css)
    .replaceAll('{{COVER}}', renderCover(cover, config))
    .replaceAll('{{TOC}}', `<h2 class="toc__title">Sommaire</h2>\n${buildTocHtml(headings)}`)
    .replaceAll('{{BODY}}', html)
    .replaceAll('{{TITLE}}', config.document.title)
    .replaceAll('{{RUNNING_TITLE}}', config.document.title)
    .replaceAll('{{YEAR}}', config.document.year);
}

async function main() {
  const html = await render();
  await mkdir(paths.out, { recursive: true });
  const target = join(paths.out, 'document.html');
  await writeFile(target, html, 'utf8');
  console.log(`HTML écrit : ${target}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
