import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startDevServer } from '../web/dev-server.mjs';
import { goodBody } from './helpers/web.mjs';
test('dev server binds to 127.0.0.1, serves the page and answers /api/screen with the mock', async () => {
  const server = await startDevServer({ port: 0 });
  try {
    const { address, port } = server.address();
    assert.equal(address, '127.0.0.1');
    const base = `http://127.0.0.1:${port}`;
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Job posting screener/);
    assert.equal((await fetch(`${base}/..%2f..%2fpackage.json`)).status === 200, false);
    const api = await fetch(`${base}/api/screen`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(goodBody()) });
    assert.equal(api.status, 200);
    assert.equal((await api.json()).meta.mode, 'mock-fallback');
    const bad = await fetch(`${base}/api/screen`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://other.example.com' }, body: JSON.stringify(goodBody()) });
    assert.equal(bad.status, 403);
  } finally {
    await new Promise((r) => server.close(r));
  }
});