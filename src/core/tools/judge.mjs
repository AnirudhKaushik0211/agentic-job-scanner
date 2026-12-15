// score_fit, decide and verify tools plus the shared decision-input builder.
import { defineTool } from './registry.mjs';
import { decide, mergeFacts, matchConflict, resolveFunding } from '../policy.mjs';
import { verifyEvidence, checkConsistency } from '../verify.mjs';
import { mockEvidence } from '../llm/mock.mjs';

export function decisionInput(env, state) {
  return {
    criteria: env.criteria,
    facts: state.facts,
    dedupe: state.dedupe,
    conflict: state.conflict,
    funding: state.funding,
    fit: state.fit,
    lowConfidence: state.lowConfidence,
    degraded: state.degraded,
    forcedSkip: state.textUnavailable ? 'posting text unavailable' : state.fitFailed ? 'fit scoring failed' : null,
  };
}

// The same decision with every model-derived input removed: regex-only facts, config-only funding.
export function noLlmDecision(env, state) {
  const facts0 = mergeFacts(state.rx, null, state.posting, env.criteria);
  const conflict0 = matchConflict({ criteria: env.criteria, company: state.posting.company, aliases: (state.entry && state.entry.aliases) || [], text: state.posting.text, signals: [], extra: state.posting.extraConflict || null });
  const funding0 = resolveFunding({ entry: state.entry, posting: state.posting, recall: null, jdStage: state.jdStage, publicStage: state.publicStage });
  return decide({ ...decisionInput(env, state), facts: facts0, conflict: conflict0, funding: funding0, degraded: false });
}

export const scoreFit = defineTool({
  name: 'score_fit',
  effects: ['none'],
  inputSchema: { jdText: 'string', resumeText: 'string' },
  run(env, state) {
    const p = state.posting;
    try {
      state.fit = env.ports.scoreFit({ jdText: p.text, title: p.title, company: p.company, resumeText: env.resumeText, criteria: env.criteria });
    } catch {
      state.fit = null;
      state.fitFailed = true;
      return { ok: false, error: 'FIT_ERROR', output: {} };
    }
    const f = state.fit;
    state.lowConfidence = !f.keywords.some((k) => k.section === 'required' || k.section === 'responsibilities');
    const cnt = (s) => f.keywords.filter((k) => k.status === s).length;
    return { ok: true, output: { fitPct: f.fitPct, matched: cnt('matched'), unsupported: cnt('unsupported'), redflag: cnt('redflag'), level: f.level.class, direction: f.direction.class, thin: state.lowConfidence } };
  },
});

export const decideTool = defineTool({
  name: 'decide',
  effects: ['none'],
  inputSchema: {},
  run(env, state) {
    state.decision = decide(decisionInput(env, state));
    state.decided = true;
    return { ok: true, output: { verdict: state.decision.verdict, rule: state.decision.rule } };
  },
});

export const verifyTool = defineTool({
  name: 'verify',
  effects: ['none'],
  inputSchema: {},
  async run(env, state) {
    let v = verifyEvidence({ raw: state.evidenceRaw, resumeText: env.resumeText, jdText: state.posting.text, fit: state.fit });
    const reported = state.decision;
    const recomputed = decide(decisionInput(env, state));
    const noLlm = noLlmDecision(env, state);
    const c = checkConsistency({ reported, recomputed, noLlm });
    const injectionWarning = Boolean(state.facts.injection);
    if (injectionWarning && !state.warnings.includes('posting text looks like a prompt-injection attempt (warning only; verdict unaffected)')) {
      state.warnings.push('posting text looks like a prompt-injection attempt (warning only; verdict unaffected)');
    }
    const retriesLeft = state.evidenceTries < 2 && !state.forceDeterministic && env.canRetryEvidence(state);
    if ((!v.ok || !c.consistent) && retriesLeft) {
      state.evidenceProblems = [...v.problems, ...(c.consistent ? [] : ['verdict was not consistent with the recomputed verdict'])];
      state.verifyFailed = true;
      return { ok: false, error: 'VERIFY', output: { ok: false, dropped: v.dropped, consistent: c.consistent, reportedRank: c.reportedRank, noLlmRank: c.noLlmRank, injectionWarning } };
    }
    if (!v.ok) {
      // Second failure: deterministic evidence, degraded run (design decision 8).
      state.evidenceRaw = mockEvidence({ fit: state.fit, resumeText: env.resumeText, posting: state.posting }, env.ports.lib);
      state.evidenceDeterministic = true;
      state.degraded = true;
      v = verifyEvidence({ raw: state.evidenceRaw, resumeText: env.resumeText, jdText: state.posting.text, fit: state.fit });
      state.decision = decide(decisionInput(env, state));
    }
    if (!c.consistent) {
      // Second failure of check 4: force the no-model verdict.
      state.decision = { ...noLlm, reasons: [...noLlm.reasons, 'verdict forced to the no-model result'] };
      state.degraded = true;
    }
    state.evidence = v.evidence;
    state.rationale = v.rationale;
    state.verified = true;
    state.verifyFailed = false;
    return { ok: true, output: { ok: true, dropped: v.dropped, consistent: c.consistent, reportedRank: c.reportedRank, noLlmRank: c.noLlmRank, injectionWarning } };
  },
});
