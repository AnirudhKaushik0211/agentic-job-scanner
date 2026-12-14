import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanRepo } from '../scripts/check-hygiene.mjs';
import { ROOT } from './helpers/env.mjs';

function tmpRepo(files) {
  const dir = mkdtempSync(join(tmpdir(), 'hyg-'));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
  return dir;
}
const rulesFor = (files) => {
  const dir = tmpRepo(files);
  try {
    return scanRepo(dir).map((f) => f.rule);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
// Built from parts so this file itself carries none of the patterns.
const drive = 'C' + ':' + '\\Users\\someone';
const mail = 'someone' + '@' + 'corp.test';
const gkey = 'AI' + 'za' + 'A'.repeat(35);
const assign = 'GEMINI_API_' + 'KEY=abc123';

test('the repository itself is clean', () => {
  assert.deepEqual(scanRepo(ROOT), []);
});
test('detects drive-letter paths, emails, keys and key assignments', () => {
  assert.ok(rulesFor({ 'README.md': drive }).includes('drive-letter-path'));
  assert.ok(rulesFor({ 'docs/a.md': mail }).includes('email'));
  assert.ok(rulesFor({ 'src/a.mjs': `const k = '${gkey}';` }).includes('google-key'));
  assert.ok(rulesFor({ 'config.example/a.json': assign }).includes('key-assignment'));
});
test('allows example.com emails and https URLs', () => {
  assert.deepEqual(rulesFor({ 'README.md': 'mail a@example.com see https://example.com/x' }), []);
});
test('detects a .docx outside samples/ and allows one inside', () => {
  assert.ok(rulesFor({ 'notes/resume.docx': 'x' }).includes('docx'));
  assert.deepEqual(rulesFor({ 'samples/resume.docx': 'x' }), []);
});
test('detects html sinks, console.* in web/ and api/, child_process, git push and stray fetch', () => {
  assert.ok(rulesFor({ 'web/public/app.js': 'el.innerHTML = x;' }).includes('html-sink'));
  assert.ok(rulesFor({ 'web/public/app.js': 'document.write(x)' }).includes('html-sink'));
  assert.ok(rulesFor({ 'api/screen.mjs': 'console.log(1)' }).includes('console'));
  assert.deepEqual(rulesFor({ 'src/cli/a.mjs': 'console.log(1)' }), []);
  assert.ok(rulesFor({ 'src/a.mjs': "import cp from 'node:child_process';" }).includes('child-process'));
  assert.ok(rulesFor({ 'src/a.mjs': "run('git push');" }).includes('git-push'));
  assert.ok(rulesFor({ 'src/core/a.mjs': 'await fetch(url)' }).includes('fetch'));
  assert.deepEqual(rulesFor({ 'src/core/llm/gemini.mjs': 'await fetch(url)' }), []);
});
test('skips the vendored copy and applies a local denylist', () => {
  assert.deepEqual(rulesFor({ 'src/vendor/fitchecker/a.cjs': `x ${mail}` }), []);
  assert.ok(rulesFor({ 'config/hygiene-denylist.txt': '# c\nSecretTerm\n', 'README.md': 'has secretterm inside' }).includes('denylist'));
});
