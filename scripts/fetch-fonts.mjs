import { writeFile, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const out = join(root, 'public', 'fonts');
await mkdir(out, { recursive: true });

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

// Families whose Google CSS returns one variable font per style: they are
// cheaper to ship as a single file with a `font-weight` range.
const families = [
  'family=Fraunces:opsz,wght@9..144,300;9..144,600;9..144,900',
  'family=Source+Serif+4:ital,wght@0,300;0,400;0,600;1,400',
  'family=Raleway:ital,wght@0,300..900;1,300..900',
];

const css = await fetch(`https://fonts.googleapis.com/css2?${families.join('&')}&display=swap`, {
  headers: { 'user-agent': UA },
}).then((r) => r.text());

// Each Google block is `/* subset */` followed by the @font-face rule it applies to.
// Only the plain `latin` subset is kept: it already covers French accents.
const rule = /\/\*\s*([\w-]+)\s*\*\/\s*@font-face\s*\{([^}]*)\}/g;
const keep = [];
const seen = new Set();

for (const [, subset, body] of css.matchAll(rule)) {
  if (subset !== 'latin') continue;

  const family = body.match(/font-family:\s*'([^']+)'/)?.[1];
  const weight = body.match(/font-weight:\s*([\d ]+);/)?.[1] ?? '400';
  const style = body.match(/font-style:\s*(\w+)/)?.[1] ?? 'normal';
  const url = body.match(/url\((https:[^)]+)\)/)?.[1];
  if (!family || !url) continue;

  const variable = weight.includes(' ');
  const slug = family.toLowerCase().replace(/\s+/g, '-');
  // A variable font carries its own weights, so its file name has none.
  const name = variable
    ? `${slug}${style === 'italic' ? '-italic' : ''}.woff2`
    : `${slug}-${weight}${style === 'italic' ? '-italic' : ''}.woff2`;
  if (seen.has(name)) continue;
  seen.add(name);

  const bytes = Buffer.from(await fetch(url, { headers: { 'user-agent': UA } }).then((r) => r.arrayBuffer()));
  await writeFile(join(out, name), bytes);
  keep.push({ family, weight, style, file: name, bytes: bytes.length });
  console.log(`${name} (${(bytes.length / 1024).toFixed(0)} Ko)`);
}

const faceCss = keep
  .map(
    (f) =>
      `@font-face {\n  font-family: "${f.family}";\n  font-style: ${f.style};\n  font-weight: ${f.weight};\n  font-display: block;\n  src: url("/public/fonts/${f.file}") format("woff2");\n}`,
  )
  .join('\n\n');

await writeFile(join(root, 'src', 'styles', 'fonts.css'), `${faceCss}\n`, 'utf8');
console.log(`\n${keep.length} fichier(s) latin -> public/fonts + src/styles/fonts.css`);
