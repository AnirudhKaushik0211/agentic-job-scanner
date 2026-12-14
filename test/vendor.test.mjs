import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readFileSync as read } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import * as bundle from '../src/vendor/fitchecker.bundle.mjs';
import { ROOT, samplePostings, resumeText } from './helpers/env.mjs';
import { classifyLevel } from '../src/core/gates.mjs';
import { DEFAULT_CRITERIA } from '../src/core/criteria.mjs';
import { buildBundle } from '../scripts/vendor-sync.mjs';

const DIR = join(ROOT, 'src', 'vendor', 'fitchecker');
const require = createRequire(import.meta.url);

test('vendored files match the SHA-256 recorded in VENDOR.md', () => {
  const md = readFileSync(join(DIR, 'VENDOR.md'), 'utf8');
  const rows = [...md.matchAll(/\| `([^`]+)` \| `([0-9a-f]{64})` \|/g)];
  assert.ok(rows.length >= 11);
  for (const [, file, hash] of rows) {
    assert.equal(createHash('sha256').update(readFileSync(join(DIR, file))).digest('hex'), hash, file);
  }
  assert.match(md, /e037176e24d8054d8d6623fd620a08c7c173e835/);
});

test('the committed bundle equals a fresh generation from the vendored files', () => {
  const fresh = buildBundle((f) => read(join(DIR, f)));
  assert.equal(readFileSync(join(ROOT, 'src', 'vendor', 'fitchecker.bundle.mjs'), 'utf8'), fresh);
});

test('bundle parity: bundle output equals direct require of the vendored CJS files', () => {
  const jdM = require('../src/vendor/fitchecker/lib/jd.cjs');
  const kwM = require('../src/vendor/fitchecker/lib/keywords.cjs');
  const rlM = require('../src/vendor/fitchecker/lib/rules.cjs');
  const scM = require('../src/vendor/fitchecker/lib/scoring.cjs');
  const rules = JSON.parse(readFileSync(join(DIR, 'defaults', 'rules.json'), 'utf8'));
  const taxonomy = JSON.parse(readFileSync(join(DIR, 'defaults', 'keywords.json'), 'utf8')).keywords;
  const profile = { totalYears: 3, hasPmTitle: false, education: [], certifications: [], tools: {}, domains: {}, evidence: [], forbiddenClaims: [], location: '', locationAliases: [], languages: [] };
  const btax = structuredClone(bundle.defaults.keywords).keywords;
  for (const p of samplePostings) {
    const lv = classifyLevel(p.text, p.title, DEFAULT_CRITERIA);
    const level = { class: lv.class, minYears: lv.minYears, phrases: [], titleSeniorWord: null, why: lv.why };
    const run = (m) => {
      const jd = m.parseJd({ text: p.text, company: p.company, title: p.title }, rules);
      const recs = m.extractKeywords(jd, m.tax);
      const kws = recs.map((k) => ({ ...k, status: m.classify(k, resumeText) }));
      const gates = m.evaluateGates(jd, profile, rules, level);
      const fit = m.computeFit({ gates, keywords: kws, direction: m.detectDirection(jd, rules), level, redFlags: m.detectRedFlags(jd, rules), profile }, rules);
      return { score: fit.score, statuses: kws.map((k) => `${k.id}:${k.status}`), breakdown: fit.breakdown };
    };
    const direct = run({ parseJd: jdM.parseJd, extractKeywords: kwM.extractKeywords, classify: kwM.classifyKeyword, evaluateGates: rlM.evaluateGates, computeFit: scM.computeFit, detectDirection: rlM.detectDirection, detectRedFlags: rlM.detectRedFlags, tax: taxonomy });
    const viaBundle = run({ parseJd: bundle.parseJd, extractKeywords: bundle.extractKeywords, classify: bundle.classifyKeyword, evaluateGates: bundle.evaluateGates, computeFit: bundle.computeFit, detectDirection: bundle.detectDirection, detectRedFlags: bundle.detectRedFlags, tax: btax });
    assert.deepEqual(viaBundle, direct, p.company);
  }
});

test('bundle never touches its fs/path/crypto stubs on the scoring path and imports nothing', async () => {
  const src = readFileSync(join(ROOT, 'src', 'vendor', 'fitchecker.bundle.mjs'), 'utf8');
  assert.equal(/^\s*import\s/m.test(src), false, 'bundle must not import');
  const { scoreFit } = await import('../src/adapters/fit-node.mjs');
  const before = bundle.stubCalls();
  for (const p of samplePostings) scoreFit({ jdText: p.text, title: p.title, company: p.company, resumeText, criteria: DEFAULT_CRITERIA });
  assert.equal(bundle.stubCalls(), before);
  assert.throws(() => bundle._text.sha256('x'), /NOT_AVAILABLE_IN_BUNDLE/);
  assert.ok(bundle.stubCalls() > before, 'stub counter records a blocked call');
});

test('git ignores the root vendor clone but not the committed copy', () => {
  const run = (p) => spawnSync('git', ['-C', ROOT, 'check-ignore', '-q', p]).status;
  assert.equal(run('vendor/resume-jd-fit-checker/lib/rules.cjs'), 0);
  assert.notEqual(run('src/vendor/fitchecker/lib/rules.cjs'), 0);
});
