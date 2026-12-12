import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { existsSync } from 'node:fs';
import { paths } from './config.mjs';
import { render } from './build.mjs';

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
export function createPreviewServer() {
  return createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const pathname = decodeURIComponent(url.pathname);

    try {
      if (pathname === '/' || pathname === '/index.html') {
        const html = await render();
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
}

export async function startPreviewServer(port = 4321) {
  const server = createPreviewServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, resolve);
  });
  return { server, port };
}

/** Pick a free port when the default is taken (parallel builds, previous run). */
export async function startPreviewServerOnFreePort(preferred = 4321) {
  for (let port = preferred; port < preferred + 20; port += 1) {
    try {
      return await startPreviewServer(port);
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
    }
  }
  throw new Error('Aucun port libre trouvé pour la préview.');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { port } = await startPreviewServerOnFreePort(Number(process.env.PORT ?? 4321));
  console.log(`Préview : http://localhost:${port}`);
  console.log('Recharge la page après une modification du markdown ou du CSS.');
}
