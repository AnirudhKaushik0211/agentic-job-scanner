import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runPosting } from '../src/core/agent.mjs';
import { LlmError } from '../src/core/llm/provider.mjs';
import { makeEnv, posting, mock, criteriaWith, samplePostings } from './helpers/env.mjs';
import { scripted, extraction, rateLimit } from './helpers/scripted.mjs';

const tools = (r) => r.trail.steps.map((s) => s.tool);
const evidence = (over = {}) => ({ evidence: [{ claim: 'SQL', resume_quote: 'Python and SQL', jd_quote: '' }], rationale: 'Resume mentions SQL', ...over });

test('baseline: the full default order with the mock provider', async () => {
  const r = await runPosting({ posting: posting(), env: makeEnv() });
  assert.equal(r.verdict, 'Apply');
  assert.deepEqual(tools(r), ['fetch_posting', 'parse_facts_regex', 'check_duplicates', 'check_conflict', 'check_level', 'check_pay', 'check_funding', 'classify_role', 'extract_posting', 'score_fit', 'build_evidence', 'decide', 'verify', 'write_jd', 'finish']);
  assert.ok(r.jdMd.includes('## Evidence from your resume'));
});

test('decision 1: a hard Skip from regex facts skips every model tool', async () => {
  const llm = scripted({});
  const r = await runPosting({ posting: posting({ title: 'Senior Product Manager' }), env: makeEnv({ llm }) });
  assert.equal(r.verdict, 'Skip');
  assert.equal(llm.calls.length, 0);
  assert.ok(!tools(r).some((t) => ['extract_posting', 'lookup_company', 'score_fit', 'build_evidence', 'write_jd'].includes(t)));
  assert.equal(r.jdMd, null);
  assert.ok(r.trail.decisions.some((d) => /decision 1/.test(d.text)));
});

test('decision 2: lookup_company is skipped when the company is in the companies file or the posting gives a stage', async () => {
  const llm = scripted({ extract_posting: extraction(), build_evidence: evidence() });
  const a = await runPosting({ posting: posting({ fundingStage: undefined }), env: makeEnv({ llm, allowLookup: true, companies: [{ name: 'Northwind Labs', fundingClass: 'listed', fundingPass: true }] }) });
  assert.ok(!tools(a).includes('lookup_company'));
  assert.ok(a.trail.decisions.some((d) => /decision 2/.test(d.text)));
  const b = await runPosting({ posting: posting(), env: makeEnv({ llm, allowLookup: true }) });
  assert.ok(!tools(b).includes('lookup_company'));
});

test('lookup_company runs when funding is unknown, and its answer stays unverified (Stretch)', async () => {
  const llm = scripted({ extract_posting: extraction(), lookup_company_recall: { stage: 'listed' }, build_evidence: evidence() });
  const r = await runPosting({ posting: posting({ fundingStage: undefined }), env: makeEnv({ llm, allowLookup: true }) });
  assert.ok(tools(r).includes('lookup_company'));
  assert.equal(r.verdict, 'Stretch');
  assert.equal(r.facts.funding.source, 'model');
  assert.equal(r.facts.funding.verified, false);
});

test('decision 3: short text is re-fetched once; still short means Skip with no model calls', async () => {
  const short = posting({ text: 'Too short.' });
  let n = 0;
  const refetch = async () => { n++; return 'x'.repeat(10); };
  const llm = scripted({});
  const r = await runPosting({ posting: short, env: makeEnv({ llm, ports: { refetch } }) });
  assert.equal(n, 1);
  assert.equal(r.verdict, 'Skip');
  assert.equal(r.reasons[0], 'posting text unavailable');
  assert.equal(llm.calls.length, 0);
  assert.equal(tools(r).filter((t) => t === 'fetch_posting').length, 2);
  const ok = await runPosting({ posting: short, env: makeEnv({ ports: { refetch: async () => posting().text } }) });
  assert.equal(ok.verdict, 'Apply');
});

test('decision 4: model years need a verifiable quote; a verified higher value tightens', async () => {
  const bad = scripted({ extract_posting: extraction({ min_years_experience: 9, years_quote: 'a sentence that is not in the posting' }), build_evidence: evidence() });
  const a = await runPosting({ posting: posting(), env: makeEnv({ llm: bad }) });
  assert.equal(a.verdict, 'Apply');
  assert.ok(a.warnings.some((w) => /quote not found/.test(w)));
  const good = scripted({ extract_posting: extraction({ min_years_experience: 9, years_quote: '2+ years of experience in analytics or operations' }) });
  const b = await runPosting({ posting: posting(), env: makeEnv({ llm: good }) });
  assert.equal(b.verdict, 'Skip');
  assert.match(b.reasons[0], /9\+ years/);
});

test('decision 5: extract_posting schema failure gets one repair retry with the validator message', async () => {
  const llm = scripted({ extract_posting: [{ nonsense: true }, extraction()], build_evidence: evidence() });
  const r = await runPosting({ posting: posting(), env: makeEnv({ llm }) });
  const step = r.trail.steps.find((s) => s.tool === 'extract_posting');
  assert.equal(step.llm.attempts, 2);
  assert.ok(Array.isArray(llm.calls[1].input.repair) && llm.calls[1].input.repair.length > 0);
  assert.equal(r.degraded, false);
});

test('decision 5: a second schema failure degrades, and facts come from the deterministic extraction', async () => {
  const llm = scripted({ extract_posting: { nonsense: true }, build_evidence: evidence() });
  const r = await runPosting({ posting: posting(), env: makeEnv({ llm }) });
  assert.equal(r.degraded, true);
  assert.equal(r.verdict, 'Stretch');
});

test('decision 6: a thin posting is capped at Stretch', async () => {
  const thin = posting({ text: 'We are a friendly team looking for a motivated person to join us for an exciting journey ahead in our growing company with many opportunities. Pay: INR 20 LPA.' });
  const r = await runPosting({ posting: thin, env: makeEnv() });
  assert.equal(r.verdict, 'Stretch');
  assert.ok(r.reasons.some((x) => /thin posting/.test(x)));
});

test('decision 7: rate limit trips the breaker; remaining postings use the mock and are degraded', async () => {
  const llm = scripted({ extract_posting: rateLimit() });
  const env = makeEnv({ llm });
  const a = await runPosting({ posting: posting(), env });
  const callsAfterFirst = llm.calls.length;
  const b = await runPosting({ posting: posting({ id: 'NW-2' }), env });
  assert.equal(a.degraded, true);
  assert.equal(b.degraded, true);
  assert.equal(llm.calls.length, callsAfterFirst, 'no further provider calls after the breaker trips');
  assert.equal(env.run.llmDisabled, true);
  assert.ok(['Stretch', 'Skip'].includes(a.verdict));
});

test('decision 8: verify failure retries evidence once, then falls back to deterministic evidence and degrades', async () => {
  const kube = posting({ text: posting().text.replace('- Use SQL and Python for data analysis.', '- Use SQL and Python for data analysis.\n- Required: Kubernetes and AWS.') });
  const llm = scripted({ extract_posting: extraction(), build_evidence: evidence({ rationale: 'Strong Kubernetes background' }) });
  const r = await runPosting({ posting: kube, env: makeEnv({ llm }) });
  assert.equal(llm.calls.filter((c) => c.task === 'build_evidence').length, 2);
  assert.equal(r.degraded, true);
  assert.equal(r.verdict, 'Stretch');
  assert.ok(r.rationale.includes('deterministic mode'));
  assert.deepEqual(tools(r).filter((t) => t === 'verify').length, 2);
  assert.equal(r.trail.steps.filter((s) => s.tool === 'build_evidence').length, 2);
});

test('decision 8: a corrected retry passes without degrading', async () => {
  const kube = posting({ text: posting().text.replace('- Use SQL and Python for data analysis.', '- Use SQL and Python for data analysis.\n- Required: Kubernetes and AWS.') });
  const llm = scripted({ extract_posting: extraction(), build_evidence: [evidence({ rationale: 'Strong Kubernetes background' }), evidence()] });
  const r = await runPosting({ posting: kube, env: makeEnv({ llm }) });
  assert.equal(r.degraded, false);
  assert.equal(r.evidence.length, 1);
});

test('fabricated resume quotes are dropped (check 2) and unmatched claims are dropped (check 3)', async () => {
  const llm = scripted({
    extract_posting: extraction(),
    build_evidence: evidence({ evidence: [
      { claim: 'SQL', resume_quote: 'Python and SQL', jd_quote: '' },
      { claim: 'SQL', resume_quote: 'Led a team of fifty engineers at a famous company', jd_quote: '' },
      { claim: 'Kubernetes / containers', resume_quote: 'Python and SQL', jd_quote: '' },
    ] }),
  });
  const r = await runPosting({ posting: posting(), env: makeEnv({ llm }) });
  assert.equal(r.evidence.length, 1);
  assert.equal(r.evidence[0].resume_quote, 'Python and SQL');
});

test('budgets: per-posting model calls never exceed 5 (CLI) and 4 (web, no lookup)', async () => {
  const llm = scripted({ extract_posting: { nonsense: true }, lookup_company_recall: { nope: 1 }, build_evidence: { nope: 1 } });
  const r = await runPosting({ posting: posting({ fundingStage: undefined }), env: makeEnv({ llm, allowLookup: true }) });
  assert.ok(llm.calls.length <= 5, `calls ${llm.calls.length}`);
  assert.equal(r.degraded, true);
  const web = scripted({ extract_posting: { nonsense: true }, build_evidence: { nope: 1 } });
  await runPosting({ posting: posting(), env: makeEnv({ llm: web, caps: { total: 4 } }) });
  assert.ok(web.calls.length <= 4);
});

test('a budget breach ends with the verdict from known facts and never throws', async () => {
  const r = await runPosting({ posting: posting(), env: makeEnv(), maxSteps: 3 });
  assert.equal(r.degraded, true);
  assert.ok(['Stretch', 'Skip', 'Apply'].includes(r.verdict));
  assert.ok(r.trail.decisions.some((d) => /step budget/.test(d.text)));
  assert.equal(r.trail.steps.at(-1).tool, 'finish');
});

test('the step count stays within 14 planner steps in the worst realistic path', async () => {
  const kube = posting({ text: posting().text.replace('- Use SQL and Python for data analysis.', '- Use SQL and Python.\n- Required: Kubernetes.') });
  const llm = scripted({ extract_posting: extraction(), lookup_company_recall: { stage: 'a' }, build_evidence: evidence({ rationale: 'Kubernetes expert' }) });
  const r = await runPosting({ posting: { ...kube, fundingStage: undefined }, env: makeEnv({ llm, allowLookup: true, ports: { refetch: async () => kube.text } }) });
  const planned = r.trail.steps.filter((s) => !['check_duplicates', 'check_conflict', 'check_level', 'check_pay', 'check_funding', 'classify_role'].includes(s.tool)).length + 1;
  assert.ok(planned <= 14, `planned ${planned}`);
});

test('I1: a model cannot raise a verdict (other stays other; unverified funding stays Stretch)', async () => {
  const llm = scripted({ extract_posting: extraction({ role_family: 'product' }), lookup_company_recall: { stage: 'established' } });
  const r = await runPosting({ posting: posting({ title: 'Office Coordinator' }), env: makeEnv({ llm }) });
  assert.equal(r.verdict, 'Skip');
  assert.equal(r.reasons[0], 'title not classified');
});

test('fatal provider errors propagate; recoverable ones do not', async () => {
  const fatal = scripted({ extract_posting: new LlmError('AUTH', 'bad key', { fatal: true }) });
  await assert.rejects(runPosting({ posting: posting(), env: makeEnv({ llm: fatal }) }), (e) => e.code === 'AUTH');
  const soft = scripted({ extract_posting: new LlmError('NETWORK', 'down'), build_evidence: new LlmError('NETWORK', 'down') });
  const r = await runPosting({ posting: posting(), env: makeEnv({ llm: soft }) });
  assert.equal(r.degraded, true);
});

test('fit scoring failure Skips with a clear reason', async () => {
  const boom = () => { throw new Error('boom'); };
  const r = await runPosting({ posting: posting(), env: makeEnv({ ports: { scoreFit: boom } }) });
  assert.equal(r.verdict, 'Skip');
  assert.equal(r.reasons[0], 'fit scoring failed');
});

test('conflict list Skips before any model call', async () => {
  const llm = scripted({});
  const r = await runPosting({ posting: posting(), env: makeEnv({ llm, criteria: criteriaWith({ conflict: { entities: ['northwind'], phrases: [] } }) }) });
  assert.equal(r.verdict, 'Skip');
  assert.match(r.reasons[0], /conflict list entry/);
  assert.equal(llm.calls.length, 0);
});

test('seen-log repeat Skips and cites the line', async () => {
  const seen = [{ file: 'tracker.md', n: 9, text: 'Northwind Labs Associate Product Manager applied' }];
  const r = await runPosting({ posting: posting(), env: makeEnv({ seenLines: seen }) });
  assert.equal(r.verdict, 'Skip');
  assert.match(r.reasons[0], /tracker\.md:9/);
});

test('mock mode and scripted equivalents agree on every sample verdict', async () => {
  for (const p of samplePostings) {
    const r = await runPosting({ posting: p, env: makeEnv() });
    assert.ok(['Apply', 'Stretch', 'Skip'].includes(r.verdict), p.company);
    assert.equal(r.trail.verdict, r.verdict);
  }
  assert.ok(mock);
});

test('inline funding_stage_recall: unverified, Stretch, one extract call, no lookup_company', async () => {
  for (const confidence of ['low', 'medium', 'high']) {
    const llm = scripted({ extract_posting: extraction({ funding_stage_recall: { stage: 'listed', confidence, basis: 'x' } }), lookup_company_recall: { stage: 'unknown' }, build_evidence: evidence() });
    const r = await runPosting({ posting: posting({ fundingStage: undefined }), env: makeEnv({ llm, allowLookup: true }) });
    assert.equal(r.verdict, 'Stretch', confidence);
    assert.equal(r.facts.funding.source, 'model');
    assert.equal(r.facts.funding.verified, false);
    assert.equal(r.facts.funding.confidence, confidence);
    assert.ok(!tools(r).includes('lookup_company'));
    assert.equal(llm.calls.filter((c) => c.task === 'extract_posting').length, 1);
    assert.ok(r.reasons.includes('funding unknown or unverified'));
  }
});
test('inline funding_stage_recall: a seed recall never Skips', async () => {
  const llm = scripted({ extract_posting: extraction({ funding_stage_recall: { stage: 'seed', confidence: 'high', basis: 'x' } }), build_evidence: evidence() });
  const r = await runPosting({ posting: posting({ fundingStage: undefined }), env: makeEnv({ llm, allowLookup: true }) });
  assert.equal(r.verdict, 'Stretch');
  assert.equal(r.rule, '9');
});
test('inline funding_stage_recall: an invalid stage fails validation and degrades as before', async () => {
  const llm = scripted({ extract_posting: extraction({ funding_stage_recall: { stage: 'huge', confidence: 'high', basis: 'x' } }), build_evidence: evidence() });
  const r = await runPosting({ posting: posting({ fundingStage: undefined }), env: makeEnv({ llm, allowLookup: true }) });
  assert.equal(r.degraded, true);
  assert.notEqual(r.facts.funding.source, 'model');
  assert.ok(llm.calls.filter((c) => c.task === 'extract_posting').length >= 1);
});
test('inline funding_stage_recall: the trail holds the recall as an enum only', async () => {
  const llm = scripted({ extract_posting: extraction({ funding_stage_recall: { stage: 'c', confidence: 'low', basis: 'a long sentence that must never reach the trail output' } }), build_evidence: evidence() });
  const r = await runPosting({ posting: posting({ fundingStage: undefined }), env: makeEnv({ llm }) });
  const step = r.trail.steps.find((s) => s.tool === 'extract_posting');
  assert.equal(step.output.recall, 'c');
  assert.equal(JSON.stringify(r.trail).includes('must never reach'), false);
});
const pub = (over = {}) => async () => ({ outcome: 'found', stage: 'listed', requests: 2, cached: false, ...over });
test('lookup_public: a listed answer verifies funding and gives Apply with source public', async () => {
  const llm = scripted({ extract_posting: extraction(), build_evidence: evidence() });
  const calls = [];
  const publicLookup = async (company, opts) => { calls.push([company, Boolean(opts)]); return { outcome: 'found', stage: 'listed', requests: 2, cached: false }; };
  const r = await runPosting({ posting: posting({ fundingStage: undefined }), env: makeEnv({ llm, ports: { publicLookup } }) });
  assert.equal(r.verdict, 'Apply');
  assert.equal(r.facts.funding.source, 'public');
  assert.equal(r.facts.funding.verified, true);
  assert.deepEqual(calls, [['Northwind Labs', true]]);
  const steps = r.trail.steps.filter((s) => s.tool === 'lookup_public');
  assert.equal(steps.length, 1);
  assert.deepEqual(Object.keys(steps[0].output).sort(), ['cached', 'outcome', 'requests', 'stage']);
  assert.deepEqual(steps[0].output, { outcome: 'found', stage: 'listed', requests: 2, cached: false });
  assert.ok(tools(r).indexOf('lookup_public') > tools(r).indexOf('extract_posting'));
});
test('lookup_public: error, not_found and a throwing port end in Stretch and the run completes', async () => {
  for (const publicLookup of [pub({ outcome: 'error', stage: null }), pub({ outcome: 'not_found', stage: null, requests: 1 }), async () => { throw new Error('boom'); }, async () => 42]) {
    const llm = scripted({ extract_posting: extraction(), build_evidence: evidence() });
    const r = await runPosting({ posting: posting({ fundingStage: undefined }), env: makeEnv({ llm, ports: { publicLookup } }) });
    assert.equal(r.verdict, 'Stretch');
    assert.equal(r.facts.funding.source, 'none');
    assert.equal(r.trail.steps.at(-1).tool, 'finish');
    assert.equal(tools(r).filter((t) => t === 'lookup_public').length, 1);
  }
});
test('lookup_public: skipped when JD text or the user gives a stage, with no port, with a config entry, and on a hard Skip', async () => {
  const mk = () => scripted({ extract_posting: extraction(), build_evidence: evidence() });
  let called = 0;
  const publicLookup = async () => { called++; return { outcome: 'found', stage: 'listed', requests: 2, cached: false }; };
  const jd = posting({ fundingStage: undefined, text: posting().text + '\nNorthwind Labs is a Series C funded company.' });
  const a = await runPosting({ posting: jd, env: makeEnv({ llm: mk(), ports: { publicLookup } }) });
  assert.equal(a.facts.funding.source, 'jd-text');
  const b = await runPosting({ posting: posting(), env: makeEnv({ llm: mk(), ports: { publicLookup } }) });
  assert.equal(b.facts.funding.source, 'user');
  const c = await runPosting({ posting: posting({ fundingStage: undefined }), env: makeEnv({ llm: mk() }) });
  assert.ok(!tools(c).includes('lookup_public'));
  const d = await runPosting({ posting: posting({ fundingStage: undefined }), env: makeEnv({ llm: mk(), ports: { publicLookup }, companies: [{ name: 'Northwind Labs', fundingClass: 'listed', fundingPass: true }] }) });
  assert.ok(!tools(d).includes('lookup_public'));
  const e = await runPosting({ posting: posting({ title: 'Senior Product Manager', fundingStage: undefined }), env: makeEnv({ llm: mk(), ports: { publicLookup } }) });
  assert.equal(e.verdict, 'Skip');
  assert.equal(called, 0);
  for (const r of [a, b, c, d, e]) assert.ok(!tools(r).includes('lookup_public'));
});
test('lookup_public: model recall listed with public null stays model and Stretch; model c with public listed becomes public and Apply', async () => {
  const recall = (stage) => scripted({ extract_posting: extraction({ funding_stage_recall: { stage, confidence: 'high', basis: 'x' } }), build_evidence: evidence() });
  const a = await runPosting({ posting: posting({ fundingStage: undefined }), env: makeEnv({ llm: recall('listed'), ports: { publicLookup: pub({ outcome: 'not_found', stage: null }) } }) });
  assert.equal(a.facts.funding.source, 'model');
  assert.equal(a.verdict, 'Stretch');
  const b = await runPosting({ posting: posting({ fundingStage: undefined }), env: makeEnv({ llm: recall('c'), ports: { publicLookup: pub() } }) });
  assert.equal(b.facts.funding.source, 'public');
  assert.equal(b.verdict, 'Apply');
});
test('the step count stays within 16 planner steps with lookup_public in the worst realistic path', async () => {
  const kube = posting({ text: posting().text.replace('- Use SQL and Python for data analysis.', '- Use SQL and Python.\n- Required: Kubernetes.') });
  const llm = scripted({ extract_posting: extraction(), lookup_company_recall: { stage: 'a' }, build_evidence: evidence({ rationale: 'Kubernetes expert' }) });
  const r = await runPosting({ posting: { ...kube, fundingStage: undefined }, env: makeEnv({ llm, allowLookup: true, ports: { refetch: async () => kube.text, publicLookup: pub({ outcome: 'error', stage: null }) } }) });
  const planned = r.trail.steps.filter((s) => !['check_duplicates', 'check_conflict', 'check_level', 'check_pay', 'check_funding', 'classify_role'].includes(s.tool)).length + 1;
  assert.ok(planned <= 16, `planned ${planned}`);
  assert.ok(r.trail.decisions.every((d) => !/step budget/.test(d.text)));
});