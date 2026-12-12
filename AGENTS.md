# AGENTS.md

Context for agents working in this repo. Read this before changing anything.

## What this is

A one-document publishing pipeline: a markdown file in Google Drive is the
source of truth for the **Programme d'activité 2027** of the association
« Ça casse pas quatre pattes à un bécut », and this repo turns it into a
print-ready A4 PDF for funders.

Two different people touch the project, which shapes every decision:

- **Content editors** (association members) edit the markdown in Google Drive.
  They do not run this repo and must not need to understand CSS.
- **The developer** (Sebastian) runs the build and owns the styling.

So: the markdown carries no layout hints, and all layout lives in CSS driven by
`becut.config.json`. Never require HTML or classes in the source document.

## Pipeline

```
Drive markdown ──sync──▶ content/source.md
                              │
        assets/images/*.jpg ◀─┤  recompressed, committed to git
                              │
                   HTML + CSS Paged Media (Paged.js)
                              │
                              ▼
                  out/Programme d'activité 2027.pdf
```

The document that lives in Drive contains **absolute GitHub URLs** for images,
not base64. `content/source.md` is byte-identical to the Drive document; the
build rewrites those URLs to `assets/images/...` so rendering needs no network.

## Commands

```bash
npm run sync             # fetch Drive doc, extract/compress images, rewrite doc, push images to GitHub
npm run sync:dry         # same, writes nothing to disk or Drive
npm run seed <file.md>   # bootstrap from a downloaded export (scripts/seed-local.mjs)
npm run publish-images   # commit and push assets/images, verify the public URLs
npm run dev              # live paged preview, http://localhost:4321
npm run build            # HTML then PDF into out/
npm run fonts            # re-download the vendored latin font subsets
```

`npm run dev` renders real A4 pages in the browser. This is the iteration loop
for styling: change CSS, reload, look at actual pages. Do not tune print CSS
without looking at rasterised output.

## File map

| File | Role |
|---|---|
| `becut.config.json` | Everything tunable: Drive file id, image resolution, public URL base, TOC levels, cover labels. |
| `src/sync.mjs` | Download → detect image refs → compress → write manifest → rewrite doc → `publishImages`. |
| `src/publish-images.mjs` | Git commit/push `assets/images`, HEAD check on a sample URL. |
| `src/images.mjs` | Image discovery, compression, naming, manifest, layout rules. |
| `src/markdown-source.mjs` | Google Docs cleanup, cover/body split, heading ids, figures, galleries, TOC HTML. |
| `src/build.mjs` | Cover rendering, template assembly, writing `out/document.html`. |
| `src/pdf.mjs` | Playwright: serve, wait for pagination, print. |
| `src/server.mjs` | Static + render server used by `dev` and `pdf`. |
| `src/drive.mjs` | Optional service-account client (JWT via `node:crypto`, no SDK). |
| `src/styles/tokens.css` | Palette and font families. Change the charte here. |
| `src/styles/print.css` | Named pages, folios, page breaks, tables, galleries. |
| `src/layout/document.html` | Shell: cover section, TOC section, body section. |

## Constraints discovered the hard way

These cost real debugging time. Re-derive them only if something changes.

**The Drive markdown preview cannot load relative image paths.** It renders
`![alt](images/x.jpg)` as the alt text. Absolute URLs work: verified with
`raw.githubusercontent.com`, `lh3.googleusercontent.com`, and a random CDN.
Images hosted in the repo are public by design; the document itself stays
private.

**Google Docs markdown export artefacts** must be cleaned or the PDF shows them
literally: `\* \! \& \+ \- \. \: \=`, `&nbsp;`, and empty `# ` headings. The
escaping list lives in `source.unescape` in the config.

**Drive write access is scoped per file.** The connector can only rewrite files
it created itself; a document created by hand in Drive answers
`appNotAuthorizedToFile` forever. If a write fails that way, create a fresh
document and update `drive.fileId` — do not try to work around it.

**A personal Google account cannot use a service account to create files.** No
storage quota. Service accounts can edit shared files only. Fully autonomous
writes would need an OAuth token for the user's own Google account, which is not
configured: the Drive connector is the write path for now.

**Markdown preview tolerates only modest documents.** The original 19.7 MB /
49.6 MB base64 versions were painful to edit. That is the whole reason images
were externalised; do not reintroduce inline base64.

**GitHub's raw CDN lags after a push.** A newly pushed image can 404 for a
minute. `publish-images` does a `HEAD` check on one file and warns if it is not
yet served; a 404 immediately after a push is not a bug. Re-check before
concluding the images are broken.

**Chromium alone cannot do paged output.** `counter(page)`, `target-counter()`
(TOC page numbers), and named pages all come from Paged.js. The page breaks and
the TOC numbers silently break if that library stops loading.

## Conventions

- **Code and comments in English.** Document content, config values, CSS
  comments aimed at editors, and user-facing log lines stay in **French**.
- Keep the markdown standard-only: no HTML, no classes, no page-break directives.
  Layout decisions belong in `becut.config.json` or CSS.
- Page breaks are declared, never authored: `h2` always starts a page, and
  `document.pageBreakOnHeadings` promotes specific `h3`s to chapters.
- Image geometry comes from the extraction manifest, so figure widths follow
  aspect ratio. Do not hardcode per-image sizes in CSS; add an `images.overrides`
  entry instead.
- Consecutive images in the document are automatically a gallery. A single
  image stays full-width or portrait-narrow.
- `.sheet--body > :first-child { margin-top: 0 }` looks removable but is not:
  Paged.js clones `.sheet--body` into every page, so without it a heading that
  starts a page keeps its own margin and sits ~6mm deep inside the margin box.

## Verification recipe

After any change to layout or images:

```bash
npm run build
rm -f /tmp/pg/*.png && mkdir -p /tmp/pg
pdftoppm -r 90 -png out/Programme d'activité 2027.pdf /tmp/pg/p
```

Then **look at the pages** (`Read` on the PNGs). Automated checks that catch the
usual regressions:

- folio of PDF page N equals N (cover and TOC carry no number), and the TOC's
  printed numbers match the pages they point to
- every `![...](...)` target in `content/source.md` answers 200
- `pdftotext` on the doc contains no `\*`, `&nbsp;`, or literal alt text

On density: a full text page scores ~0.94-0.97. Below that is a photo page,
which is normal. Sparse pages are also normal where intended (cover, TOC, a page
holding one large image). The regression to look for is a **body page whose text
stops a third of the way down** where the source has no break: that is a stray
`break-before`, usually caused by a page rule leaking between named pages.
Density alone cannot tell these apart, so read the pages.

## Known cleanup

- `src/md/plugins.mjs` is dead code, superseded by `src/markdown-source.mjs`.
- `scripts/check-404.mjs` was a one-off debugging helper.
- `npm run dev` watches sources and reloads the browser over SSE; scroll
  position is restored after Paged.js finishes.
- `drive.mjs` is unused unless a service account is configured, which it is not.

## Repository

Public: https://github.com/seballot/becut — public only because the image URLs
must be reachable by Google's preview. Do not commit credentials, `content/`,
or `backups/`.
