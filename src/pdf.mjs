import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { existsSync, statSync } from 'node:fs';
import { chromium } from 'playwright';
import { loadConfig, pdfOutputPath } from './config.mjs';
import { startPreviewServerOnFreePort } from './server.mjs';

async function main() {
  const config = await loadConfig();
  const output = pdfOutputPath(config);
  await mkdir(dirname(output), { recursive: true });

  const { server, port } = await startPreviewServerOnFreePort(4321, { dev: false });
  // The bundled Chromium lacks the fonts we vendored only if system ones are
  // missing, so prefer the system binary when it exists.
  const launch = existsSync('/usr/bin/chromium')
    ? { executablePath: '/usr/bin/chromium' }
    : {};

  const browser = await chromium.launch({ ...launch, args: ['--font-render-hinting=none'] });
  const page = await browser.newPage();

  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error(`[page] ${msg.text()}`);
  });
  page.on('pageerror', (error) => console.error(`[page] ${error.message}`));

  await page.goto(`http://localhost:${port}/`, { waitUntil: 'networkidle' });

  // Paged.js paginates asynchronously and signals through a window flag.
  await page.waitForFunction(
    () => window.__becutState === 'rendered' || window.__becutState === 'error',
    null,
    { timeout: 120_000 },
  );

  const state = await page.evaluate(() => window.__becutState);
  if (state !== 'rendered') {
    throw new Error('Paged.js n’a pas terminé la pagination.');
  }

  const pages = await page.evaluate(() => document.querySelectorAll('.pagedjs_page').length);
  await page.emulateMedia({ media: 'print' });

  await page.pdf({
    path: output,
    preferCSSPageSize: true,
    printBackground: true,
    displayHeaderFooter: false,
    tagged: true,
    outline: true,
  });

  await browser.close();
  server.__becutCloseDev?.();
  await new Promise((resolve) => server.close(resolve));

  const size = statSync(output).size / 1024 / 1024;
  console.log(`PDF : ${output}`);
  console.log(`  ${pages} pages, ${size.toFixed(2)} Mo`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
