import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { existsSync } from 'node:fs';
import chokidar from 'chokidar';
import { paths } from './config.mjs';
import { render } from './build.mjs';

const DEV_SNIPPET =
  '  <script src="/public/dev-live.js" defer></script>\n</body>';

function injectDevClient(html) {
  return html.includes('</body>') ? html.replace('</body>', DEV_SNIPPET) : html;
}

function startDevWatcher(broadcast) {
  const targets = [
    paths.source,
    join(paths.root, 'becut.config.json'),
    join(paths.root, 'src/styles'),
    join(paths.root, 'src/layout'),
    join(paths.root, 'src/markdown-source.mjs'),
    paths.assets,
  ];

  let timer;
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => broadcast({ type: 'reload' }), 180);
  };

  const watcher = chokidar.watch(targets, { ignoreInitial: true });
  watcher.on('all', schedule);
  return watcher;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};

function serveFile(res, file) {
  const type = MIME[extname(file)] ?? 'application/octet-stream';
  return readFile(file).then((bytes) => {
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(bytes);
  });
}

/**
 * The rendered document references absolute paths (/src/styles/*.css,
 * /assets/images/*.jpg), so it must be served over HTTP: a file:// URL would
 * resolve them against the filesystem root.
 */
export function createPreviewServer({ dev = false } = {}) {
  const clients = new Set();
  let watcher;

  const broadcast = (payload) => {
    const chunk = `data: ${JSON.stringify(payload)}\n\n`;
    for (const client of clients) client.write(chunk);
  };

  if (dev) {
    watcher = startDevWatcher(broadcast);
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const pathname = decodeURIComponent(url.pathname);

    try {
      if (dev && pathname === '/__dev/events') {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-store',
          connection: 'keep-alive',
        });
        res.write(': ok\n\n');
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }

      if (pathname === '/' || pathname === '/index.html') {
        let html = await render();
        if (dev) html = injectDevClient(html);
        res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store' });
        res.end(html);
        return;
      }

      const candidate = join(paths.root, pathname);
      if (candidate.startsWith(paths.root) && existsSync(candidate)) {
        await serveFile(res, candidate);
        return;
      }

      // Browsers request this automatically; answering avoids a console 404.
      if (pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }

      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    } catch (error) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(error.stack ?? error.message);
    }
  });

  server.__becutCloseDev = () => {
    watcher?.close();
    for (const client of clients) client.end();
    clients.clear();
  };

  return server;
}

export async function startPreviewServer(port = 4321, options = {}) {
  const server = createPreviewServer(options);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, resolve);
  });
  return { server, port };
}

/** Pick a free port when the default is taken (parallel builds, previous run). */
export async function startPreviewServerOnFreePort(preferred = 4321, options = {}) {
  for (let port = preferred; port < preferred + 20; port += 1) {
    try {
      return await startPreviewServer(port, options);
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
    }
  }
  throw new Error('Aucun port libre trouvé pour la préview.');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { port } = await startPreviewServerOnFreePort(Number(process.env.PORT ?? 4321), { dev: true });
  console.log(`Préview : http://localhost:${port}`);
  console.log('Rechargement auto à la sauvegarde (position de scroll conservée).');
}
