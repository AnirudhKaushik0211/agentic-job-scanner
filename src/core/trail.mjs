// Audit trail with a per-tool output whitelist (invariant I6, design review finding 6).
// Step outputs hold numbers, booleans, enums, hash prefixes and `file:n` references only.
// Quotes from the resume or posting live in result.evidence and jd.md, never in trail.steps.
import { FAMILIES } from './gates.mjs';
import { FUNDING_RANK } from './criteria.mjs';
import { sanitizeText, shortHash } from './text.mjs';

const VERDICTS = ['Apply', 'Stretch', 'Skip'];
const FSOURCE = ['config', 'user', 'jd-text', 'public', 'model', 'none'];
const STAGES = ['unknown', ...FUNDING_RANK];

// kind: 'number' | 'boolean' | 'ref' | 'hex' | array of allowed enum values (null allowed when listed)
export const TRAIL_WHITELIST = {
  fetch_posting: { chars: 'number', refetched: 'boolean' },
  parse_facts_regex: { minYears: 'number', pmYears: 'number', payStated: 'boolean', requiresPmTitle: 'boolean' },
  check_duplicates: { status: ['new', 'repeat', 'different_role'], line: 'ref' },
  check_conflict: { hit: 'boolean' },
  check_level: { years: 'number', bucket: ['ok', 'stretch', 'skip', 'unknown'] },
  check_pay: { stated: 'boolean', annualInr: 'number', belowFloor: 'boolean' },
  check_funding: { source: FSOURCE, rank: [...FUNDING_RANK, null], verified: 'boolean', excluded: 'boolean' },
  classify_role: { family: FAMILIES, titlePass: 'boolean', titleMissing: 'boolean' },
  extract_posting: { attempts: 'number', minYears: 'number', family: FAMILIES, injection: 'boolean', signals: 'number', notes: 'number', recall: STAGES },
  lookup_public: { outcome: ['found', 'not_found', 'error', 'skipped'], stage: STAGES, requests: 'number', cached: 'boolean' },
  lookup_company: { stage: STAGES, source: FSOURCE },
  score_fit: { fitPct: 'number', matched: 'number', unsupported: 'number', redflag: 'number', level: ['ok', 'stretch', 'too_senior', 'unknown'], direction: ['target', 'secondary', 'neutral', 'avoid'], thin: 'boolean' },
  build_evidence: { attempts: 'number', items: 'number', deterministic: 'boolean' },
  tailor_resume: { attempts: 'number', lines: 'number', dropped: 'number', gaps: 'number', deterministic: 'boolean' },
  decide: { verdict: VERDICTS, rule: ['0', '1', '2', '3', '3b', '4', '5', '6', '7', '8', '9', '10'] },
  verify: { ok: 'boolean', dropped: 'number', consistent: 'boolean', reportedRank: 'number', noLlmRank: 'number', injectionWarning: 'boolean' },
  write_jd: { written: 'boolean', reason: ['ok', 'exists', 'no_writer', 'outside_root', 'error'] },
  finish: { verdict: VERDICTS },
};

function okValue(kind, v) {
  if (kind === 'number') return typeof v === 'number' && Number.isFinite(v);
  if (kind === 'boolean') return typeof v === 'boolean';
  if (kind === 'ref') return typeof v === 'string' && /^[A-Za-z0-9._-]{1,80}:\d{1,6}$/.test(v);
  if (kind === 'hex') return typeof v === 'string' && /^[0-9a-f]{4,16}$/.test(v);
  if (Array.isArray(kind)) return kind.includes(v);
  return false;
}

export function whitelistOutput(tool, output) {
  const spec = TRAIL_WHITELIST[tool];
  const out = {};
  if (!spec || !output) return out;
  for (const [k, kind] of Object.entries(spec)) if (k in output && okValue(kind, output[k])) out[k] = output[k];
  return out;
}

export async function createTrail({ clock, posting, mode, model, criteria, rand }) {
  const now = new Date(clock.now());
  const iso = now.toISOString();
  const runId = `${iso.replace(/[:.]/g, '-').replace(/-\d{3}Z$/, 'Z')}-${rand().slice(0, 4)}`;
  return {
    runId,
    posting: { company: sanitizeText(posting.company, 120), title: sanitizeText(posting.title, 200), idHash: await shortHash(`${posting.id ?? ''}|${posting.company}|${posting.title}`, 6) },
    mode,
    model,
    criteriaHash: await shortHash(JSON.stringify(criteria), 6),
    degraded: false,
    steps: [],
    decisions: [],
    verdict: null,
    reasons: [],
    createdAt: iso,
  };
}

export function addStep(trail, { tool, why, ok, ms, output, llm, error }) {
  const step = { n: trail.steps.length + 1, tool, why: sanitizeText(why, 160), ok: Boolean(ok), ms: Math.max(0, Math.round(ms || 0)), output: whitelistOutput(tool, output) };
  if (llm) {
    step.llm = {
      task: sanitizeText(llm.task, 40),
      attempts: Number(llm.attempts) || 0,
      promptHash: okValue('hex', llm.promptHash) ? llm.promptHash : '',
      usage: { in: Number(llm.usage && llm.usage.in) || 0, out: Number(llm.usage && llm.usage.out) || 0 },
    };
  }
  if (error) step.error = sanitizeText(String(error), 40); // an error code only, never a message or body
  trail.steps.push(step);
  return step;
}

export function addDecision(trail, text) {
  trail.decisions.push({ at: trail.steps.length, text: sanitizeText(text, 160) });
}
