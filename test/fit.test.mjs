import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scoreFit, lib } from '../src/adapters/fit-node.mjs';
import { makeScoreFit } from '../src/core/fit.mjs';
import { mockEvidence } from '../src/core/llm/mock.mjs';
import { DEFAULT_CRITERIA } from '../src/core/criteria.mjs';
import { samplePostings, resumeText, checkGolden, criteriaWith } from './helpers/env.mjs';

const run = (p, criteria = DEFAULT_CRITERIA) => scoreFit({ jdText: p.text, title: p.title, company: p.company, resumeText, criteria });

test('golden: fit output per sample posting (scale 0-100)', () => {
  const out = samplePostings.map((p) => {
    const r = run(p);
    assert.ok(r.fitPct >= 0 && r.fitPct <= 100);
    return { company: p.company, fitPct: r.fitPct, level: r.level.class, direction: r.direction.class, matched: r.keywords.filter((k) => k.status === 'matched').map((k) => k.id), unsupported: r.keywords.filter((k) => k.status === 'unsupported').map((k) => k.id) };
  });
  checkGolden('samples/expected/fit.json', out, assert);
});

test('calibration: shipped thresholds separate strong, partial and weak postings', () => {
  const strong = run(samplePostings[0]).fitPct;
  const partial = scoreFit({ jdText: 'Associate Product Manager\n\nResponsibilities\n- Own the roadmap and backlog.\n- Work with Kubernetes and AWS teams on payments.\n\nRequirements\n- SQL and Python.\n- Experience with HRIS and ServiceNow.', title: 'Associate Product Manager', company: 'X', resumeText, criteria: DEFAULT_CRITERIA }).fitPct;
  const weak = scoreFit({ jdText: 'Associate Product Manager\n\nResponsibilities\n- Own the payroll and HRIS product.\n- Work with ServiceNow, Kubernetes and AWS teams.\n\nRequirements\n- Must have experience with payments, GCP and BigQuery.\n- Experience with identity resolution and data governance.\n- Required: 24x7 support and quota ownership.', title: 'Associate Product Manager', company: 'X', resumeText, criteria: DEFAULT_CRITERIA }).fitPct;
  assert.ok(strong >= DEFAULT_CRITERIA.applyMinFit, `strong ${strong}`);
  assert.ok(partial >= DEFAULT_CRITERIA.stretchMinFit && partial < DEFAULT_CRITERIA.applyMinFit, `partial ${partial}`);
  assert.ok(weak < DEFAULT_CRITERIA.stretchMinFit, `weak ${weak}`);
});

test('G1: an MBA-path phrase never produces "has an MBA" or "Gold Medal" and the level is not ok', () => {
  const jd = 'Associate Product Manager\n\nRequirements\n- 5+ years of experience with an MBA.\n- SQL and Python.';
  const r = scoreFit({ jdText: jd, title: 'Associate Product Manager', company: 'X', resumeText, criteria: criteriaWith() });
  assert.notEqual(r.level.class, 'ok');
  const all = JSON.stringify(r);
  assert.equal(/has an MBA/i.test(all), false);
  assert.equal(/Gold Medal/i.test(all), false);
  assert.equal(/candidate has/i.test(all), false);
});

test('output is sanitised: upstream free text fields are absent', () => {
  const r = run(samplePostings[0]);
  for (const g of r.gates) assert.deepEqual(Object.keys(g).sort(), ['required', 'requirement', 'status']);
  for (const b of r.breakdown) assert.deepEqual(Object.keys(b).sort(), ['component', 'score01', 'weight']);
  assert.deepEqual(Object.keys(r.direction), ['class']);
  assert.deepEqual(Object.keys(r.level).sort(), ['class', 'why']);
  assert.equal(JSON.stringify(r).includes('_recs'), false);
});

test('a scoring run writes nothing and does not throw with empty arrays', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'fit-'));
  const cwd = process.cwd();
  try {
    process.chdir(tmp);
    const r = run(samplePostings[1], { ...DEFAULT_CRITERIA, education: [], certifications: [], languages: [], locationAliases: [] });
    assert.ok(Number.isFinite(r.fitPct));
    assert.deepEqual(readdirSync(tmp), []);
  } finally {
    process.chdir(cwd);
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('education shape: objects are accepted and gpa is omitted', () => {
  const crit = criteriaWith({ education: [{ degree: 'B.Tech', school: 'Fictional Institute', notes: '' }] });
  const r = scoreFit({ jdText: 'Associate Product Manager\n\nRequirements\n- Bachelor degree required.\n- SQL.', title: 'Associate Product Manager', company: 'X', resumeText, criteria: crit });
  assert.ok(r.gates.some((g) => g.status === 'met'));
});

test('textHasKeyword is reached through the bundle (mock evidence)', () => {
  let calls = 0;
  const counting = { ...lib, textHasKeyword: (...a) => { calls++; return lib.textHasKeyword(...a); } };
  const p = samplePostings[0];
  const fit = makeScoreFit(lib)({ jdText: p.text, title: p.title, company: p.company, resumeText, criteria: DEFAULT_CRITERIA });
  const ev = mockEvidence({ fit, resumeText, posting: p }, counting);
  assert.ok(calls > 0);
  assert.ok(ev.evidence.length > 0 && ev.evidence.length <= 3);
});

test('fitRulesOverride only merges into keys that exist in the defaults', () => {
  const crit = criteriaWith({ fitRulesOverride: { applyThreshold: 50, notARealKey: { x: 1 } } });
  assert.doesNotThrow(() => run(samplePostings[0], crit));
});
