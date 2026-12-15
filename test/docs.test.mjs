import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { dirname, join, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const readme = read('README.md');
const writeup = read('docs/PROJECT-WRITEUP.md');

test('README image and relative links resolve to files', () => {
  const targets = [...readme.matchAll(/!?\[[^\]]*\]\(([^)\s]+)\)/g)].map((m) => m[1]).filter((t) => !/^(https?:|#|mailto:)/.test(t));
  assert.ok(targets.length >= 4);
  for (const t of targets) assert.ok(existsSync(resolve(root, t.split('#')[0])), `broken link: ${t}`);
});

test('docs/img is small and holds only images', () => {
  const dir = join(root, 'docs/img');
  const files = readdirSync(dir);
  assert.ok(files.length >= 3);
  let total = 0;
  for (const f of files) {
    assert.ok(['.jpg', '.jpeg', '.png'].includes(extname(f).toLowerCase()), `not an image: ${f}`);
    total += statSync(join(dir, f)).size;
  }
  assert.ok(total < 614400, `docs/img is ${total} bytes`);
});

test('README keeps the verbatim privacy notice and the upload sentence', () => {
  const html = read('web/public/index.html');
  const notice = /In modes \(a\) and \(b\), the job text[^<]*?Mode \(c\) sends nothing\./.exec(html);
  assert.ok(notice, 'notice not found in index.html');
  assert.ok(readme.includes(notice[0].replace(/&#39;|&apos;/g, "'")), 'README privacy notice differs from the page');
  assert.ok(readme.includes('Parsed in your browser. The file is not uploaded.'));
});

test('README and write-up are free of private paths, emails and non-inclusive terms', () => {
  for (const [name, text] of [['README.md', readme], ['PROJECT-WRITEUP.md', writeup]]) {
    assert.ok(!/(?<![A-Za-z0-9])[A-Za-z]:(?:\\|\/(?!\/))/.test(text), `${name}: drive-letter path`);
    assert.ok(!/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/.test(text), `${name}: email address`);
    assert.ok(!/master|slave|whitelist|blacklist/i.test(text), `${name}: non-inclusive term`);
    assert.ok(!/autonomous AI agent|a screening agent/i.test(text), `: overclaims autonomy`);
  }
});
