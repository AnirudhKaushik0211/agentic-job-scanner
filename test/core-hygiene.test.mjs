import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './helpers/env.mjs';

const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
const coreFiles = walk(join(ROOT, 'src', 'core'));

test('src/core is isomorphic: no node: imports, process, fs or require(', () => {
  assert.ok(coreFiles.length >= 20);
  for (const f of coreFiles) {
    const src = readFileSync(f, 'utf8');
    assert.equal(/node:/.test(src), false, `${f}: node:`);
    assert.equal(/\bprocess\b/.test(src), false, `${f}: process`);
    assert.equal(/\bfs\b/.test(src), false, `${f}: fs`);
    assert.equal(/\brequire\s*\(/.test(src), false, `${f}: require(`);
    assert.equal(/\bchild_process\b/.test(src), false, `${f}: child_process`);
  }
});

test('network access in src/ is confined to the Gemini provider and the scan adapter', () => {
  for (const f of walk(join(ROOT, 'src')).filter((p) => p.endsWith('.mjs') && !p.includes('vendor'))) {
    const src = readFileSync(f, 'utf8');
    const net = /\bfetch\s*\(|\bhttps?\.request\b|from 'node:https?'/.test(src);
    const allowed = /core[\\/]llm[\\/]gemini\.mjs$/.test(f);
    assert.equal(net && !allowed, false, f);
    assert.equal(/git push|child_process/.test(src), false, f);
  }
});

test('no drive-letter paths or personal data in committed source and samples', () => {
  const files = [...walk(join(ROOT, 'src')).filter((p) => !p.includes('vendor')), ...walk(join(ROOT, 'samples')).filter((p) => !p.endsWith('.docx')), ...walk(join(ROOT, 'test')).filter((p) => p.endsWith('.mjs'))];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    assert.equal(/[A-Za-z]:[\\/](Users|Windows|Program)/.test(src), false, `${f}: drive-letter path`);
    assert.equal(/@(?!example\.)[a-z0-9-]+\.(com|org|net|io)\b/i.test(src.replace(/@types|@param/g, '')), false, `${f}: email-like text`);
  }
});
