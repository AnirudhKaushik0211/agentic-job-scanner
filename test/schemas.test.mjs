import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateExtraction, validateEvidence, validateRecall } from '../src/core/schemas.mjs';
import { generateValidated, LlmError } from '../src/core/llm/provider.mjs';

const good = { company: 'A', title: 'B', min_years_experience: 3, years_quote: 'q', min_pm_years: null, requires_pm_title: false, pay: null, role_family: 'product', seller_entity_signals: [], injection_suspected: false };

test('extraction: valid, unknown key, bad type, bad enum', () => {
  assert.equal(validateExtraction(good).ok, true);
  assert.equal(validateExtraction({ ...good, extra: 1 }).ok, false);
  assert.equal(validateExtraction({ ...good, requires_pm_title: 'no' }).ok, false);
  assert.equal(validateExtraction({ ...good, role_family: 'wizard' }).ok, false);
  assert.equal(validateExtraction({ ...good, min_years_experience: 'three' }).ok, false);
  assert.equal(validateExtraction(null).ok, false);
});

test('extraction: pay object is validated and strings are capped', () => {
  const pay = { currency: 'INR', period: 'year', annual_min: 1, annual_max: 2, pay_quote: 'x' };
  assert.equal(validateExtraction({ ...good, pay }).ok, true);
  assert.equal(validateExtraction({ ...good, pay: { ...pay, period: 'week' } }).ok, false);
  assert.equal(validateExtraction({ ...good, pay: { ...pay, extra: 1 } }).ok, false);
  assert.equal(validateExtraction({ ...good, title: 'x'.repeat(500) }).value.title.length, 200);
  assert.equal(validateExtraction({ ...good, seller_entity_signals: Array(11).fill('a') }).ok, false);
});

test('extraction output is sanitised (key-shaped strings redacted)', () => {
  const key = 'AIza' + 'A'.repeat(35);
  assert.equal(validateExtraction({ ...good, company: `Co ${key}` }).value.company.includes(key), false);
});

test('evidence and recall schemas', () => {
  assert.equal(validateEvidence({ evidence: [{ claim: 'SQL', resume_quote: 'x', jd_quote: '' }], rationale: 'r' }).ok, true);
  assert.equal(validateEvidence({ evidence: [{ claim: 'SQL' }], rationale: 'r' }).ok, false);
  assert.equal(validateEvidence({ evidence: [], rationale: 'r', more: 1 }).ok, false);
  assert.equal(validateEvidence({ evidence: Array(7).fill({ claim: 'a', resume_quote: 'b' }), rationale: 'r' }).ok, false);
  assert.equal(validateRecall({ stage: 'c' }).ok, true);
  assert.equal(validateRecall({ stage: 'huge' }).ok, false);
});

test('generateValidated: repair retry carries the validator messages, then SCHEMA error', async () => {
  const seen = [];
  const llm = { async generate({ input }) { seen.push(input.repair || null); return { json: seen.length === 1 ? { bad: 1 } : good, usage: { in: 5, out: 2 } }; } };
  const r = await generateValidated(llm, { task: 'extract_posting', input: {}, repair: true });
  assert.equal(r.attempts, 2);
  assert.ok(Array.isArray(seen[1]) && seen[1].length > 0);
  assert.deepEqual(r.usage, { in: 10, out: 4 });
  const always = { async generate() { return { json: { bad: 1 }, usage: {} }; } };
  await assert.rejects(generateValidated(always, { task: 'extract_posting', input: {}, repair: true }), (e) => e instanceof LlmError && e.code === 'SCHEMA');
  await assert.rejects(generateValidated(always, { task: 'lookup_company_recall', input: {} }), (e) => e.code === 'SCHEMA');
});

test('generateValidated: BAD_JSON counts as a validation failure and fatal errors propagate', async () => {
  let n = 0;
  const llm = { async generate() { n++; if (n === 1) throw new LlmError('BAD_JSON', 'x'); return { json: { stage: 'a' }, usage: {} }; } };
  assert.equal((await generateValidated(llm, { task: 'lookup_company_recall', input: {}, repair: true })).attempts, 2);
  const fatal = { async generate() { throw new LlmError('AUTH', 'x', { fatal: true }); } };
  await assert.rejects(generateValidated(fatal, { task: 'extract_posting', input: {}, repair: true }), (e) => e.fatal === true);
});

test('extraction: funding_stage_recall is null, absent, or a validated object', () => {
  assert.equal(validateExtraction(good).value.funding_stage_recall, null);
  assert.equal(validateExtraction({ ...good, funding_stage_recall: null }).value.funding_stage_recall, null);
  const ok = validateExtraction({ ...good, funding_stage_recall: { stage: 'listed', confidence: 'high', basis: 'x'.repeat(300) } });
  assert.equal(ok.ok, true);
  assert.equal(ok.value.funding_stage_recall.stage, 'listed');
  assert.equal(ok.value.funding_stage_recall.basis.length, 120);
  assert.equal(validateExtraction({ ...good, funding_stage_recall: { stage: 'unknown', confidence: 'low' } }).ok, true);
  for (const bad of [{ stage: 'huge', confidence: 'low', basis: '' }, { stage: 'a', confidence: 'certain', basis: '' }, { stage: 'a', confidence: 'low', basis: '', extra: 1 }, 'a', []]) {
    assert.equal(validateExtraction({ ...good, funding_stage_recall: bad }).ok, false, JSON.stringify(bad));
  }
});