import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { markdownToDocx } from '../scripts/md-to-docx.mjs';
import { parseResumeBytes } from '../web/public/resume-file.js';

const require = createRequire(import.meta.url);
const { docxParagraphsFromBuffer } = require('../src/vendor/fitchecker/lib/docx.cjs');

const MD = [
  '# Title One',
  '',
  'Intro with **bold**, `code` and a [link](https://example.com/page).',
  '',
  '## Section & <Two>',
  '',
  '- first bullet',
  '- second "bullet"',
  '',
  '| Name | Value |',
  '|---|---|',
  '| alpha | 1 < 2 |',
  '| beta | two |',
  '',
  '```',
  'const a = 1 && 2;',
  '```',
  '',
  '### Third',
  '',
  'Last paragraph.',
].join('\n');

test('md-to-docx output reads back with the vendored reader', () => {
  const p = docxParagraphsFromBuffer(markdownToDocx(MD));
  assert.deepEqual(p, [
    'Title One',
    'Intro with bold, code and a link (https://example.com/page).',
    'Section & <Two>',
    'first bullet',
    'second "bullet"',
    'Name', 'Value', 'alpha', '1 < 2', 'beta', 'two',
    'const a = 1 && 2;',
    'Third',
    'Last paragraph.',
  ]);
});

test('md-to-docx output reads back with the browser reader', async () => {
  const r = await parseResumeBytes('doc.docx', new Uint8Array(markdownToDocx(MD)));
  assert.equal(r.ok, true);
  const lines = r.text.split('\n');
  assert.equal(lines[0], 'Title One');
  assert.ok(lines.includes('Section & <Two>'));
  assert.ok(lines.includes('1 < 2'));
  assert.ok(lines.includes('first bullet'));
});

test('md-to-docx marks headings and bullets with styles and numbering', async () => {
  const buf = markdownToDocx(MD);
  const { readZipEntry } = require('../src/vendor/fitchecker/lib/docx.cjs');
  const xml = readZipEntry(buf, 'word/document.xml').toString('utf8');
  assert.match(xml, /w:pStyle w:val="Heading1"/);
  assert.match(xml, /w:pStyle w:val="Heading2"/);
  assert.match(xml, /w:pStyle w:val="Heading3"/);
  assert.match(xml, /<w:numPr>/);
  assert.match(xml, /<w:tbl>/);
  assert.match(xml, /Consolas/);
});
