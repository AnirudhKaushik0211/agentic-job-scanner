import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { init } from '../src/cli/init.mjs';
import { validate, FUNDING_STAGES } from '../src/core/criteria.mjs';
import { ROOT } from './helpers/env.mjs';

const ex = (f) => JSON.parse(readFileSync(join(ROOT, 'config.example', f), 'utf8'));

test('criteria.example.json validates with no errors and no warnings', () => {
  const r = validate(ex('criteria.example.json'));
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
});
test('criteria.example.json also validates in the web profile', () => {
  assert.deepEqual(validate(ex('criteria.example.json'), { profile: 'web' }).errors, []);
});
test('config.example.json uses only known keys and the privacy flag defaults to false', () => {
  const c = ex('config.example.json');
  const known = ['resume', 'logs', 'scanner', 'workspaceRoot', 'outputRoot', 'provider'];
  assert.deepEqual(Object.keys(c).filter((k) => !known.includes(k)), []);
  assert.equal(c.provider.acknowledgeDataSharing, false);
});
test('companies.example.json covers every fundingClass and valid ats and token values', () => {
  const list = ex('companies.example.json');
  const classes = new Set(list.map((c) => c.fundingClass));
  for (const k of ['fail', 'late', 'acquired', 'listed', 'established', 'excluded']) assert.ok(classes.has(k), k);
  assert.ok(list.some((c) => !c.ats), 'one entry without a supported board');
  for (const c of list.filter((x) => x.ats)) {
    assert.ok(['greenhouse', 'lever', 'ashby', 'smartrecruiters'].includes(c.ats));
    assert.match(c.token, /^[A-Za-z0-9_.-]{1,80}$/);
  }
  assert.ok(FUNDING_STAGES.length > 0);
});
test('init copies the example files and never overwrites', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'init-'));
  try {
    const first = init({ cwd });
    assert.deepEqual(first.created.sort(), ['companies.json', 'config.json', 'criteria.json', 'seen.md']);
    writeFileSync(join(cwd, 'config', 'criteria.json'), '{"experienceYears": 9}');
    const second = init({ cwd });
    assert.deepEqual(second.created, []);
    assert.equal(second.skipped.length, 4);
    assert.equal(readFileSync(join(cwd, 'config', 'criteria.json'), 'utf8'), '{"experienceYears": 9}');
    assert.ok(existsSync(join(cwd, 'config', 'seen.md')));
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
