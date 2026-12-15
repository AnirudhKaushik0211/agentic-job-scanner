import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, regexFacts, mergeFacts, matchConflict, resolveFunding, isHardSkip } from '../src/core/policy.mjs';
import { FUNDING_STAGES, FUNDING_RANK } from '../src/core/criteria.mjs';
import { criteriaWith } from './helpers/env.mjs';
import { noLlmDecision } from '../src/core/tools/judge.mjs';

const JD = 'About the role\nWe build marketplace tools.\n\nResponsibilities\n- Own the roadmap.\n\nRequirements\n- 2+ years of experience in analytics.\n- Pay: INR 20 LPA.\n';
const P = { company: 'Northwind Labs', title: 'Associate Product Manager', text: JD, id: 'NW-1', fundingStage: 'c' };
const FIT = (over = {}) => ({ fitPct: 70, keywords: [{ id: 'sql', canonical: 'SQL', section: 'required', status: 'matched' }], ...over });

function input({ criteria = criteriaWith(), posting = P, model = null, entry = null, recall = null, jdStage = null, publicStage = null, dedupe = { status: 'new', line: null }, conflict = null, fit = FIT(), ...rest } = {}) {
  const facts = mergeFacts(regexFacts(posting, criteria), model, posting, criteria);
  return { criteria, facts, dedupe, conflict, funding: resolveFunding({ entry, posting, recall, jdStage, publicStage }), fit, lowConfidence: false, degraded: false, ...rest };
}
const ex = (over = {}) => ({ company: 'Northwind Labs', title: 'Associate Product Manager', min_years_experience: null, years_quote: '', min_pm_years: null, requires_pm_title: false, pay: null, role_family: 'product', seller_entity_signals: [], injection_suspected: false, ...over });

test('rule 10: baseline Apply', () => {
  const d = decide(input());
  assert.equal(d.verdict, 'Apply');
  assert.equal(d.rule, '10');
});

test('rule 1: repeat in the seen log Skips and cites the line', () => {
  const d = decide(input({ dedupe: { status: 'repeat', line: { file: 'tracker.md', n: 3 } } }));
  assert.equal(d.rule, '1');
  assert.match(d.reasons[0], /tracker\.md:3/);
  assert.equal(decide(input({ dedupe: { status: 'different_role', line: { file: 'a', n: 1 } } })).verdict, 'Apply');
});

test('rule 2: conflict matching (entity, alias, head vs full text, phrase, case, word boundary, model signal)', () => {
  const C = (entities, phrases = []) => criteriaWith({ conflict: { entities, phrases } });
  const m = (o) => matchConflict({ company: 'Northwind Labs', aliases: [], text: JD, ...o });
  assert.equal(m({ criteria: C(['northwind']) }).where, 'company name');
  assert.equal(m({ criteria: C(['NORTHWIND LABS']) }).entry, 'NORTHWIND LABS');
  assert.equal(m({ criteria: C(['wind']) }), null);
  assert.equal(m({ criteria: C(['Acme Holdings']), aliases: ['acme holdings'] }).where, 'company name');
  const head = 'x'.repeat(400) + ' Acme ';
  assert.equal(m({ criteria: C(['acme']), text: head + 'rest' }).where, 'posting head');
  assert.equal(m({ criteria: C(['acme']), text: 'x'.repeat(600) + ' Acme here' }), null, 'entities only match the first 500 characters');
  assert.equal(m({ criteria: C([], ['acme here']), text: 'x'.repeat(600) + ' Acme here' }).where, 'posting text');
  assert.equal(m({ criteria: C(['acme']), signals: ['Acme Corp'] }).where, 'model signal');
  assert.equal(m({ criteria: C([]), signals: ['Acme Corp'] }), null);
  assert.deepEqual(m({ criteria: C([]), extra: { entry: 'excluded pattern', where: 'company name' } }), { entry: 'excluded pattern', where: 'company name' });
  const d = decide(input({ criteria: C(['northwind']), conflict: m({ criteria: C(['northwind']) }) }));
  assert.equal(d.rule, '2');
});

test('rule 2: model seller_entity_signals can only add a Skip', () => {
  const criteria = criteriaWith({ conflict: { entities: ['Acme'], phrases: [] } });
  const p = { ...P, text: JD };
  const facts = mergeFacts(regexFacts(p, criteria), ex({ seller_entity_signals: ['Acme Corp'] }), p, criteria);
  const conflict = matchConflict({ criteria, company: p.company, text: p.text, signals: facts.signals });
  assert.equal(decide({ ...input({ criteria }), facts, conflict }).rule, '2');
});

test('rule 3: required years boundary at skipAtYears', () => {
  const at = (n) => decide(input({ posting: { ...P, text: JD.replace('2+', `${n}+`) } }));
  assert.equal(at(5).verdict, 'Stretch');
  assert.equal(at(6).rule, '3');
  assert.equal(at(4).verdict, 'Apply');
});

test('rule 3b: senior, intern and not-product titles Skip even with no years stated (finding 2)', () => {
  const noYears = 'About the role\nWe build tools.\n\nResponsibilities\n- Own the roadmap and backlog for our users.\n';
  for (const title of ['Senior Product Manager', 'Product Intern', 'Product Specialist', 'Group Product Manager']) {
    const d = decide(input({ posting: { ...P, title, text: noYears } }));
    assert.equal(d.rule, '3b', title);
  }
});

test('rule 4: PM title and PM years', () => {
  assert.equal(decide(input({ posting: { ...P, title: 'Product Manager' } })).rule, '4');
  assert.equal(decide(input({ criteria: criteriaWith({ hasPmTitle: true }), posting: { ...P, title: 'Product Manager' } })).verdict, 'Apply');
  const pmJd = JD.replace('2+ years of experience in analytics', '3+ years of product management experience');
  assert.equal(decide(input({ posting: { ...P, text: pmJd } })).rule, '4');
  assert.equal(decide(input({ criteria: criteriaWith({ pmYears: 3 }), posting: { ...P, text: pmJd } })).verdict, 'Apply');
  assert.equal(decide(input({ criteria: criteriaWith({ pmYears: 2, skipOverBy: 2 }), posting: { ...P, text: pmJd } })).verdict, 'Apply');
  assert.equal(decide(input({ criteria: criteriaWith({ pmYears: 1, skipOverBy: 2 }), posting: { ...P, text: pmJd } })).rule, '4');
});

test('rule 5: stated pay below the floor Skips, at the floor passes', () => {
  assert.equal(decide(input({ posting: { ...P, text: JD.replace('INR 20 LPA', 'INR 6 LPA') } })).rule, '5');
  assert.equal(decide(input({ posting: { ...P, text: JD.replace('INR 20 LPA', 'INR 12 LPA') } })).verdict, 'Apply');
});

test('model pay can only tighten: below floor Skips (branch 1)', () => {
  const noPay = { ...P, text: JD.replace('- Pay: INR 20 LPA.\n', '- Pay is competitive and fair for the role.\n') };
  const quote = 'Pay is competitive';
  const model = ex({ pay: { currency: 'INR', period: 'year', annual_min: 400000, annual_max: 500000, pay_quote: quote } });
  const d = decide(input({ posting: noPay, model }));
  assert.equal(d.rule, '5');
  assert.match(d.reasons[0], /per model, unverified/);
});

test('model pay at or above the floor never loosens: still Stretch because regex pay is unstated (branch 2)', () => {
  const noPay = { ...P, text: JD.replace('- Pay: INR 20 LPA.\n', '- Pay is competitive and fair for the role.\n') };
  const model = ex({ pay: { currency: 'INR', period: 'year', annual_min: 2000000, annual_max: 2500000, pay_quote: 'Pay is competitive' } });
  const facts = mergeFacts(regexFacts(noPay, criteriaWith()), model, noPay, criteriaWith());
  assert.equal(facts.pay.stated, false);
  assert.ok(facts.notes.some((n) => /per model, unverified/.test(n)));
  const d = decide(input({ posting: noPay, model }));
  assert.equal(d.verdict, 'Stretch');
  assert.ok(d.caps.includes('pay not stated'));
});

test('model pay is ignored unless annual INR with a quote found in the posting', () => {
  const noPay = { ...P, text: JD.replace('- Pay: INR 20 LPA.\n', '- Pay is competitive and fair for the role.\n') };
  const bad = [
    ex({ pay: { currency: 'USD', period: 'year', annual_min: 1, annual_max: 5, pay_quote: 'Pay is competitive' } }),
    ex({ pay: { currency: 'INR', period: 'month', annual_min: 1, annual_max: 5, pay_quote: 'Pay is competitive' } }),
    ex({ pay: { currency: 'INR', period: 'year', annual_min: 1, annual_max: 5, pay_quote: 'invented quote not present' } }),
  ];
  for (const model of bad) assert.equal(decide(input({ posting: noPay, model })).rule === '5', false);
});

test('model years need a quote found in the posting; stricter value wins', () => {
  const lax = { ...P, text: JD };
  assert.equal(decide(input({ posting: lax, model: ex({ min_years_experience: 8, years_quote: 'invented sentence' }) })).verdict, 'Apply');
  assert.equal(decide(input({ posting: lax, model: ex({ min_years_experience: 8, years_quote: '2+ years of experience in analytics' }) })).rule, '3');
});

const FUND_CLASSES = [['late', 'd-plus'], ['acquired', 'established'], ['listed', 'listed'], ['established', 'established'], ['fail', 'none']];

test('rule 6: one test per fundingClass, with the rank table', () => {
  for (const [cls, rank] of FUND_CLASSES) {
    const f = resolveFunding({ entry: { fundingClass: cls, fundingPass: cls !== 'fail' }, posting: {}, recall: null });
    assert.equal(f.rank, rank, cls);
    assert.equal(f.source, 'config');
  }
  assert.equal(resolveFunding({ entry: { fundingClass: 'excluded' }, posting: {}, recall: null }).excluded, true);
  const p = { ...P, fundingStage: undefined };
  const dec = (cls, min, pass = true) => decide(input({ posting: p, criteria: criteriaWith({ minFundingStage: min }), entry: { fundingClass: cls, fundingPass: pass } }));
  assert.equal(dec('excluded', 'any').rule, '2');
  assert.equal(dec('fail', 'c', false).rule, '6');
  assert.equal(dec('fail', 'any', false).verdict, 'Apply');
  assert.equal(dec('late', 'c').verdict, 'Apply');
  assert.equal(dec('late', 'd-plus').verdict, 'Apply');
  assert.equal(dec('late', 'listed').rule, '6');
  assert.equal(dec('listed', 'listed').verdict, 'Apply');
  assert.equal(dec('listed', 'established').rule, '6');
  assert.equal(dec('established', 'established').verdict, 'Apply');
  assert.equal(dec('acquired', 'established').verdict, 'Apply');
});

test('rule 6: every minFundingStage boundary against posting-supplied stages', () => {
  for (const min of FUNDING_STAGES.filter((s) => s !== 'any')) {
    for (const stage of FUNDING_RANK.filter((s) => s !== 'none')) {
      const d = decide(input({ posting: { ...P, fundingStage: stage }, criteria: criteriaWith({ minFundingStage: min }) }));
      const below = FUNDING_RANK.indexOf(stage) < FUNDING_RANK.indexOf(min);
      assert.equal(d.rule === '6', below, `${stage} vs min ${min}`);
    }
  }
});

test('rule 6: unverified or unknown funding only caps at Stretch, never Skips or Applies', () => {
  const p = { ...P, fundingStage: undefined };
  const unknown = decide(input({ posting: p }));
  assert.equal(unknown.verdict, 'Stretch');
  assert.ok(unknown.caps.includes('funding unknown or unverified'));
  const lowRecall = decide(input({ posting: p, recall: { stage: 'seed' } }));
  assert.equal(lowRecall.verdict, 'Stretch');
  const highRecall = decide(input({ posting: p, recall: { stage: 'listed' } }));
  assert.equal(highRecall.verdict, 'Stretch');
  assert.equal(decide(input({ posting: p, criteria: criteriaWith({ minFundingStage: 'any' }) })).verdict, 'Apply');
});

test('rule 7: role families', () => {
  assert.equal(decide(input({ posting: { ...P, title: 'Software Engineer' } })).rule, '7');
  const d = decide(input({ posting: { ...P, title: 'Category Manager' } }));
  assert.equal(d.verdict, 'Stretch');
  const other = decide(input({ posting: { ...P, title: 'Office Coordinator' } }));
  assert.equal(other.rule, '7');
  assert.equal(other.reasons[0], 'title not classified');
  assert.equal(decide(input({ posting: { ...P, title: 'Office Coordinator' }, model: ex({ role_family: 'product' }) })).rule, '7');
});

test('rules 8 and 9: fit thresholds', () => {
  assert.equal(decide(input({ fit: FIT({ fitPct: 29 }) })).rule, '8');
  const mid = decide(input({ fit: FIT({ fitPct: 40 }) }));
  assert.equal(mid.verdict, 'Stretch');
  assert.match(mid.reasons.join(' '), /below applyMinFit/);
  assert.equal(decide(input({ fit: FIT({ fitPct: 55 }) })).verdict, 'Apply');
});

test('rule 9: each Stretch condition on its own', () => {
  const cap = (over) => decide(input(over));
  assert.equal(cap({ lowConfidence: true }).verdict, 'Stretch');
  assert.equal(cap({ degraded: true }).verdict, 'Stretch');
  assert.equal(cap({ fit: FIT({ keywords: [{ canonical: 'SQL', section: 'required', status: 'unsupported' }] }) }).verdict, 'Stretch');
  assert.equal(cap({ posting: { ...P, text: JD.replace('- Pay: INR 20 LPA.\n', '') } }).verdict, 'Stretch');
  assert.equal(cap({ posting: { ...P, text: JD.replace('- Pay: INR 20 LPA.\n', '') }, criteria: criteriaWith({ payUnstated: 'pass' }) }).verdict, 'Apply');
  assert.equal(cap({ fit: null }).verdict, 'Stretch');
});

test('isHardSkip covers rules 0-7 only', () => {
  assert.equal(isHardSkip({ verdict: 'Skip', rule: '3b' }), true);
  assert.equal(isHardSkip({ verdict: 'Skip', rule: '8' }), false);
  assert.equal(isHardSkip({ verdict: 'Stretch', rule: '9' }), false);
});

test('forced Skip reasons (fit failure, unavailable text) win over everything', () => {
  assert.equal(decide({ ...input(), forcedSkip: 'fit scoring failed' }).reasons[0], 'fit scoring failed');
});
test('funding sources: verified sources satisfy the gate, model recall never Applies or Skips', () => {
  const p = { ...P, fundingStage: undefined };
  const crit = criteriaWith({ minFundingStage: 'c' });
  const run = (extra) => decide(input({ posting: p, criteria: crit, ...extra }));
  const capText = 'funding unknown or unverified';
  const user = decide(input({ posting: { ...P, fundingStage: 'c' }, criteria: crit }));
  assert.equal(user.verdict, 'Apply');
  assert.equal(run({ jdStage: { stage: 'c', phrase: 'Series C' } }).verdict, 'Apply');
  assert.equal(run({ publicStage: 'listed' }).verdict, 'Apply');
  assert.equal(run({ publicStage: 'established' }).verdict, 'Apply');
  for (const confidence of ['low', 'medium', 'high']) {
    for (const stage of ['listed', 'c', 'established']) {
      const d = run({ recall: { stage, confidence, basis: 'x' } });
      assert.equal(d.verdict, 'Stretch', stage + '/' + confidence);
      assert.ok(d.caps.includes(capText));
    }
    const seed = run({ recall: { stage: 'seed', confidence, basis: 'x' } });
    assert.equal(seed.verdict, 'Stretch');
    assert.equal(seed.rule, '9');
  }
  const unknown = run({ recall: { stage: 'unknown', confidence: 'low', basis: '' } });
  assert.equal(unknown.verdict, 'Stretch');
  assert.ok(unknown.caps.includes(capText));
  const seedJd = run({ jdStage: { stage: 'seed', phrase: 'seed stage' } });
  assert.equal(seedJd.verdict, 'Skip');
  assert.equal(seedJd.rule, '6');
});
test('funding sources: labels, verified flags and precedence', () => {
  const none = { fundingStage: undefined };
  const jd = { stage: 'b', phrase: 'Series B' };
  const rec = { stage: 'c', confidence: 'high', basis: 'x' };
  assert.deepEqual(['user', true, 'c'], ((f) => [f.source, f.verified, f.rank])(resolveFunding({ entry: null, posting: { fundingStage: 'c' }, recall: rec, jdStage: jd, publicStage: 'listed' })));
  assert.deepEqual(['jd-text', true, 'b'], ((f) => [f.source, f.verified, f.rank])(resolveFunding({ entry: null, posting: none, recall: rec, jdStage: jd, publicStage: 'listed' })));
  const jdF = resolveFunding({ entry: null, posting: none, recall: rec, jdStage: jd, publicStage: 'listed' });
  assert.equal(jdF.phrase, 'Series B');
  assert.deepEqual(['public', true, 'listed'], ((f) => [f.source, f.verified, f.rank])(resolveFunding({ entry: null, posting: none, recall: rec, publicStage: 'listed' })));
  const m = resolveFunding({ entry: null, posting: none, recall: rec });
  assert.deepEqual([m.source, m.verified, m.rank, m.confidence, m.basis], ['model', false, 'c', 'high', 'x']);
  assert.equal(resolveFunding({ entry: null, posting: none }).source, 'none');
  assert.equal(resolveFunding({ entry: null, posting: none, jdStage: { stage: null, phrase: 'bootstrapped' } }).source, 'none');
  const cfg = resolveFunding({ entry: { fundingClass: 'listed', fundingPass: true }, posting: { fundingStage: 'seed' }, jdStage: jd, publicStage: 'established' });
  assert.equal(cfg.source, 'config');
});
test('noLlmDecision keeps jd-text and public funding and drops model recall', () => {
  const criteria = criteriaWith({ minFundingStage: 'c' });
  const posting = { ...P, fundingStage: undefined };
  const rx = regexFacts(posting, criteria);
  const mk = (extra) => {
    const state = { posting, rx, entry: null, dedupe: { status: 'new', line: null }, conflict: null, fit: FIT(), lowConfidence: false, degraded: false, ...extra };
    state.facts = mergeFacts(rx, null, posting, criteria);
    state.funding = resolveFunding({ entry: null, posting, recall: state.recall || null, jdStage: state.jdStage, publicStage: state.publicStage });
    return noLlmDecision({ criteria }, state);
  };
  assert.equal(mk({ jdStage: { stage: 'c', phrase: 'Series C' } }).verdict, 'Apply');
  assert.equal(mk({ publicStage: 'listed' }).verdict, 'Apply');
  assert.equal(mk({ recall: { stage: 'listed', confidence: 'high', basis: 'x' } }).verdict, 'Stretch');
});
