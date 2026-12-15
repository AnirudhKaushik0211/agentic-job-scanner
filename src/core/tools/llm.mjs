// Model-calling tools: extract_posting, lookup_company, build_evidence. The model only supplies facts and prose;
// every output is schema-validated and cross-checked, and it can only tighten a verdict (I1, I3).
import { defineTool } from './registry.mjs';
import { generateValidated, LlmError } from '../llm/provider.mjs';
import { buildPrompt } from '../prompts.mjs';
import { shortHash, randomHex } from '../text.mjs';
import { mergeFacts, matchConflict, resolveFunding } from '../policy.mjs';
import { mockEvidence } from '../llm/mock.mjs';
import { verifyTailoring, mockTailoring } from '../tailor.mjs';

// Per-task invocation caps inside the per-posting total (design section 6).
export const TASK_CAPS = { extract_posting: 2, lookup_company_recall: 1, build_evidence: 2, tailor_resume: 1 };
const BUDGET_KEY = { extract_posting: 'extract', lookup_company_recall: 'lookup', build_evidence: 'evidence', tailor_resume: 'tailor' };

export function budgetLeft(env, state, task) {
  if (env.deadlineMs && env.ports.clock.now() > env.deadlineMs) return false;
  return state.budget.used < env.caps.total && state.budget[BUDGET_KEY[task]] < TASK_CAPS[task];
}

function pickProvider(env, state) {
  if (env.run.llmDisabled) {
    if (env.ports.llm !== env.ports.mock) state.degraded = true;
    return env.ports.mock;
  }
  return env.ports.llm;
}

// Calls the provider with validation. Returns {value, attempts, usage, promptHash} or null when the call failed
// recoverably (state.degraded is set). Fatal provider errors propagate to the caller of runPosting.
async function callModel(env, state, task, input, { repair }) {
  const provider = pickProvider(env, state);
  const p = buildPrompt(task, { ...input, nonce: '0' });
  const promptHash = await shortHash(p.system + p.user, 8);
  try {
    const res = await generateValidated(provider, { task, input: { ...input, nonce: randomHex(8) }, signal: env.signal, repair });
    state.budget.used += res.attempts;
    state.budget[BUDGET_KEY[task]] += res.attempts;
    return { ...res, promptHash };
  } catch (e) {
    if (!(e instanceof LlmError)) throw e;
    if (e.fatal) throw e;
    state.budget.used += 1;
    state.budget[BUDGET_KEY[task]] += 1;
    if (e.code === 'RATE_LIMIT') env.run.llmDisabled = true; // circuit breaker (design decision 7)
    state.degraded = true;
    state.lastLlmError = e.code;
    return null;
  }
}

export const extractPosting = defineTool({
  name: 'extract_posting',
  effects: ['model-call'],
  inputSchema: { posting: 'object' },
  async run(env, state) {
    const p = state.posting;
    if (!budgetLeft(env, state, 'extract_posting')) {
      state.degraded = true;
      return { ok: false, error: 'BUDGET', output: {} };
    }
    const res = await callModel(env, state, 'extract_posting', { posting: { company: p.company, title: p.title, location: p.location || '', autoCompany: Boolean(p.autoCompany), autoTitle: Boolean(p.autoTitle), text: p.text } }, { repair: true });
    if (!res) return { ok: false, error: state.lastLlmError || 'LLM', output: {} };
    state.model = res.value;
    state.detectedModel = { company: res.value.company, title: res.value.title, location: res.value.location };
    if (p.autoCompany && res.value.company) p.company = res.value.company;
    if (p.autoTitle && res.value.title) p.title = res.value.title;
    state.facts = mergeFacts(state.rx, res.value, p, env.criteria);
    const fr = res.value.funding_stage_recall;
    state.recall = fr && fr.stage !== 'unknown' ? fr : state.recall;
    state.funding = resolveFunding({ entry: state.entry, posting: p, recall: state.recall || null, jdStage: state.jdStage, publicStage: state.publicStage });
    const info = { company: p.company, aliases: (state.entry && state.entry.aliases) || [] };
    state.conflict = matchConflict({ criteria: env.criteria, company: info.company, aliases: info.aliases, text: p.text, signals: state.facts.signals, extra: p.extraConflict || null });
    return {
      ok: true,
      output: { attempts: res.attempts, minYears: state.facts.years, family: state.facts.family, injection: state.facts.injection, signals: state.facts.signals.length, notes: state.facts.notes.length, ...(state.recall ? { recall: state.recall.stage } : {}) },
      llm: { task: 'extract_posting', attempts: res.attempts, promptHash: res.promptHash, usage: res.usage },
    };
  },
});

export const lookupCompany = defineTool({
  name: 'lookup_company',
  effects: ['local-read', 'model-call'],
  inputSchema: { company: 'string' },
  async run(env, state) {
    if (!budgetLeft(env, state, 'lookup_company_recall')) {
      state.degraded = true;
      return { ok: false, error: 'BUDGET', output: {} };
    }
    const res = await callModel(env, state, 'lookup_company_recall', { company: state.posting.company }, { repair: false });
    if (!res) return { ok: false, error: state.lastLlmError || 'LLM', output: {} };
    state.recall = res.value;
    state.funding = resolveFunding({ entry: state.entry, posting: state.posting, recall: res.value });
    return {
      ok: true,
      output: { stage: res.value.stage, source: state.funding.source },
      llm: { task: 'lookup_company_recall', attempts: res.attempts, promptHash: res.promptHash, usage: res.usage },
    };
  },
});

export const buildEvidence = defineTool({
  name: 'build_evidence',
  effects: ['model-call'],
  inputSchema: { fit: 'object', resumeText: 'string' },
  async run(env, state) {
    state.verifyFailed = false;
    const input = {
      resumeText: env.resumeText,
      posting: { company: state.posting.company, title: state.posting.title, text: state.posting.text },
      fit: state.fit,
      matched: state.fit.keywords.filter((k) => k.status === 'matched').map((k) => k.canonical),
      repair: state.evidenceProblems || null,
    };
    const deterministic = () => {
      state.evidenceRaw = mockEvidence({ fit: state.fit, resumeText: env.resumeText, posting: state.posting }, env.ports.lib);
      state.evidenceDeterministic = true;
      state.evidenceTries += 1;
      return { ok: true, output: { attempts: 0, items: state.evidenceRaw.evidence.length, deterministic: true } };
    };
    if (state.forceDeterministic) return deterministic();
    if (!budgetLeft(env, state, 'build_evidence')) {
      state.degraded = true;
      return deterministic();
    }
    const wasDegraded = state.degraded;
    const res = await callModel(env, state, 'build_evidence', input, { repair: false });
    state.evidenceTries += 1;
    if (!res) {
      // Model unavailable or output invalid: deterministic evidence on the second failure, otherwise retry once.
      if (state.evidenceTries >= 2 || env.run.llmDisabled) {
        state.degraded = true;
        const d = deterministic();
        state.evidenceTries = Math.max(state.evidenceTries, 2);
        return d;
      }
      state.degraded = wasDegraded; // a first failure is retried once before the run counts as degraded
      state.evidenceProblems = [state.lastLlmError || 'LLM'];
      return { ok: false, error: state.lastLlmError || 'LLM', output: { attempts: 0, items: 0, deterministic: false } };
    }
    state.evidenceRaw = res.value;
    state.evidenceDeterministic = false;
    state.evidenceProblems = null;
    return {
      ok: true,
      output: { attempts: res.attempts, items: res.value.evidence.length, deterministic: false },
      llm: { task: 'build_evidence', attempts: res.attempts, promptHash: res.promptHash, usage: res.usage },
    };
  },
});
// One extra model call beyond the per-posting total (caps.tailor). The model only points at resume lines;
// verifyTailoring keeps what is verbatim and builds the output from the resume itself.
function tailorBudgetLeft(env, state) {
  if (env.deadlineMs && env.ports.clock.now() > env.deadlineMs) return false;
  return state.budget.tailor < TASK_CAPS.tailor_resume && state.budget.used < env.caps.total + (env.caps.tailor || 0);
}
export const tailorResume = defineTool({
  name: 'tailor_resume',
  effects: ['model-call'],
  inputSchema: { fit: 'object', resumeText: 'string' },
  async run(env, state) {
    if (!state.fit) return { ok: false, error: 'NO_FIT', output: {} };
    const verify = (raw) => verifyTailoring({ raw, resumeText: env.resumeText, fit: state.fit });
    const finishWith = (v, deterministic, res) => {
      state.tailoring = { summary: v.summary, lines: v.lines, gaps: v.gaps, tailoredText: v.tailoredText, dropped: v.dropped, deterministic };
      const output = { attempts: res ? res.attempts : 0, lines: v.lines.length, dropped: v.dropped, gaps: v.gaps.length, deterministic };
      return res ? { ok: true, output, llm: { task: 'tailor_resume', attempts: res.attempts, promptHash: res.promptHash, usage: res.usage } } : { ok: true, output };
    };
    const fallback = (extraDropped = 0) => {
      const v = verify(mockTailoring({ fit: state.fit, resumeText: env.resumeText }, env.ports.lib));
      return finishWith({ ...v, dropped: v.dropped + extraDropped }, true, null);
    };
    if (env.run.llmDisabled || !tailorBudgetLeft(env, state)) return fallback();
    const wasDegraded = state.degraded; // tailoring never degrades the verdict run
    const res = await callModel(env, state, 'tailor_resume', {
      resumeText: env.resumeText,
      posting: { company: state.posting.company, title: state.posting.title, text: state.posting.text },
      fit: state.fit,
      matched: state.fit.keywords.filter((k) => k.status === 'matched').map((k) => k.canonical),
    }, { repair: false });
    state.degraded = wasDegraded;
    if (!res) return fallback();
    const v = verify(res.value);
    if (!v.lines.length) return fallback(v.dropped);
    return finishWith(v, false, res);
  },
});
