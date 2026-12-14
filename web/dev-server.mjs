// Local preview server: static files from web/public and POST /api/screen, bound to 127.0.0.1 only.
// Mode (b) stays in mock-fallback here because no key, salt or counter store is wired in.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, join, normalize, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHandler } from './wire.mjs';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8' };
export function startDevServer({ port = 0 } = {}) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/api/screen') {
      const origin = `http://${req.headers.host}`;
      const handle = buildHandler({ ALLOWED_ORIGINS: origin });
      const r = await handle({ method: req.method, headers: req.headers, body: req });
      res.writeHead(r.status, r.headers);
      res.end(r.body);
      return;
    }
    const rel = normalize(decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
    const file = join(ROOT, rel);
    if (!file.startsWith(ROOT + sep)) {
      res.writeHead(403).end();
      return;
    }
    try {
      const data = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'x-content-type-options': 'nosniff' });
      res.end(data);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.argv[2]) || 8787;
  startDevServer({ port }).then((s) => process.stdout.write(`dev server: http://127.0.0.1:${s.address().port}/\n`));
}
