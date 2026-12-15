// Agent loop (design section 6): planner -> tool -> trail -> reduce, bounded by maxSteps and LLM budgets.
import { getTool } from './tools/registry.mjs';
import { parseFactsRegex, PREFILTER } from './tools/det.mjs';
import { fetchPosting, writeJd, finish } from './tools/io.mjs';
import { scoreFit, decideTool, verifyTool, decisionInput } from './tools/judge.mjs';
import { extractPosting, lookupCompany, buildEvidence, tailorResume, TASK_CAPS } from './tools/llm.mjs';
import { lookupPublic } from './tools/public.mjs';
import { LlmError } from './llm/provider.mjs';
import { next, MAX_STEPS } from './planner.mjs';
import { decide } from './policy.mjs';
import { createTrail, addStep, addDecision } from './trail.mjs';
import { sanitizeText, randomHex } from './text.mjs';
import { renderJdMd } from './render.mjs';

// Referenced so bundlers and readers see that these modules register the tools used by name below.
export const REGISTERED = [fetchPosting, parseFactsRegex, ...PREFILTER, extractPosting, lookupPublic, lookupCompany, scoreFit, buildEvidence, decideTool, verifyTool, tailorResume, writeJd, finish];

// tailor: one extra model call beyond total, used only by tailor_resume (worst case total + 1).
export const CAPS = Object.freeze({ cli: { total: 5, tailor: 1 }, web: { total: 4, tailor: 1 } });

// ports: {llm, mock, scoreFit, lib, clock:{now()}, jdWriter?, refetch?, rand?}
export function createEnv({ criteria, resumeText, seenLines = [], companies = [], ports, caps = CAPS.cli, allowLookup = true, mode = 'mock', model = 'mock', deadlineMs = null, signal, tailor = false }) {
  const env = {
    criteria, resumeText, seenLines, companies, caps, allowLookup, mode, model, deadlineMs, signal, tailor,
    ports: { rand: () => randomHex(4), ...ports },
    run: { llmDisabled: false },
  };
  env.canRetryEvidence = (state) => env.ports.llm !== env.ports.mock && !env.run.llmDisabled && state.budget.evidence < TASK_CAPS.build_evidence && state.budget.used < env.caps.total;
  return env;
}

function gapsFrom(fit) {
  if (!fit) return [];
  const gaps = [];
  for (const k of fit.keywords) if (k.status === 'unsupported' && (k.section === 'required' || k.section === 'responsibilities')) gaps.push(`Not in your resume: ${k.canonical}`);
  for (const k of fit.keywords) if (k.status === 'redflag') gaps.push(`Red flag in the posting: ${k.canonical}`);
  for (const g of fit.gates) if (g.status === 'not_met' && g.required) gaps.push(`Required gate not met: ${sanitizeText(g.requirement, 120)}`);
  if (fit.level.class === 'stretch' || fit.level.class === 'too_senior') gaps.push(fit.level.why);
  return gaps.slice(0, 12);
}

function buildResult(env, state) {
  const d = state.decision;
  const f = state.facts || {};
  return {
    posting: { company: state.posting.company, title: state.posting.title, url: state.posting.url || '', location: state.posting.location || '', text: state.posting.text },
    verdict: d.verdict,
    rule: d.rule,
    reasons: d.reasons.map((r) => sanitizeText(r, 220)),
    fitPct: state.fit ? state.fit.fitPct : null,
    evidence: state.evidence || [],
    rationale: state.rationale || '',
    gaps: gapsFrom(state.fit),
    tailoring: state.tailoring || null,
    degraded: Boolean(state.degraded),
    warnings: [...state.warnings, ...(state.posting.titleMissing ? ['No title was detected or entered: role-family checks used no title, so the verdict is capped at Stretch. Add the title for a more accurate screen.'] : []), ...(f.notes || []).map((n) => `Fact note: ${n}`)],
    facts: {
      years: f.years || 0,
      yearsSource: state.model && f.years > (state.rx ? state.rx.years : 0) ? 'model, quote verified' : 'regex',
      pay: f.pay || { stated: false },
      funding: state.funding || null,
    },
  };
}

export async function runPosting({ posting, env, maxSteps = MAX_STEPS }) {
  const clock = env.ports.clock;
  const state = {
    posting: { ...posting },
    budget: { used: 0, extract: 0, lookup: 0, evidence: 0, tailor: 0 },
    warnings: [],
    degraded: false,
    evidenceTries: 0,
    fetched: false,
  };
  const trail = await createTrail({ clock, posting, mode: env.mode, model: env.model, criteria: env.criteria, rand: env.ports.rand });
  let steps = 0;

  async function callTool(name, why) {
    const tool = getTool(name);
    const t0 = clock.now();
    let r;
    try {
      r = await tool.run(env, state, { result: state.decision ? buildResult(env, state) : null });
    } catch (e) {
      if (e instanceof LlmError && e.fatal) throw e;
      r = { ok: false, error: 'TOOL_ERROR', output: {} };
    }
    addStep(trail, { tool: name, why, ok: r.ok, ms: clock.now() - t0, output: r.output, llm: r.llm, error: r.error });
    // Degradation or new evidence may change the verdict inputs; keep a computed decision current.
    if (state.decided && name !== 'decide' && name !== 'verify' && name !== 'tailor_resume' && name !== 'write_jd' && name !== 'finish') state.decision = decide(decisionInput(env, state));
    return r;
  }

  while (!state.finished && steps < maxSteps) {
    const act = next(state, env);
    for (const n of act.notes) addDecision(trail, n);
    steps++;
    if (act.tool === 'prefilter') {
      for (const t of PREFILTER) await callTool(t.name, act.why);
      state.prefiltered = true;
      continue;
    }
    await callTool(act.tool, act.why);
    if (act.tool === 'extract_posting') state.extractDone = true;
    if (act.tool === 'lookup_public') state.publicDone = true;
    if (act.tool === 'lookup_company') state.lookupDone = true;
    if (act.tool === 'score_fit') state.scored = true;
    if (act.tool === 'tailor_resume') state.tailored = true;
  }
  if (!state.finished) {
    // Step budget breached: end with the verdict from known facts, degraded, never throw.
    state.degraded = true;
    state.decision = decide(decisionInput(env, state));
    addDecision(trail, 'step budget reached: verdict from known facts');
    await callTool('finish', 'step budget reached');
  }

  const result = buildResult(env, state);
  if (result.verdict !== 'Skip' && !state.jdMd) state.jdMd = renderJdMd(result);
  trail.verdict = result.verdict;
  trail.reasons = result.reasons;
  trail.degraded = result.degraded;
  return {
    ...result,
    jdMd: result.verdict === 'Skip' ? null : state.jdMd,
    jdPath: state.jdPath || null,
    fit: state.fit,
    detectedModel: state.detectedModel || null,
    trail,
  };
}
