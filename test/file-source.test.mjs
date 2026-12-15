import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFilePostings, parseFrontMatter, validateEntry, SourceError } from '../src/adapters/file-source.mjs';
import { ROOT } from './helpers/env.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'fs-'));
const text = 'x'.repeat(100);
const entry = (over = {}) => ({ company: 'A', title: 'Associate Product Manager', text, ...over });

test('committed samples load: JSON array and md directory', () => {
  const a = loadFilePostings(join(ROOT, 'samples', 'postings.json'));
  assert.equal(a.rejects.length, 0);
  assert.equal(a.postings.length, 10);
  const b = loadFilePostings(join(ROOT, 'samples', 'postings'));
  assert.equal(b.rejects.length, 0);
  assert.equal(b.postings.length, 2);
  assert.equal(b.postings[0].company.length > 0, true);
});

test('validation: required fields, lengths, url scheme, stage enum', () => {
  assert.equal(validateEntry(entry()).fields.length, 0);
  for (const [bad, field] of [[{ company: '' }, 'company'], [{ title: 'x'.repeat(201) }, 'title'], [{ text: 'short' }, 'text'], [{ text: 'x'.repeat(20001) }, 'text'], [{ url: 'ftp://a' }, 'url'], [{ fundingStage: 'huge' }, 'fundingStage'], [{ id: 5 }, 'id'], [{ payText: 'x'.repeat(201) }, 'payText'], [{ location: 'x'.repeat(121) }, 'location']]) {
    assert.ok(validateEntry(entry(bad)).fields.includes(field), field);
  }
  assert.ok(validateEntry({ ...entry(), surprise: 1 }).fields.includes('surprise'));
  assert.deepEqual(validateEntry(null).fields, ['(entry)']);
});

test('unknown keys reject the entry but the run continues', () => {
  const d = tmp();
  try {
    writeFileSync(join(d, 'in.json'), JSON.stringify([entry(), { ...entry({ company: 'B' }), extra: 1 }, entry({ company: 'C' })]));
    const r = loadFilePostings(join(d, 'in.json'));
    assert.equal(r.postings.length, 2);
    assert.equal(r.rejects.length, 1);
    assert.equal(r.rejects[0].code, 'JD_INVALID');
    assert.deepEqual(r.rejects[0].fields, ['extra']);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('duplicate ids: first kept, warning', () => {
  const d = tmp();
  try {
    writeFileSync(join(d, 'in.json'), JSON.stringify([entry({ id: 'A1' }), entry({ company: 'B', id: 'A1' })]));
    const r = loadFilePostings(join(d, 'in.json'));
    assert.equal(r.postings.length, 1);
    assert.equal(r.warnings.length, 1);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('front matter parser: keys, body, unknown key, missing delimiters', () => {
  const ok = parseFrontMatter(`---\ncompany: A\ntitle: B\nid: 1\n---\n${text}\n`);
  assert.equal(ok.raw.company, 'A');
  assert.equal(ok.raw.text, text);
  assert.deepEqual(ok.bad, []);
  assert.deepEqual(parseFrontMatter(`---\ncompany: A\nbogus: 1\n---\nbody`).bad, ['bogus']);
  assert.ok(parseFrontMatter('company: A').error);
  assert.ok(parseFrontMatter('---\ncompany: A\n').error);
});

test('md directory with a bad file rejects only that file', () => {
  const d = tmp();
  try {
    mkdirSync(join(d, 'p'));
    writeFileSync(join(d, 'p', 'a.md'), `---\ncompany: A\ntitle: Associate Product Manager\n---\n${text}`);
    writeFileSync(join(d, 'p', 'b.md'), `---\ncompany: B\ntitle: T\nnope: 1\n---\n${text}`);
    writeFileSync(join(d, 'p', 'c.md'), 'no front matter');
    writeFileSync(join(d, 'p', 'skip.txt'), 'ignored');
    const r = loadFilePostings(join(d, 'p'));
    assert.equal(r.postings.length, 1);
    assert.equal(r.rejects.length, 2);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('limits and errors: missing path, non-array JSON, invalid JSON, more than 200 entries', () => {
  const d = tmp();
  try {
    assert.throws(() => loadFilePostings(join(d, 'missing.json')), SourceError);
    writeFileSync(join(d, 'obj.json'), '{}');
    assert.throws(() => loadFilePostings(join(d, 'obj.json')), /array/);
    writeFileSync(join(d, 'bad.json'), '{oops');
    assert.throws(() => loadFilePostings(join(d, 'bad.json')), /valid JSON/);
    writeFileSync(join(d, 'big.json'), JSON.stringify(Array(201).fill(entry())));
    assert.throws(() => loadFilePostings(join(d, 'big.json')), /200/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});
