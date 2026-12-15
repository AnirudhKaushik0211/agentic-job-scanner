// Single-posting screening shared by the web function and the browser entry: input validation (design section 11)
// and one agent run with the web budgets. Pure apart from the injected ports.
import { validate } from './criteria.mjs';
import { createEnv, runPosting, CAPS } from './agent.mjs';
import { detectPosting } from './detect.mjs';
export const LIMITS = Object.freeze({
  bodyBytes: 60000,
  textMin: 80, textMax: 20000, companyMax: 120, titleMax: 200, urlMax: 500, locationMax: 120, payTextMax: 200,
  resumeMin: 200, resumeMax: 20000, seenLines: 50, seenLineMax: 200,
});
export const WEB_STAGES = ['seed', 'a', 'b', 'c', 'd-plus', 'listed', 'established'];
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
function str(fields, obj, key, min, max, required) {
  const v = obj[key];
  if (v === undefined || v === null) {
    if (required) fields.push(`posting.${key}`);
    return undefined;
  }
  if (typeof v !== 'string') { fields.push(`posting.${key}`); return undefined; }
  const t = v.trim();
  if (t.length < min || t.length > max) { fields.push(`posting.${key}`); return undefined; }
  return t;
}
// Returns {ok:true, value:{posting, resume, criteria, seen, criteriaWarnings}} or {ok:false, fields[]}.
// Fields name the offending inputs only; no input text is echoed.
export function validateScreenInput(body) {
  const fields = [];
  if (!isObj(body)) return { ok: false, fields: ['(body)'] };
  for (const k of Object.keys(body)) if (!['posting', 'resume', 'criteria', 'seen'].includes(k)) fields.push(k);
  const p = body.posting;
  let posting = null;
  if (!isObj(p)) fields.push('posting');
  else {
    for (const k of Object.keys(p)) if (!['company', 'title', 'text', 'url', 'location', 'payText', 'fundingStage'].includes(k)) fields.push(`posting.${k}`);
    posting = {
      company: str(fields, p, 'company', 1, LIMITS.companyMax, false),
      title: str(fields, p, 'title', 1, LIMITS.titleMax, false),
      text: str(fields, p, 'text', LIMITS.textMin, LIMITS.textMax, true),
      url: str(fields, p, 'url', 1, LIMITS.urlMax, false),
      location: str(fields, p, 'location', 1, LIMITS.locationMax, false),
      payText: str(fields, p, 'payText', 1, LIMITS.payTextMax, false),
      fundingStage: str(fields, p, 'fundingStage', 1, 20, false),
    };
    if (posting.url !== undefined && !/^https?:\/\//i.test(posting.url)) fields.push('posting.url');
    if (posting.fundingStage !== undefined && !WEB_STAGES.includes(posting.fundingStage)) fields.push('posting.fundingStage');
    for (const k of Object.keys(posting)) if (posting[k] === undefined) delete posting[k];
  }
  const resume = typeof body.resume === 'string' ? body.resume : null;
  if (resume === null || resume.trim().length < LIMITS.resumeMin || resume.length > LIMITS.resumeMax) fields.push('resume');
  let seen = [];
  if (body.seen !== undefined) {
    if (!Array.isArray(body.seen) || body.seen.length > LIMITS.seenLines || body.seen.some((s) => typeof s !== 'string' || s.length > LIMITS.seenLineMax)) fields.push('seen');
    else seen = body.seen;
  }
  const crit = validate(body.criteria === undefined ? {} : body.criteria, { profile: 'web' });
  for (const e of crit.errors) fields.push(`criteria.${e.split(':')[0]}`);
  if (fields.length) return { ok: false, fields: [...new Set(fields)] };
  return { ok: true, value: { posting, resume, criteria: crit.value, seen, criteriaWarnings: crit.warnings } };
}
const PUBLIC_BASIS = { listed: 'Wikidata: listed on a stock exchange', established: 'Wikidata: large employee count' };
// What the page shows for funding: the stage, where it came from and a short basis. The basis never reaches the trail.
function fundingView(f) {
  const shown = f && ['user', 'jd-text', 'public', 'model'].includes(f.source) && f.rank ? f : null;
  if (!shown) return { stage: '', source: 'unknown', basis: '' };
  let basis = '';
  if (shown.source === 'jd-text') basis = shown.phrase || '';
  else if (shown.source === 'public') basis = PUBLIC_BASIS[shown.rank] || '';
  else if (shown.source === 'model') basis = `${shown.confidence || 'unknown'} confidence: ${shown.basis || ''}`.slice(0, 120);
  return { stage: shown.rank, source: shown.source, basis };
}
// ports: {llm, mock, scoreFit, lib, clock, rand?, publicLookup?}. mode: 'live' | 'mock'.
// Returns {result (wire shape, no posting text), trail, llmDisabled}.
export async function screenPosting({ posting, resume, criteria, seen = [], ports: givenPorts, mode = 'mock', model = 'mock', deadlineMs = null, signal }) {
  const ports = { ...givenPorts };
  if (!ports.rand) delete ports.rand; // let createEnv supply the default
  const env = createEnv({ criteria, resumeText: resume, seenLines: seen.map((text, i) => ({ file: 'seen', n: i + 1, text })).filter((l) => l.text.trim()), companies: [], ports, caps: CAPS.web, allowLookup: false, mode, model, deadlineMs, signal, tailor: true });
  // Priority: your value > model value > regex guess > fallback. Fallbacks are used for the run only, never reported as detected.
  const det = detectPosting(posting.text);
  const merged = { ...posting };
  // fundingStage is not copied: only the visitor's own value reaches the run (source 'user'); detected stages come from the core tools.
  for (const k of ['url', 'location', 'payText']) if (!merged[k] && det[k]) merged[k] = det[k];
  merged.autoCompany = !posting.company;
  merged.autoTitle = !posting.title;
  merged.company = posting.company || det.company || 'Unknown company';
  // No title from you or the text: the run uses an empty title and the verdict is capped at Stretch (rule 9, 'title not detected').
  merged.title = posting.title || det.title || '';
  merged.titleMissing = !merged.title;
  const r = await runPosting({ posting: merged, env });
  const dm = r.detectedModel || {};
  const pick = (k) => posting[k] || dm[k] || det[k] || '';
  const fund = fundingView(r.facts && r.facts.funding);
  const detected = { company: pick('company'), title: pick('title'), location: pick('location'), payText: posting.payText || det.payText, url: posting.url || det.url, fundingStage: fund.stage, fundingSource: fund.source, fundingBasis: fund.basis };
  return {
    result: {
      verdict: r.verdict, rule: r.rule, reasons: r.reasons, fitPct: r.fitPct, evidence: r.evidence, rationale: r.rationale,
      gaps: r.gaps, degraded: r.degraded, warnings: r.warnings, facts: r.facts, jdMd: r.jdMd, tailoring: r.tailoring, detected,
    },
    trail: r.trail,
    llmDisabled: env.run.llmDisabled,
  };
}
