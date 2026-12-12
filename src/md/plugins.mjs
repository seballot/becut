import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { paths } from './config.mjs';
import { slugify } from './markdown-source.mjs';

/** Collect h2/h3 headings so the TOC and page breaks can be driven from them. */
export function collectHeadings(tokens, levels) {
  const headings = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.type !== 'heading_open') continue;
    const level = Number(token.tag.slice(1));
    if (!levels.includes(level)) continue;

    const inline = tokens[i + 1];
    const text = inline.content.replace(/\u00a0/g, ' ').trim();
    const id = slugify(text, `section-${headings.length + 1}`);
    token.attrSet('id', id);
    headings.push({ level, text, id });
  }
  return headings;
}

/**
 * Replace the `## Sommaire (automatique)` placeholder with a TOC that Paged.js
 * fills in with real page numbers via target-counter().
 */
export function tocPlugin(headings) {
  return (md) => {
    const build = () => {
      const items = headings
        .map(
          (h) =>
            `    <li class="toc__item toc__item--h${h.level}">` +
            `<a href="#${h.id}"><span class="toc__label">${md.utils.escapeHtml(h.text)}</span></a>` +
            '</li>',
        )
        .join('\n');
      return `<nav class="toc" role="doc-toc">\n  <ul class="toc__list">\n${items}\n  </ul>\n</nav>`;
    };

    md.core.ruler.push('becut_toc', (state) => {
      const tokens = state.tokens;
      for (let i = 0; i < tokens.length; i += 1) {
        if (tokens[i].type !== 'heading_open') continue;
        if (Number(tokens[i].tag.slice(1)) !== 2) continue;
        const inline = tokens[i + 1];
        if (!/^sommaire/i.test(inline.content.trim())) continue;

        // heading_open, inline, heading_close -> swap the lot for the nav.
        const html = new state.Token('html_block', '', 0);
        html.content = build();
        html.map = tokens[i].map;
        tokens.splice(i, 3, html);
        break;
      }
      return true;
    });
  };
}

/** Wrap images in figures so they get captions and page-break control. */
export function figurePlugin() {
  return (md) => {
    md.renderer.rules.image = (tokens, idx, options, env, self) => {
      const token = tokens[idx];
      const src = token.attrGet('src') ?? '';
      const alt = self.renderInlineAsText(token.children, options, env);

      const name = src.split('/').pop()?.replace(/\.[a-z]+$/i, '') ?? '';
      const width = token.attrGet('title')?.match(/(\d+)%/)?.[1];

      const style = width ? ` style="width:${width}%"` : '';
      const img = `<img src="${src}" alt="${md.utils.escapeHtml(alt)}" data-image="${name}"${style}>`;

      if (!alt) return img;
      return `<figure class="figure">${img}<figcaption>${md.utils.escapeHtml(alt)}</figcaption></figure>`;
    };
  };
}

/** Tables need a wrapper to be scroll-safe on screen and break-safe on paper. */
export function tablePlugin() {
  return (md) => {
    md.renderer.rules.table_open = () => '<div class="table-wrap"><table>';
    md.renderer.rules.table_close = () => '</table></div>';
  };
}

export async function renderDocument(markdown, config) {
  const MarkdownIt = (await import('markdown-it')).default;
  const md = new MarkdownIt({ html: false, linkify: true, typographer: true });

  // Two passes: headings must exist before the TOC is generated.
  const probe = new MarkdownIt();
  const headings = collectHeadings(probe.parse(markdown, {}), config.document.tocLevels);

  md.use(tocPlugin(headings)).use(figurePlugin()).use(tablePlugin());

  const body = md.render(markdown);
  return { body, headings };
}

export async function readLayout(name) {
  return readFile(join(paths.root, 'src', 'layout', name), 'utf8');
}
