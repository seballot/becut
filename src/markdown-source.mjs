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

/** Everything before the first content `## ` is cover material. */
export function splitCover(markdown) {
  const lines = markdown.split('\n');
  const index = lines.findIndex((line) => /^##\s/.test(line));
  return {
    cover: (index === -1 ? markdown : lines.slice(0, index).join('\n')).trim(),
    body: index === -1 ? '' : lines.slice(index).join('\n'),
  };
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
export function layoutPlugins(imageMeta = {}, overrides = {}, captionSkipPatterns = []) {
  return (md) => {
    // Just the image here: turning it into a <figure> needs the paragraph
    // context, which is handled once the document is rendered.
    md.renderer.rules.image = (tokens, idx, options, env, self) => {
      const token = tokens[idx];
      const src = token.attrGet('src') ?? '';
      const alt = self.renderInlineAsText(token.children, options, env);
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

      const showCaption = imageCaptionVisible(alt, captionSkipPatterns);
      const imgAlt = showCaption ? alt : '';
      const img = `<img src="${src}" alt="${md.utils.escapeHtml(imgAlt)}" data-image="${name}">`;
      const figureClass = ['figure', className].filter(Boolean).join(' ');
      return `<figure class="${figureClass}"${styleAttr}>${img}${
        showCaption ? `<figcaption>${md.utils.escapeHtml(alt)}</figcaption>` : ''
      }</figure>`;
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
/** One band block under « Groupes au programme »: bold title, lineup, photo, pitch. */
const ARTIST_CARD_BLOCK =
  /<p><strong>[\s\S]*?<\/strong><\/p>\s*<p>[\s\S]*?<\/p>\s*<figure class="figure[^"]*"[\s\S]*?<\/figure>\s*<p>[\s\S]*?<\/p>/g;

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Horizontal artist cards (thumbnail left, text right) inside configured h4
 * sections — markdown stays a simple title / lineup / image / description stack.
 */
export function wrapArtistCards(html, sectionTitles = []) {
  if (!sectionTitles.length) return html;

  let output = html;
  for (const title of sectionTitles) {
    const label = escapeRegExp(title.trim());
    const sectionRe = new RegExp(
      `(<h4[^>]*>\\s*${label}\\s*</h4>)([\\s\\S]*?)(?=<h4[^>]*>|$)`,
      'i',
    );
    output = output.replace(sectionRe, (match, heading, body) => {
      const wrapped = body.replace(ARTIST_CARD_BLOCK, (block) => {
        const parts = block.trim().match(
          /^(<p><strong>[\s\S]*?<\/strong><\/p>)\s*(<p>[\s\S]*?<\/p>)\s*(<figure[\s\S]*?<\/figure>)\s*(<p>[\s\S]*?<\/p>)$/,
        );
        if (!parts) return block;
        const [, title, lineup, figure, pitch] = parts;
        return (
          `<div class="artist-card">\n${figure}\n<div class="artist-card__body">\n` +
          `${title}\n${lineup}\n${pitch}\n</div>\n</div>\n`
        );
      });
      return `<div class="artist-card-section">\n${heading}${wrapped}\n</div>`;
    });
  }
  return output;
}

function stripInlineHtml(html) {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, '\u00a0')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .trim();
}

/** « 18h00 à 20h00 : Concert 〡Salle » — day title + one paragraph per slot. */
function parseScheduleSlot(paragraphInner) {
  const text = stripInlineHtml(paragraphInner);
  if (!text) return null;
  const match = text.match(
    /^(\d{1,2}h\d{2}(?:\s*à\s*\d{1,2}h(?:\d{2})?)?)\s*:\s*(.+?)(?:\s*〡\s*(.+))?$/,
  );
  if (!match) return null;
  return { time: match[1], event: match[2].trim(), place: (match[3] ?? '').trim() };
}

/**
 * h4 sections whose body is a festival schedule (day headings + time lines).
 * Renders a compact table so the whole block fits on one printed page.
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
      const days = [];
      const chunks = body.trim().split(/(?=<p><strong>)/);
      for (const chunk of chunks) {
        if (!chunk.trim()) continue;
        const dayMatch = chunk.match(/^<p><strong>([\s\S]*?)<\/strong><\/p>/);
        if (!dayMatch) continue;
        const dayTitle = stripInlineHtml(dayMatch[1]);
        const rows = [];
        for (const paragraph of chunk.slice(dayMatch[0].length).matchAll(/<p>([\s\S]*?)<\/p>/g)) {
          const slot = parseScheduleSlot(paragraph[1]);
          if (slot) rows.push(slot);
        }
        if (rows.length) days.push({ dayTitle, rows });
      }

      if (!days.length) {
        return `<section class="schedule-section">\n${heading}${body}\n</section>`;
      }

      const dayBlocks = days
        .map((day) => {
          const slots = day.rows
            .map(
              (row) =>
                '<tr>' +
                `<td class="schedule-time">${escapeHtml(row.time)}</td>` +
                `<td class="schedule-event">${escapeHtml(row.event)}</td>` +
                `<td class="schedule-place">${escapeHtml(row.place)}</td>` +
                '</tr>',
            )
            .join('\n');
          return (
            `<div class="schedule-day">\n` +
            `<p class="schedule-day__title">${escapeHtml(day.dayTitle)}</p>\n` +
            '<div class="table-wrap table-wrap--schedule">\n' +
            '<table class="schedule-table">\n<tbody>\n' +
            slots +
            '\n</tbody>\n</table>\n</div>\n</div>'
          );
        })
        .join('\n');

      return `<section class="schedule-section">\n${heading}\n${dayBlocks}\n</section>`;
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
    layoutPlugins(
      imageMeta,
      config.images?.overrides ?? {},
      config.source?.skipImageCaptionsMatching ?? [],
    ),
  );

  const tokens = md.parse(markdown, {});
  const headings = assignHeadingIds(tokens, config.document.tocLevels, config.document.pageBreakOnHeadings ?? []);

  const rendered = groupFigureRuns(md.renderer.render(tokens, md.options, {}));
  let html = wrapArtistCards(rendered, config.document?.artistCardSections ?? []);
  html = wrapScheduleSections(html, config.document?.scheduleSections ?? []);
  return { html, headings };
}

export async function readLayout(name) {
  return readFile(join(paths.root, 'src', 'layout', name), 'utf8');
}
