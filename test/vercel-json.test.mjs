import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './helpers/env.mjs';
import { MAX_DURATION_SEC } from '../web/wire.mjs';
const cfg = JSON.parse(readFileSync(join(ROOT, 'vercel.json'), 'utf8'));
const headersFor = (source) => Object.fromEntries(cfg.headers.filter((h) => h.source === source).flatMap((h) => h.headers.map((x) => [x.key, x.value])));
test('vercel.json sets the CSP and hardening headers from design section 11', () => {
  const h = headersFor('/(.*)');
  assert.equal(h['Content-Security-Policy'], "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' https://generativelanguage.googleapis.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  assert.equal(h['X-Content-Type-Options'], 'nosniff');
  assert.equal(h['Referrer-Policy'], 'no-referrer');
  assert.equal(headersFor('/api/(.*)')['Cache-Control'], 'no-store');
});
test('no CORS header is configured and the CSP has no unsafe sources', () => {
  const all = JSON.stringify(cfg);
  assert.equal(/access-control/i.test(all), false);
  assert.equal(/unsafe-inline|unsafe-eval|\*/.test(headersFor('/(.*)')['Content-Security-Policy']), false);
});
test('maxDuration is 60 and matches the handler deadline formula input', () => {
  assert.equal(cfg.functions['api/screen.mjs'].maxDuration, 60);
  assert.equal(MAX_DURATION_SEC, cfg.functions['api/screen.mjs'].maxDuration);
  assert.equal(cfg.outputDirectory, 'web/public');
});
test('.vercelignore keeps private and test material out of the deployment', () => {
  const ignore = readFileSync(join(ROOT, '.vercelignore'), 'utf8').split(/\r?\n/);
  for (const e of ['config/', 'runs/', 'out/', 'vendor/', 'test/', 'docs/']) assert.ok(ignore.includes(e) || ignore.includes('/' + e), e);
});
