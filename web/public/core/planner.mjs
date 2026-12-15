// Policy-based planner (design D2, section 6). Code decides the next tool from state; every adaptive decision
// is returned as a `why` and, where it skips something, as a note that the agent writes to trail.decisions.
import { decide, isHardSkip } from './policy.mjs';
import { decisionInput } from './tools/judge.mjs';
import { MIN_TEXT } from './tools/io.mjs';

export const MAX_STEPS = 16;

// Returns {tool, why, notes[]}. The tool name 'prefilter' stands for the group of cheap checks.
export function next(state, env) {
  const notes = [];
  const go = (tool, why) => ({ tool, why, notes });
  if (!state.fetched) return go('fetch_posting', 'start');
  const chars = String(state.posting.text || '').trim().length;
  if (chars < MIN_TEXT && !state.refetched && env.ports.refetch) {
    notes.push('decision 3: posting text under 80 characters, re-fetch once');
    return go('fetch_posting', 'text too short, re-fetch once');
  }
  if (!state.rx) return go('parse_facts_regex', 'facts from regex before any model call');
  if (!state.prefiltered) return go('prefilter', 'cheap deterministic checks');

  // Decision 1: a hard Skip from regex-only facts skips every model tool.
  if (state.shortCircuit === undefined) {
    const pre = decide(decisionInput(env, state));
    state.shortCircuit = isHardSkip(pre);
    if (state.shortCircuit) notes.push('decision 1: hard Skip from regex facts, model tools skipped');
  }
  if (state.shortCircuit) return state.decided ? go('finish', 'verdict reached') : go('decide', 'hard Skip from regex facts');

  if (!state.extractDone) return go('extract_posting', 'prefilter passed');
  if (!state.publicDone) {
    if (!env.ports.publicLookup || state.entry || (state.funding && state.funding.verified)) {
      state.publicDone = true;
      notes.push(!env.ports.publicLookup ? 'public lookup: public lookup not available in this mode, lookup_public skipped' : state.entry ? 'public lookup: company is in the companies file, lookup_public skipped' : 'public lookup: funding already verified, lookup_public skipped');
    } else return go('lookup_public', 'funding not verified from config, user or JD text');
  }
  if (!state.lookupDone) {
    if (!env.allowLookup || state.entry || state.posting.fundingStage || state.recall || (state.funding && state.funding.verified)) {
      state.lookupDone = true;
      notes.push(state.entry ? 'decision 2: company is in the companies file, lookup_company skipped' : state.posting.fundingStage ? 'decision 2: posting supplies fundingStage, lookup_company skipped' : state.recall ? 'decision 2: extract_posting already recalled the funding stage, lookup_company skipped' : state.funding && state.funding.verified ? 'decision 2: funding stage already verified, lookup_company skipped' : 'lookup_company disabled in this mode');
    } else return go('lookup_company', 'funding not in config or posting');
  }
  if (!state.scored) return go('score_fit', 'fit features for the verdict');
  if (state.fitFailed) return state.decided ? go('finish', 'verdict reached') : go('decide', 'fit scoring failed');

  if (!state.decided && state.evidenceRaw == null) {
    const prov = decide(decisionInput(env, state));
    if (prov.verdict === 'Skip') {
      notes.push('Skip verdict reached: evidence not needed');
      return go('decide', 'Skip after fit');
    }
  }
  if (state.decided && state.decision.verdict === 'Skip' && state.evidenceRaw == null) return go('finish', 'verdict reached');

  if (state.evidenceRaw == null || state.verifyFailed) {
    if (state.verifyFailed) notes.push('decision 8: verify failed, one build_evidence retry with the failure messages');
    return go('build_evidence', state.evidenceTries > 0 ? 'retry evidence once' : 'ground the verdict in the resume');
  }
  if (!state.decided) return go('decide', 'policy over facts, funding and fit');
  if (!state.verified) return go('verify', 'quotes, claims and verdict consistency');
  if (env.tailor && state.decision.verdict !== 'Skip' && !state.tailored) return go('tailor_resume', 'suggestions grounded in the resume');
  if (state.decision.verdict !== 'Skip' && !state.written) return go('write_jd', `${state.decision.verdict} verdict`);
  return go('finish', 'verdict reached');
}
