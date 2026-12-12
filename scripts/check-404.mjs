import { chromium } from 'playwright';
import { startPreviewServerOnFreePort } from '../src/server.mjs';

const { server, port } = await startPreviewServerOnFreePort(4400);
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium' });
const page = await browser.newPage();

page.on('console', (msg) => console.log(`[console.${msg.type()}]`, msg.text()));
page.on('pageerror', (error) => console.log('[pageerror]', error.message));
page.on('response', (response) => {
  if (response.status() >= 400) console.log(`[${response.status()}]`, response.url());
});
page.on('requestfailed', (request) => {
  console.log('[failed]', request.url(), request.failure()?.errorText);
});

await page.goto(`http://localhost:${port}/`, { waitUntil: 'networkidle' });
await page.waitForFunction(() => window.__becutState !== 'pending', null, { timeout: 60_000 });
console.log('state =', await page.evaluate(() => window.__becutState));
console.log('pages =', await page.evaluate(() => window.__becutPages));

await browser.close();
server.close();
