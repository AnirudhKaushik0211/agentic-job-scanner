import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { verifyTailoring, mockTailoring, resumeLines } from '../src/core/tailor.mjs';
import { validateTailoring } from '../src/core/schemas.mjs';
import { runPosting, CAPS } from '../src/core/agent.mjs';
import { LlmError } from '../src/core/llm/provider.mjs';
import { mockEvidence } from '../src/core/llm/mock.mjs';
import { screenPosting, validateScreenInput } from '../src/core/screen.mjs';
import { normQuote } from '../src/core/text.mjs';
import { scoreFit, lib } from '../src/adapters/fit-node.mjs';
import { makeEnv, mock, resumeText, samplePostings, criteriaWith, posting, ROOT } from './helpers/env.mjs';
import { scripted, extraction } from './helpers/scripted.mjs';
import { constClock } from './helpers/web.mjs';
const golden = JSON.parse(readFileSync(join(ROOT, 'samples', 'expected', 'verdicts.json'), 'utf8'));
const idx = (verdict) => samplePostings.findIndex((p) => golden[p.company] === verdict);
const P = samplePostings[0];
const fit = scoreFit({ jdText: P.text, title: P.title, company: P.company, resumeText, criteria: criteriaWith() });
const RL = resumeLines(resumeText);
const REAL = RL[2]; // 'Built a vendor onboarding workflow automation in Python and SQL ...'
const INVENTED = 'Led a Kubernetes platform migration at Initech and earned an AWS certification in 2019';
const raw = (over = {}) => ({ summary: '', summary_quotes: [], lines: [{ resume_quote: REAL, keywords: ['Python', 'SQL'] }], ...over });
const verify = (r) => verifyTailoring({ raw: r, resumeText, fit });
test('an ungrounded quote is dropped by code even when the model returns it', () => {
  const v = verify(raw({ lines: [{ resume_quote: INVENTED, keywords: ['Kubernetes'] }, { resume_quote: REAL, keywords: ['Python'] }] }));
  assert.equal(v.lines.length, 1);
  assert.equal(v.dropped, 1);
  assert.equal(v.lines[0].text, REAL);
  assert.ok(!v.tailoredText.includes('Kubernetes') && !v.tailoredText.includes('Initech'));
});
test('a quote shorter than 15 characters is dropped, a verbatim one is kept with its whole resume line', () => {
  assert.equal(verify(raw({ lines: [{ resume_quote: 'Python', keywords: [] }] })).lines.length, 0);
  const part = REAL.slice(6, 60);
  const v = verify(raw({ lines: [{ resume_quote: part, keywords: [] }] }));
  assert.equal(v.lines[0].text, REAL, 'output is the original line, not the fragment');
  assert.ok(normQuote(resumeText).includes(normQuote(v.lines[0].quote)));
});
test('keywords are kept only when they are matched fit keywords', () => {
  const v = verify(raw({ lines: [{ resume_quote: REAL, keywords: ['Python', 'Kubernetes', 'Communication', 'SQL'] }] }));
  assert.deepEqual(v.lines[0].keywords, ['Python', 'SQL']);
});
test('a summary with lowercase or first-word invented claims is dropped', () => {
  const q = [REAL];
  for (const s of ['Analyst with leadership experience managing large teams.', 'Certified analyst.', 'A decade of experience.', 'Senior analyst.', 'Led the team.']) {
    assert.equal(verify(raw({ summary: s, summary_quotes: q })).summary, '', s);
  }
});
test('a summary with an invented skill, a new number or an unsupported keyword is dropped', () => {
  const q = [REAL];
  assert.equal(verify(raw({ summary: 'Analyst who led Kubernetes migrations.', summary_quotes: q })).summary, '');
  assert.equal(verify(raw({ summary: 'Analyst who cut onboarding time by 90 percent.', summary_quotes: q })).summary, '');
  assert.equal(verify(raw({ summary: 'Analyst with strong communication skills.', summary_quotes: q })).summary, '');
  assert.equal(verify(raw({ summary: 'Analyst who worked at Initech.', summary_quotes: q })).summary, '');
  assert.equal(verify(raw({ summary: 'Analyst with Python and SQL experience.', summary_quotes: [INVENTED] })).summary, '');
  assert.equal(verify(raw({ summary: 'Analyst with Python and SQL experience.', summary_quotes: [] })).summary, '');
  const good = REAL.split(/\s+/).slice(0, 5).join(' ');
  const ok = verify(raw({ summary: `.`, summary_quotes: q }));
  assert.equal(ok.summary, `.`);
  assert.ok(ok.tailoredText.startsWith('Suggested summary'));
});
test('gaps are the unsupported required or responsibility keywords, computed by code', () => {
  const v = verify(raw({ gaps: ['Kubernetes'] }));
  assert.equal(v.ok, false, 'an unknown key invalidates the reply');
  const g = verify(raw()).gaps;
  assert.deepEqual(g, fit.keywords.filter((k) => k.status === 'unsupported' && ['required', 'responsibilities'].includes(k.section)).map((k) => k.canonical));
  assert.ok(g.includes('Communication'));
});
test('tailoredText holds only resume lines, verified ones first', () => {
  const v = verify(raw({ lines: [{ resume_quote: RL[5], keywords: [] }, { resume_quote: INVENTED, keywords: [] }] }));
  const out = v.tailoredText.split('\n');
  assert.equal(out[0], RL[5]);
  assert.deepEqual([...out].sort(), [...RL].sort());
});
test('schema: unknown keys, too many lines and too many keywords are rejected', () => {
  assert.equal(validateTailoring({ ...raw(), extra: 1 }).ok, false);
  assert.equal(validateTailoring(raw({ lines: Array(9).fill({ resume_quote: REAL, keywords: [] }) })).ok, false);
  assert.equal(validateTailoring(raw({ lines: [{ resume_quote: REAL, keywords: ['a', 'b', 'c', 'd', 'e', 'f'] }] })).ok, false);
  assert.equal(validateTailoring(raw({ lines: [{ resume_quote: REAL, extra: 1 }] })).ok, false);
  assert.equal(validateTailoring(null).ok, false);
  assert.equal(validateTailoring(raw()).ok, true);
});
test('mock tailoring is deterministic and ranks lines by matched keywords', () => {
  const a = mockTailoring({ fit, resumeText }, lib);
  assert.deepEqual(a, mockTailoring({ fit, resumeText }, lib));
  assert.equal(a.summary, '');
  assert.ok(a.lines.length > 0 && a.lines.length <= 6);
  const counts = a.lines.map((l) => fit._recs.filter((r) => r.status === 'matched' && lib.textHasKeyword(r.entry, l.resume_quote)).length);
  assert.deepEqual(counts, [...counts].sort((x, y) => y - x));
  assert.ok(counts.every((c) => c > 0));
  assert.ok(a.lines.every((l) => RL.includes(l.resume_quote)));
});
// ---- tool behaviour
const evidence = ({ input }) => mockEvidence({ fit: input.fit, resumeText: input.resumeText, posting: input.posting }, lib);
const llmFor = (over = {}) => scripted({ extract_posting: extraction(), build_evidence: evidence, tailor_resume: raw(), ...over });
async function run(i, { tailor = true, caps = CAPS.web, llm = llmFor() } = {}) {
  const env = makeEnv({ llm, caps, tailor });
  const res = await runPosting({ posting: posting(samplePostings[i]), env });
  return { res, llm };
}
const tailorSteps = (res) => res.trail.steps.filter((s) => s.tool === 'tailor_resume');
test('tailor_resume runs for Apply and Stretch only, and only when env.tailor is on', async () => {
  const apply = idx('Apply');
  const stretch = idx('Stretch');
  const skip = idx('Skip');
  for (const i of [apply, stretch]) {
    const a = await run(i);
    assert.equal(a.res.verdict, golden[samplePostings[i].company]);
    assert.equal(tailorSteps(a.res).length, 1);
    assert.ok(a.res.tailoring.lines.length > 0);
    const off = await run(i, { tailor: false });
    assert.equal(tailorSteps(off.res).length, 0);
    assert.equal(off.res.tailoring, null);
    assert.equal(off.llm.calls.filter((c) => c.task === 'tailor_resume').length, 0);
  }
  const s = await run(skip);
  assert.equal(s.res.verdict, 'Skip');
  assert.equal(tailorSteps(s.res).length, 0);
  assert.equal(s.res.tailoring, null);
  assert.equal(s.llm.calls.filter((c) => c.task === 'tailor_resume').length, 0);
});
test('an invented skill returned by the model never reaches the output', async () => {
  const llm = llmFor({ tailor_resume: raw({ summary: 'Analyst with Kubernetes expertise.', summary_quotes: [REAL], lines: [{ resume_quote: INVENTED, keywords: ['Kubernetes'] }, { resume_quote: REAL, keywords: ['Python'] }] }) });
  const { res } = await run(idx('Apply'), { llm });
  const t = res.tailoring;
  assert.equal(t.deterministic, false);
  assert.equal(t.summary, '');
  assert.deepEqual(t.lines.map((l) => l.text), [REAL]);
  assert.ok(!JSON.stringify(t).includes('Kubernetes') && !res.jdMd.includes('Kubernetes') && !res.jdMd.includes('Initech'));
  for (const l of t.lines) assert.ok(normQuote(resumeText).includes(normQuote(l.quote)));
});
test('a Skip verdict makes no tailor step and no extra model call', async () => {
  const { res, llm } = await run(idx('Skip'));
  assert.equal(res.verdict, 'Skip');
  assert.equal(res.trail.steps.some((s) => s.tool === 'tailor_resume'), false);
  assert.equal(llm.calls.some((c) => c.task === 'tailor_resume'), false);
});
test('budget: at most 5 model calls on web caps, even when extract and evidence both need repairs', async () => {
  const llm = llmFor({ extract_posting: [{ bad: true }, extraction()], build_evidence: { evidence: 'no' } });
  const { res } = await run(idx('Apply'), { llm });
  assert.equal(llm.calls.length, 5);
  assert.equal(llm.calls.filter((c) => c.task === 'tailor_resume').length, 1);
  assert.equal(res.tailoring.deterministic, false);
  const normal = llmFor();
  await run(idx('Apply'), { llm: normal });
  assert.ok(normal.calls.length <= 5);
});
test('a failing model falls back to deterministic tailoring without degrading the verdict', async () => {
  const base = await run(idx('Apply'), { tailor: false });
  for (const bad of [new LlmError('PROVIDER', 'down'), { summary: 5 }, new LlmError('RATE_LIMIT', 'quota')]) {
    const { res } = await run(idx('Apply'), { llm: llmFor({ tailor_resume: bad }) });
    assert.equal(res.tailoring.deterministic, true);
    assert.ok(res.tailoring.lines.length > 0);
    assert.equal(res.verdict, base.res.verdict);
    assert.equal(res.degraded, false);
    assert.deepEqual(res.reasons, base.res.reasons);
  }
});
test('the mock provider tailors through the same verifier', async () => {
  const { res } = await run(idx('Apply'), { llm: mock });
  assert.equal(tailorSteps(res).length, 1);
  assert.deepEqual(Object.keys(tailorSteps(res)[0].output).sort(), ['attempts', 'deterministic', 'dropped', 'gaps', 'lines']);
  assert.equal(res.tailoring.dropped, 0);
});
test('the trail never carries resume or posting text (20-character window scan)', async () => {
  const windows = (s) => { const out = []; for (let i = 0; i + 20 <= s.length; i++) { const w = s.slice(i, i + 20); if (!/[\n\r]/.test(w)) out.push(w); } return out; };
  for (const [i, p] of samplePostings.entries()) {
    for (const llm of [mock, llmFor()]) {
      const { res } = await run(i, { llm });
      const blob = JSON.stringify({ steps: res.trail.steps, decisions: res.trail.decisions });
      for (const w of [...windows(resumeText), ...windows(p.text)]) assert.ok(!blob.includes(w), `${p.company}: trail contains "${w}"`);
      for (const s of tailorSteps(res)) for (const v of Object.values(s.output)) assert.ok(typeof v === 'number' || typeof v === 'boolean');
    }
  }
});
test('screenPosting returns grounded tailoring for Apply and none for Skip', async () => {
  const ports = { llm: mock, mock, scoreFit, lib, clock: constClock };
  const go = async (i) => {
    const v = validateScreenInput({ posting: { title: samplePostings[i].title, fundingStage: samplePostings[i].fundingStage, text: samplePostings[i].text }, resume: resumeText });
    return screenPosting({ ...v.value, ports });
  };
  const a = (await go(idx('Apply'))).result;
  assert.ok(a.tailoring.lines.length > 0);
  for (const l of a.tailoring.lines) assert.ok(normQuote(resumeText).includes(normQuote(l.quote)));
  assert.ok(a.jdMd.includes('## Tailored resume suggestions'));
  assert.equal((await go(idx('Skip'))).result.tailoring, null);
});
