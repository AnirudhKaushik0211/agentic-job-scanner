// Self-verification (design section 10). Pure.
import { validateEvidence } from './schemas.mjs';
import { normQuote, sanitizeText, escapeRegex } from './text.mjs';
import { VERDICT_RANK } from './policy.mjs';

// A canonical name such as 'Kubernetes / containers' counts as mentioned when any of its parts appears in the text.
const parts = (c) => c.split(/\s*[\/()]\s*/).map((x) => x.trim()).filter((x) => x.length >= 3);
export const mentionsKeyword = (canonical, text) => parts(canonical).some((x) => new RegExp(`(?<![A-Za-z0-9])${escapeRegex(x)}(?![A-Za-z0-9])`, 'i').test(text));
// Checks 1, 2, 3 and 6 on a model (or deterministic) evidence result.
// Returns {ok, evidence, rationale, dropped, problems[]}. `ok` is false when the rationale itself is unsupported.
export function verifyEvidence({ raw, resumeText, jdText, fit }) {
  const problems = [];
  const schema = validateEvidence(raw);
  if (!schema.ok) return { ok: false, evidence: [], rationale: '', dropped: 0, problems: schema.errors.slice(0, 5) };
  const resumeN = normQuote(resumeText);
  const jdN = normQuote(jdText);
  const matched = new Map(fit.keywords.filter((k) => k.status === 'matched').map((k) => [normQuote(k.canonical), k.canonical]));
  let dropped = 0;
  const evidence = [];
  for (const item of schema.value.evidence) {
    const q = normQuote(item.resume_quote);
    if (!q || !resumeN.includes(q)) { dropped++; continue; } // check 2: quote grounding
    if (!matched.has(normQuote(item.claim))) { dropped++; continue; } // check 3: claim must be a matched keyword
    const jq = item.jd_quote && jdN.includes(normQuote(item.jd_quote)) ? item.jd_quote : '';
    evidence.push({ claim: sanitizeText(item.claim, 120), resume_quote: sanitizeText(item.resume_quote, 300), jd_quote: sanitizeText(jq, 300) });
  }
  // check 3, rationale side: it must not name a keyword that is unsupported or a red flag as if it were matched.
  const rationale = schema.value.rationale;
  const mentions = (c) => mentionsKeyword(c, rationale);
  const bad = fit.keywords.filter((k) => (k.status === 'unsupported' || k.status === 'redflag') && mentions(k.canonical));
  if (bad.length) problems.push(`rationale mentions keywords that are not matched: ${bad.slice(0, 3).map((k) => k.canonical).join(', ')}`);
  return { ok: problems.length === 0, evidence, rationale: sanitizeText(rationale, 600), dropped, problems };
}

// Check 4: reported verdict equals the recomputed one and is never above the no-model verdict.
export function checkConsistency({ reported, recomputed, noLlm }) {
  const rr = VERDICT_RANK[reported.verdict];
  const nr = VERDICT_RANK[noLlm.verdict];
  const consistent = reported.verdict === recomputed.verdict && rr <= nr;
  return { consistent, reportedRank: rr, noLlmRank: nr };
}
