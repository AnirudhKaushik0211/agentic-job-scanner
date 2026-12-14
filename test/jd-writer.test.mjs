import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createJdWriter, FOLDER_PREFIX } from '../src/adapters/jd-writer.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'jdw-'));

test('writes agent-<company>-<title>/jd.md for Apply and Stretch', async () => {
  const d = tmp();
  try {
    const w = createJdWriter({ root: join(d, 'out') });
    for (const verdict of ['Apply', 'Stretch']) {
      const r = await w({ posting: { company: `Co ${verdict}`, title: 'Associate Product Manager' }, verdict, md: '# hello' });
      assert.equal(r.written, true);
      assert.ok(r.path.includes(FOLDER_PREFIX));
      assert.equal(readFileSync(r.path, 'utf8'), '# hello');
    }
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('no jd.md for Skip or unknown verdicts (I5)', async () => {
  const d = tmp();
  try {
    const w = createJdWriter({ root: join(d, 'out') });
    for (const verdict of ['Skip', 'error', undefined]) assert.equal((await w({ posting: { company: 'A', title: 'B' }, verdict, md: 'x' })).written, false);
    assert.equal(existsSync(join(d, 'out')), false);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('never overwrites an existing file', async () => {
  const d = tmp();
  try {
    const w = createJdWriter({ root: join(d, 'out') });
    const p = { company: 'A', title: 'B' };
    await w({ posting: p, verdict: 'Apply', md: 'first' });
    const r = await w({ posting: p, verdict: 'Apply', md: 'second' });
    assert.equal(r.written, false);
    assert.equal(r.reason, 'exists');
    assert.equal(readFileSync(r.path, 'utf8'), 'first');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('path-like company and title cannot escape the root', async () => {
  const d = tmp();
  try {
    const root = join(d, 'out');
    const w = createJdWriter({ root });
    const r = await w({ posting: { company: '../../evil', title: '..\\..\\x/../y' }, verdict: 'Apply', md: 'x' });
    assert.equal(r.written, true);
    assert.ok(r.path.startsWith(root));
    assert.deepEqual(readdirSync(d), ['out']);
  } finally { rmSync(d, { recursive: true, force: true }); }
});
