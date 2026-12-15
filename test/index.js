// Entry point for `node --test test/`. Node 22+ treats a directory argument as a module path, so this file
// loads every *.test.mjs in one process (static imports, no top-level await). Keep the list in sync: the check below fails when it is not.
import './adapters.test.mjs';
import './browser-bundle.test.mjs';
import './cli.test.mjs';
import './core-hygiene.test.mjs';
import './criteria.test.mjs';
import './detect.test.mjs';
import './detect-formats.test.mjs';
import './dev-server.test.mjs';
import './dedupe.test.mjs';
import './docs.test.mjs';
import './file-source.test.mjs';
import './fit.test.mjs';
import './funding.test.mjs';
import './gates.test.mjs';
import './gemini.test.mjs';
import './handler.test.mjs';
import './hygiene.test.mjs';
import './init.test.mjs';
import './jd-writer.test.mjs';
import './md-to-docx.test.mjs';
import './mock.test.mjs';
import './parity.test.mjs';
import './planner.test.mjs';
import './policy.test.mjs';
import './public-lookup.test.mjs';
import './ratelimit.test.mjs';
import './resume-file.test.mjs';
import './resume-store.test.mjs';
import './schemas.test.mjs';
import './tailor.test.mjs';
import './trail.test.mjs';
import './vendor.test.mjs';
import './vercel-json.test.mjs';
import './verify.test.mjs';
import './web-app.test.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

test('test/index.js imports every *.test.mjs file', () => {
  const dir = dirname(fileURLToPath(import.meta.url));
  const src = readFileSync(join(dir, 'index.js'), 'utf8');
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.test.mjs'))) assert.ok(src.includes(`import './${f}';`), `missing import for ${f}`);
});

