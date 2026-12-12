import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { paths } from './config.mjs';
import { slugify } from './slug.mjs';

/* ---------- Cleanup ---------- */

/** Google Docs markdown export artefacts. */
export function cleanMarkdown(markdown, config) {
  let output = markdown;

  for (const pattern of config.source?.dropLinesMatching ?? []) {
    output = output.replace(new RegExp(`^.*${pattern}.*$\\n?`, 'gm'), '');
  }

  for (const escaped of config.source?.unescape ?? []) {
    output = output.split(escaped).join(escaped.replace(/\\/g, ''));
  }

  output = output
    .replace(/&nbsp;/g, '\u00a0')
    // Google Docs leaves empty headings ("# " on its own line) behind.
    .replace(/^#{1,6}\s*$/gm, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const skipCaptions = config.source?.skipImageCaptionsMatching ?? [];
  if (skipCaptions.length) {
    output = output.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (match, alt, url) => {
      if (!imageCaptionVisible(alt, skipCaptions)) return `![](${url})`;
      return match;
    });
  }

  return `${output}\n`;
}

/** Google Slides/Docs placeholder alts are not shown as figure captions. */
export function imageCaptionVisible(alt, patterns = []) {
  const text = alt.replace(/\u00a0/g, ' ').trim();
  if (!text) return false;
  return !patterns.some((pattern) => new RegExp(pattern, 'i').test(text));
}

/* ---------- Structure ---------- */

/** Everything before the first content `## ` is cover material (expected: a single `#` title). */
export function splitCover(markdown) {
  const lines = markdown.split('\n');
  const index = lines.findIndex((line) => /^##\s/.test(line));
  return {
    cover: (index === -1 ? markdown : lines.slice(0, index).join('\n')).trim(),
    body: index === -1 ? '' : lines.slice(index).join('\n'),
  };
}

/** Title from the lone `#` line in the cover block (Drive doc). */
export function parseCoverTitle(coverMarkdown) {
  for (const line of coverMarkdown.split('\n')) {
    const match = line.match(/^#\s+(.*)$/);
    if (match) return match[1].replace(/\u00a0/g, ' ').trim();
  }
  return null;
}

/**
 * Drop the "Sommaire" placeholder heading from the body: the TOC is rendered
 * as its own page, and this keeps the manual outline entry out of the flow.
 */
export function removeTocMarker(markdown) {
  return markdown.replace(/^##\s*Sommaire[^\n]*(?:\n\s*)*/im, '').trim();
}

/**
 * Give every heading of the requested levels a stable, unique id, and return
 * the ones that belong in the TOC. Done on the real token stream so ids in the
 * HTML and hrefs in the TOC can never drift apart.
 */
export function assignHeadingIds(tokens, levels, breakHeadings = []) {
  const headings = [];
  const used = new Set();
  const breaks = breakHeadings.map((value) => value.toLowerCase());

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.type !== 'heading_open') continue;
    const level = Number(token.tag.slice(1));
    if (!levels.includes(level)) continue;

    const text = (tokens[i + 1]?.content ?? '').replace(/\u00a0/g, ' ').trim();
    const base = slugify(text, `section-${headings.length + 1}`);

    let id = base;
    let suffix = 2;
    while (used.has(id)) {
      id = `${base}-${suffix}`;
      suffix += 1;
    }
    used.add(id);

    token.attrSet('id', id);

    // A level-3 heading can be chapter-sized in the source; the list of those
    // lives in the config so the markdown stays free of layout hints.
    if (breaks.some((needle) => text.toLowerCase().includes(needle))) {
      token.attrJoin('class', 'heading--break');
    }

    headings.push({ level, text, id });
  }

  return headings;
}

/* ---------- Rendering ---------- */

/** Renderer tweaks: figures with ratio-driven sizing, wrapped tables. */
export function layoutPlugins(imageMeta = {}, overrides = {}) {
  return (md) => {
    // Just the image here: turning it into a <figure> needs the paragraph
    // context, which is handled once the document is rendered.
    md.renderer.rules.image = (tokens, idx) => {
      const token = tokens[idx];
      const src = token.attrGet('src') ?? '';
      const name = src.split('/').pop()?.replace(/\.[a-z]+$/i, '') ?? '';

      const { width, className } = imageLayout(imageMeta[name], overrides);
      // The width is a starting point; CSS keeps tall images from spilling.
      // The ratio lets a gallery share one row at a uniform height.
      const ratio = imageMeta[name]?.ratio;
      const style = [
        width ? `--figure-width:${width}` : '',
        ratio ? `--figure-ratio:${ratio}` : '',
      ]
        .filter(Boolean)
        .join(';');
      const styleAttr = style ? ` style="${style}"` : '';

      const img = `<img src="${src}" alt="" data-image="${name}">`;
      const figureClass = ['figure', className].filter(Boolean).join(' ');
      return `<figure class="${figureClass}"${styleAttr}>${img}</figure>`;
    };

    md.renderer.rules.table_open = () => '<div class="table-wrap"><table>';
    md.renderer.rules.table_close = () => '</table></div>';
  };
}

/**
 * Layout decision for one image, driven by its aspect ratio rather than by
 * per-image markup: portraits get a narrow column, panoramas go full width.
 */
function lookupImageOverride(slug, overrides) {
  if (overrides[slug]) return overrides[slug];
  // Repeated syncs disambiguate identical alts as slug-2, slug-3, …
  for (const [key, value] of Object.entries(overrides)) {
    if (slug.startsWith(`${key}-`)) return value;
  }
  return null;
}

export function imageLayout(meta, overrides = {}) {
  if (!meta) return { width: null, className: '' };

  const override = lookupImageOverride(meta.slug, overrides);
  if (override) return { width: override.width ?? null, className: override.className ?? '' };

  if (meta.ratio <= 0.8) return { width: '52%', className: 'figure--portrait' };
  if (meta.ratio <= 1.1) return { width: '68%', className: 'figure--square' };
  if (meta.ratio >= 2.4) return { width: '100%', className: 'figure--panorama' };

  return { width: '100%', className: '' };
}

/**
 * markdown-it treats an image as inline content, so a lone picture ends up
 * wrapped in a <p>, and a figure inside a paragraph is invalid HTML. Unwrap it,
 * then gather consecutive figures: pictures placed next to each other in the
 * document read as a series, and CSS lays them out side by side.
 */
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripTags(html) {
  return html.replace(/<[^>]+>/g, '').trim();
}

const TABLE_WRAP_RE = /<div class="table-wrap">\s*<table>[\s\S]*?<\/table>\s*<\/div>/i;

function parseHtmlTableRows(tableHtml) {
  const rows = [];
  for (const rowMatch of tableHtml.matchAll(/<tr>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...rowMatch[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((m) => m[1].trim());
    if (cells.length) rows.push(cells);
  }
  return rows;
}

function isHeaderRow(cells) {
  const joined = cells.map((c) => stripTags(c).toLowerCase()).join(' ');
  return /horaire|activité|lieu|photo|groupe|musicien|présentation|jour/.test(joined);
}

function tableCellToParagraph(cellHtml) {
  const trimmed = cellHtml.trim();
  if (!trimmed) return '';
  if (/^<p[\s>]/i.test(trimmed)) return trimmed;
  const text = stripTags(trimmed);
  return text ? `<p>${escapeHtml(text)}</p>` : '';
}

function tablePhotoToFigure(cellHtml, imageMeta, overrides) {
  const imgMatch = cellHtml.match(/<img\b[^>]*>/i);
  if (!imgMatch) return '';
  const src = imgMatch[0].match(/\bsrc="([^"]+)"/i)?.[1] ?? '';
  const alt = imgMatch[0].match(/\balt="([^"]*)"/i)?.[1] ?? '';
  const name = src.split('/').pop()?.replace(/\.[a-z]+$/i, '') ?? '';
  const { width, className } = imageLayout(imageMeta[name], overrides);
  const ratio = imageMeta[name]?.ratio;
  const style = [
    width ? `--figure-width:${width}` : '',
    ratio ? `--figure-ratio:${ratio}` : '',
  ]
    .filter(Boolean)
    .join(';');
  const styleAttr = style ? ` style="${style}"` : '';
  const figureClass = ['figure', 'figure--portrait', className].filter(Boolean).join(' ');
  const img = `<img src="${src}" alt="${escapeHtml(alt)}" data-image="${name}">`;
  return `<figure class="${figureClass}"${styleAttr}>${img}</figure>`;
}

function buildScheduleSlotRows(rows) {
  return rows
    .map(
      (row) =>
        '<tr>' +
        `<td class="schedule-time">${row.time}</td>` +
        `<td class="schedule-event">${row.event}</td>` +
        `<td class="schedule-place">${row.place}</td>` +
        '</tr>',
    )
    .join('\n');
}

/**
 * Under configured h4 sections: one markdown table
 * Photo | Groupe | Musicien·nes | Présentation (header row skipped).
 */
export function wrapArtistCardSections(html, sectionTitles = [], imageMeta = {}, overrides = {}) {
  if (!sectionTitles.length) return html;

  let output = html;
  for (const title of sectionTitles) {
    const label = escapeRegExp(title.trim());
    const sectionRe = new RegExp(
      `(<h4[^>]*>\\s*${label}\\s*</h4>)([\\s\\S]*?)(?=<h4[^>]*>|$)`,
      'i',
    );
    output = output.replace(sectionRe, (match, heading, body) => {
      const tableMatch = body.match(TABLE_WRAP_RE);
      if (!tableMatch) {
        return `<div class="artist-card-section">\n${heading}${body}\n</div>`;
      }
      const before = body.slice(0, tableMatch.index).trim();
      const after = body.slice(tableMatch.index + tableMatch[0].length).trim();
      const rows = parseHtmlTableRows(tableMatch[0]).filter((cells) => !isHeaderRow(cells));
      const cards = rows
        .map((cells) => {
          if (cells.length < 4) return '';
          const [photo, nameCell, lineupCell, pitchCell] = cells;
          const figure = tablePhotoToFigure(photo, imageMeta, overrides);
          const name = stripTags(nameCell);
          const lineup = tableCellToParagraph(lineupCell);
          const pitch = tableCellToParagraph(pitchCell);
          if (!figure || !name || !lineup) return '';
          return (
            `<div class="artist-card">\n${figure}\n<div class="artist-card__body">\n` +
            `<p><strong>${escapeHtml(name)}</strong></p>\n${lineup}\n${pitch}\n</div>\n</div>\n`
          );
        })
        .filter(Boolean)
        .join('');
      return (
        `<div class="artist-card-section">\n${heading}` +
        `${before ? `\n${before}` : ''}\n${cards}${after ? `\n${after}` : ''}\n</div>`
      );
    });
  }
  return output;
}

const SCHEDULE_DAY_BLOCK =
  /<p><strong>([\s\S]*?)<\/strong><\/p>\s*(<div class="table-wrap">\s*<table>[\s\S]*?<\/table>\s*<\/div>)/gi;

function scheduleSlotsFromTable(tableHtml) {
  const dataRows = parseHtmlTableRows(tableHtml).filter((cells) => !isHeaderRow(cells));
  const slots = [];
  for (const cells of dataRows) {
    if (cells.length >= 4) {
      slots.push({
        time: escapeHtml(stripTags(cells[1])),
        event: escapeHtml(stripTags(cells[2])),
        place: escapeHtml(stripTags(cells[3])),
      });
      continue;
    }
    if (cells.length < 3) continue;
    slots.push({
      time: escapeHtml(stripTags(cells[0])),
      event: escapeHtml(stripTags(cells[1])),
      place: escapeHtml(stripTags(cells[2])),
    });
  }
  return slots;
}

/**
 * Under configured h4 sections: each day is **Titre** then a table
 * Horaire | Activité | Lieu (legacy single table with Jour column still supported).
 */
export function wrapScheduleSections(html, sectionTitles = []) {
  if (!sectionTitles.length) return html;

  let output = html;
  for (const title of sectionTitles) {
    const label = escapeRegExp(title.trim());
    const sectionRe = new RegExp(
      `(<h4[^>]*>\\s*${label}\\s*</h4>)([\\s\\S]*?)(?=<h[34][^>]*>|$)`,
      'i',
    );
    output = output.replace(sectionRe, (match, heading, body) => {
      const dayBlocks = [];
      const blockRe = new RegExp(SCHEDULE_DAY_BLOCK.source, 'gi');
      for (const dayMatch of body.matchAll(blockRe)) {
        const dayTitle = stripTags(dayMatch[1]);
        const rows = scheduleSlotsFromTable(dayMatch[2]);
        if (!rows.length) continue;
        dayBlocks.push(
          `<div class="schedule-day">\n` +
            `<p class="schedule-day__title">${escapeHtml(dayTitle)}</p>\n` +
            '<div class="table-wrap table-wrap--schedule">\n' +
            '<table class="schedule-table">\n<tbody>\n' +
            buildScheduleSlotRows(rows) +
            '\n</tbody>\n</table>\n</div>\n</div>',
        );
      }

      if (!dayBlocks.length) {
        const tableMatch = body.match(TABLE_WRAP_RE);
        if (!tableMatch) {
          return `<section class="schedule-section">\n${heading}${body}\n</section>`;
        }
        const head = body.slice(0, tableMatch.index).trim();
        const byDay = new Map();
        for (const cells of parseHtmlTableRows(tableMatch[0]).filter((c) => !isHeaderRow(c))) {
          if (cells.length < 4) continue;
          const day = stripTags(cells[0]);
          const slot = {
            time: escapeHtml(stripTags(cells[1])),
            event: escapeHtml(stripTags(cells[2])),
            place: escapeHtml(stripTags(cells[3])),
          };
          if (!byDay.has(day)) byDay.set(day, []);
          byDay.get(day).push(slot);
        }
        for (const [dayTitle, rows] of byDay.entries()) {
          dayBlocks.push(
            `<div class="schedule-day">\n` +
              `<p class="schedule-day__title">${escapeHtml(dayTitle)}</p>\n` +
              '<div class="table-wrap table-wrap--schedule">\n' +
              '<table class="schedule-table">\n<tbody>\n' +
              buildScheduleSlotRows(rows) +
              '\n</tbody>\n</table>\n</div>\n</div>',
          );
        }
        if (!dayBlocks.length) {
          return `<section class="schedule-section">\n${heading}${body}\n</section>`;
        }
        return (
          `<section class="schedule-section">\n${heading}\n${head ? `${head}\n` : ''}${dayBlocks.join('\n')}\n</section>`
        );
      }

      const firstDay = body.match(new RegExp(SCHEDULE_DAY_BLOCK.source, 'i'));
      const head = firstDay?.index ? body.slice(0, firstDay.index).trim() : '';
      return (
        `<section class="schedule-section">\n${heading}\n${head ? `${head}\n` : ''}${dayBlocks.join('\n')}\n</section>`
      );
    });
  }
  return output;
}

export function groupFigureRuns(html) {
  const unwrapped = html.replace(/<p>\s*(<figure[\s\S]*?<\/figure>)\s*<\/p>/g, '$1');

  return unwrapped.replace(
    /((?:<figure class="figure[^"]*"[^>]*>[\s\S]*?<\/figure>\s*){2,})/g,
    (run) => {
      const count = (run.match(/<figure/g) ?? []).length;
      // Each image gets a share of the width, capped at three per row.
      const columns = Math.min(count, 3);
      return `<div class="gallery" style="--gallery-columns:${columns}">\n${run.trim()}\n</div>\n`;
    },
  );
}

export function buildTocHtml(headings) {
  const items = headings
    .map(
      (h) =>
        `    <li class="toc__item toc__item--h${h.level}">` +
        `<a href="#${h.id}"><span class="toc__label">${escapeHtml(h.text)}</span></a>` +
        '</li>',
    )
    .join('\n');

  return `<nav class="toc" role="doc-toc">\n  <ul class="toc__list">\n${items}\n  </ul>\n</nav>`;
}

function escapeHtml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function renderBody(markdown, config, imageMeta = {}) {
  const MarkdownIt = (await import('markdown-it')).default;
  const md = new MarkdownIt({ html: false, linkify: true, typographer: true }).use(
    layoutPlugins(imageMeta, config.images?.overrides ?? {}),
  );

  const tokens = md.parse(markdown, {});
  const headings = assignHeadingIds(tokens, config.document.tocLevels, config.document.pageBreakOnHeadings ?? []);

  const rendered = groupFigureRuns(md.renderer.render(tokens, md.options, {}));
  let html = wrapArtistCardSections(
    rendered,
    config.document?.artistCardSections ?? [],
    imageMeta,
    config.images?.overrides ?? {},
  );
  html = wrapScheduleSections(html, config.document?.scheduleSections ?? []);
  return { html, headings };
}

export async function readLayout(name) {
  return readFile(join(paths.root, 'src', 'layout', name), 'utf8');
}