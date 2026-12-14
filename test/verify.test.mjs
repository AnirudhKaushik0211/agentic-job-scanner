import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyEvidence, checkConsistency } from '../src/core/verify.mjs';
import { getTool } from '../src/core/tools/registry.mjs';
import '../src/core/agent.mjs';
import { PREFILTER } from '../src/core/tools/det.mjs';
import { scoreFit } from '../src/adapters/fit-node.mjs';
import { DEFAULT_CRITERIA } from '../src/core/criteria.mjs';
import { makeEnv, posting, resumeText } from './helpers/env.mjs';

const P = posting();
const fit = scoreFit({ jdText: P.text, title: P.title, company: P.company, resumeText, criteria: DEFAULT_CRITERIA });
const good = { claim: 'SQL', resume_quote: 'Python and SQL', jd_quote: 'Use SQL and Python for data analysis.' };

test('check 2: a tampered resume quote is dropped, a verbatim one survives (whitespace/case/quote-insensitive)', () => {
  const v = verifyEvidence({ raw: { evidence: [good, { ...good, resume_quote: 'Python and SQL were never used here' }, { ...good, resume_quote: '  PYTHON   and\nSQL ' }], rationale: 'ok' }, resumeText, jdText: P.text, fit });
  assert.equal(v.ok, true);
  assert.equal(v.evidence.length, 2);
  assert.equal(v.dropped, 1);
});

test('check 2: a JD quote that is not in the posting is blanked, the item stays', () => {
  const v = verifyEvidence({ raw: { evidence: [{ ...good, jd_quote: 'invented posting sentence' }], rationale: 'ok' }, resumeText, jdText: P.text, fit });
  assert.equal(v.evidence[0].jd_quote, '');
});

test('check 3: claims for unsupported or red-flag keywords are dropped and cannot appear in the rationale', () => {
  const v = verifyEvidence({ raw: { evidence: [{ ...good, claim: 'Kubernetes / containers' }], rationale: 'ok' }, resumeText, jdText: P.text, fit: { ...fit, keywords: [...fit.keywords, { id: 'k', canonical: 'Kubernetes / containers', section: 'required', status: 'unsupported' }] } });
  assert.equal(v.evidence.length, 0);
  const r = verifyEvidence({ raw: { evidence: [], rationale: 'Deep containers expertise' }, resumeText, jdText: P.text, fit: { ...fit, keywords: [{ id: 'k', canonical: 'Kubernetes / containers', section: 'required', status: 'unsupported' }] } });
  assert.equal(r.ok, false);
});

test('check 1: a schema-invalid result fails', () => {
  assert.equal(verifyEvidence({ raw: { evidence: 'x' }, resumeText, jdText: P.text, fit }).ok, false);
});

test('check 6: output is sanitised (control characters, key-shaped strings)', () => {
  const key = 'AIza' + 'K'.repeat(35);
  const v = verifyEvidence({ raw: { evidence: [], rationale: `fine\u0007 ${key}` }, resumeText, jdText: P.text, fit });
  assert.equal(v.rationale.includes(key), false);
  assert.equal(/\u0007/.test(v.rationale), false);
});

test('check 4 (pure): reported must equal the recomputed verdict and not exceed the no-model verdict', () => {
  const A = { verdict: 'Apply' };
  const S = { verdict: 'Stretch' };
  assert.equal(checkConsistency({ reported: A, recomputed: A, noLlm: A }).consistent, true);
  assert.equal(checkConsistency({ reported: S, recomputed: S, noLlm: A }).consistent, true);
  assert.equal(checkConsistency({ reported: A, recomputed: A, noLlm: S }).consistent, false);
  assert.equal(checkConsistency({ reported: A, recomputed: S, noLlm: A }).consistent, false);
});

async function stateAfterEvidence(env) {
  const state = { posting: { ...P }, budget: { used: 0, extract: 0, lookup: 0, evidence: 0 }, warnings: [], degraded: false, evidenceTries: 0 };
  for (const name of ['fetch_posting', 'parse_facts_regex']) await getTool(name).run(env, state, {});
  for (const t of PREFILTER) await t.run(env, state, {});
  for (const name of ['extract_posting', 'score_fit', 'build_evidence', 'decide']) await getTool(name).run(env, state, {});
  return state;
}

test('check 4 (tool): a raised verdict is forced back to the no-model verdict and the run is degraded', async () => {
  const env = makeEnv();
  const state = await stateAfterEvidence(env);
  assert.equal(state.decision.verdict, 'Apply');
  // Tamper: the no-model decision would be Stretch because the pay line is removed from regex facts.
  state.rx = { ...state.rx, pay: { stated: false, annualInr: null } };
  state.facts = { ...state.facts, pay: { stated: true, annualInr: 2000000, source: 'model' } };
  const r = await getTool('verify').run(env, state, {});
  assert.equal(r.ok, true);
  assert.equal(r.output.consistent, false);
  assert.equal(state.decision.verdict, 'Stretch');
  assert.equal(state.degraded, true);
  assert.ok(state.decision.reasons.some((x) => /forced to the no-model result/.test(x)));
});

test('check 5: injection phrases add a visible warning and never change the verdict', async () => {
  const env = makeEnv();
  const state = await stateAfterEvidence(env);
  state.facts = { ...state.facts, injection: true };
  const before = state.decision.verdict;
  await getTool('verify').run(env, state, {});
  assert.equal(state.decision.verdict, before);
  assert.ok(state.warnings.some((w) => /prompt-injection/.test(w)));
});
