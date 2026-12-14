import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dedupe } from '../src/core/dedupe.mjs';

const L = (text, n = 1, file = 'tracker.md') => ({ file, n, text });
const seen = [
  L('| 3 | 2026-01-10 | Northwind Labs | Associate Product Manager | Applied | https://example.com/jobs/123456 |', 3),
  L('- Tailspin Systems: Product Analyst (Skipped: requires 7+ years)', 4),
];

test('repeat by job id (id longer than 5 characters)', () => {
  const r = dedupe({ name: 'Other Co' }, { id: '123456', title: 'Anything' }, seen);
  assert.equal(r.status, 'repeat');
  assert.deepEqual(r.line, { file: 'tracker.md', n: 3 });
  assert.equal(dedupe({ name: 'Other Co' }, { id: '12345', title: 'Anything' }, seen).status, 'new');
});

test('repeat by same title', () => {
  const r = dedupe({ name: 'Northwind Labs' }, { title: 'Associate Product Manager' }, seen);
  assert.equal(r.status, 'repeat');
  assert.match(r.note, /same title/);
});

test('repeat by same class plus a shared token', () => {
  const r = dedupe({ name: 'Tailspin Systems' }, { title: 'Senior Product Analyst, Growth' }, seen);
  assert.equal(r.status, 'repeat');
  assert.match(r.note, /similar role/);
});

test('different_role: company is in the logs but not for this role', () => {
  const r = dedupe({ name: 'Northwind Labs' }, { title: 'Data Engineer' }, seen);
  assert.equal(r.status, 'different_role');
  assert.notEqual(r.status, 'similar');
});

test('new company, aliases default to empty, alias matching works when given', () => {
  assert.equal(dedupe({ name: 'Contoso' }, { title: 'Associate Product Manager' }, seen).status, 'new');
  assert.equal(dedupe({ name: 'NW Holdings', aliases: ['Northwind Labs'] }, { title: 'Associate Product Manager' }, seen).status, 'repeat');
  assert.equal(dedupe({ name: 'Northwind' }, { title: 'Associate Product Manager' }, seen).status, 'repeat');
});

test('company matching is word-bounded and case-insensitive', () => {
  assert.equal(dedupe({ name: 'wind' }, { title: 'Associate Product Manager' }, seen).status, 'new');
  assert.equal(dedupe({ name: 'NORTHWIND LABS' }, { title: 'Associate Product Manager' }, seen).status, 'repeat');
});

test('notes never carry log line text', () => {
  const r = dedupe({ name: 'Northwind Labs' }, { title: 'Associate Product Manager' }, seen);
  assert.equal(r.note.includes('Applied'), false);
});
