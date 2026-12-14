// Fit adapter (design D7). Wraps the vendored deterministic engine (via the generated bundle) without I/O.
// Output is sanitised: upstream free text (evidence, labels, why) is dropped because it can carry strings
// that are not grounded in the user's resume (design review finding 1).
import { classifyLevel } from './gates.mjs';

function deepMergeKnown(base, over) {
  if (!over || typeof over !== 'object') return base;
  for (const k of Object.keys(over)) {
    if (!(k in base)) continue; // only into keys that exist in the defaults
    const b = base[k];
    const o = over[k];
    if (b && typeof b === 'object' && !Array.isArray(b) && o && typeof o === 'object' && !Array.isArray(o)) deepMergeKnown(b, o);
    else base[k] = o;
  }
  return base;
}

const PENALTY_LABELS = [
  [/^Red flags/, 'red flags in the JD'],
  [/^Deep-vertical/, 'deep vertical domain preferred'],
  [/^Title-transfer/, 'title-transfer discount'],
];
const penaltyLabel = (reason) => (PENALTY_LABELS.find(([re]) => re.test(reason)) || [null, 'penalty'])[1];

// lib: the fit-checker bundle (or an equivalent module with the same exports).
export function makeScoreFit(lib) {
  const sharedTaxonomy = structuredClone(lib.defaults.keywords).keywords;
  lib.compileTaxonomy(sharedTaxonomy);
  const sharedRules = structuredClone(lib.defaults.rules);

  return function scoreFit({ jdText, title, company, resumeText, criteria }) {
    const hasOverride = criteria.fitRulesOverride && Object.keys(criteria.fitRulesOverride).length > 0;
    const rules = hasOverride ? deepMergeKnown(structuredClone(lib.defaults.rules), criteria.fitRulesOverride) : sharedRules;
    const jd = lib.parseJd({ text: jdText, company, title }, rules);
    const recs = lib.extractKeywords(jd, sharedTaxonomy);
    const profile = {
      totalYears: criteria.experienceYears,
      hasPmTitle: criteria.hasPmTitle,
      education: (criteria.education || []).map((e) => ({ degree: e.degree, school: e.school || '', notes: e.notes || '' })),
      certifications: (criteria.certifications || []).map((name) => ({ name, aliases: [] })),
      tools: {},
      domains: {},
      evidence: [],
      forbiddenClaims: [],
      location: criteria.locationLabel || '',
      locationAliases: criteria.locationAliases || [],
      languages: criteria.languages || [],
    };
    // The level comes from criteria, never from the engine's detectLevel (its MBA-path shortcut writes
    // "candidate has an MBA" whatever the profile says).
    const lvl = classifyLevel(jdText, title, criteria);
    const level = { class: lvl.class, minYears: lvl.minYears, phrases: [], titleSeniorWord: null, pmSpecific: false, why: lvl.why };
    const gates = lib.evaluateGates(jd, profile, rules, level);
    const direction = lib.detectDirection(jd, rules);
    const redFlags = lib.detectRedFlags(jd, rules);
    const withStatus = recs.map((k) => ({ ...k, status: lib.classifyKeyword(k, resumeText) }));
    const fit = lib.computeFit({ gates, keywords: withStatus, direction, level, redFlags, profile }, rules);

    const out = {
      fitPct: fit.score,
      keywords: withStatus.map((k) => ({ id: k.id, canonical: k.canonical, section: k.section, status: k.status })),
      gates: gates.map((g) => ({ requirement: g.requirement, required: Boolean(g.required), status: g.status })),
      level: { class: lvl.class, why: lvl.why },
      direction: { class: direction.class },
      redFlags: redFlags.map((r) => ({ label: r.label })),
      breakdown: fit.breakdown.map((b) => ({ component: b.component, weight: b.weight, score01: b.score01 })),
      penalties: fit.penalties.map((p) => ({ reason: penaltyLabel(p.reason), points: p.points })),
    };
    // Compiled keyword records for the mock provider (textHasKeyword needs rec.entry). Not serialisable on purpose.
    Object.defineProperty(out, '_recs', { value: withStatus, enumerable: false });
    return out;
  };
}
