// Validators for every model output (invariant I3). Unknown keys are rejected; strings are length-capped.
import { FAMILIES } from './gates.mjs';
import { FUNDING_RANK } from './criteria.mjs';
import { sanitizeText } from './text.mjs';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function str(errors, path, v, max, { optional = false } = {}) {
  if (v === undefined || v === null) {
    if (optional) return '';
    errors.push(`${path}: required string`);
    return '';
  }
  if (typeof v !== 'string') {
    errors.push(`${path}: must be a string`);
    return '';
  }
  return sanitizeText(v, max);
}

function noExtra(errors, path, obj, allowed) {
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) errors.push(`${path}${k}: unknown key`);
}

const numOrNull = (errors, path, v) => {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1e10) {
    errors.push(`${path}: must be a non-negative number or null`);
    return null;
  }
  return v;
};

export const EXTRACTION_KEYS = ['company', 'title', 'location', 'min_years_experience', 'years_quote', 'min_pm_years', 'requires_pm_title', 'pay', 'role_family', 'seller_entity_signals', 'injection_suspected', 'funding_stage_recall'];

export function validateExtraction(raw) {
  const errors = [];
  if (!isObj(raw)) return { ok: false, errors: ['extraction: must be an object'], value: null };
  noExtra(errors, '', raw, EXTRACTION_KEYS);
  const value = {
    company: str(errors, 'company', raw.company, 120, { optional: true }),
    title: str(errors, 'title', raw.title, 200, { optional: true }),
    location: str(errors, 'location', raw.location, 120, { optional: true }),
    min_years_experience: numOrNull(errors, 'min_years_experience', raw.min_years_experience),
    years_quote: str(errors, 'years_quote', raw.years_quote, 300, { optional: true }),
    min_pm_years: numOrNull(errors, 'min_pm_years', raw.min_pm_years),
    requires_pm_title: raw.requires_pm_title,
    pay: null,
    role_family: raw.role_family,
    seller_entity_signals: [],
    injection_suspected: raw.injection_suspected,
    funding_stage_recall: null,
  };
  if (typeof value.requires_pm_title !== 'boolean') errors.push('requires_pm_title: must be a boolean');
  if (typeof value.injection_suspected !== 'boolean') errors.push('injection_suspected: must be a boolean');
  if (!FAMILIES.includes(value.role_family)) errors.push(`role_family: must be one of ${FAMILIES.join(', ')}`);
  if (raw.pay !== null && raw.pay !== undefined) {
    if (!isObj(raw.pay)) errors.push('pay: must be an object or null');
    else {
      noExtra(errors, 'pay.', raw.pay, ['currency', 'period', 'annual_min', 'annual_max', 'pay_quote']);
      if (!['year', 'month', 'hour', 'unknown'].includes(raw.pay.period)) errors.push('pay.period: must be year, month, hour or unknown');
      value.pay = {
        currency: str(errors, 'pay.currency', raw.pay.currency, 8),
        period: raw.pay.period,
        annual_min: numOrNull(errors, 'pay.annual_min', raw.pay.annual_min),
        annual_max: numOrNull(errors, 'pay.annual_max', raw.pay.annual_max),
        pay_quote: str(errors, 'pay.pay_quote', raw.pay.pay_quote, 300, { optional: true }),
      };
    }
  }
  if (raw.funding_stage_recall !== null && raw.funding_stage_recall !== undefined) {
    const fr = raw.funding_stage_recall;
    if (!isObj(fr)) errors.push('funding_stage_recall: must be an object or null');
    else {
      noExtra(errors, 'funding_stage_recall.', fr, ['stage', 'confidence', 'basis']);
      if (!RECALL_STAGES.includes(fr.stage)) errors.push(`funding_stage_recall.stage: must be one of ${RECALL_STAGES.join(', ')}`);
      if (!['low', 'medium', 'high'].includes(fr.confidence)) errors.push('funding_stage_recall.confidence: must be low, medium or high');
      value.funding_stage_recall = { stage: fr.stage, confidence: fr.confidence, basis: str(errors, 'funding_stage_recall.basis', fr.basis, 120, { optional: true }) };
    }
  }
  if (raw.seller_entity_signals !== undefined) {
    if (!Array.isArray(raw.seller_entity_signals) || raw.seller_entity_signals.length > 10 || raw.seller_entity_signals.some((s) => typeof s !== 'string')) {
      errors.push('seller_entity_signals: must be an array of up to 10 strings');
    } else value.seller_entity_signals = raw.seller_entity_signals.map((s) => sanitizeText(s, 80));
  }
  return { ok: errors.length === 0, errors, value: errors.length ? null : value };
}

export function validateEvidence(raw) {
  const errors = [];
  if (!isObj(raw)) return { ok: false, errors: ['evidence: must be an object'], value: null };
  noExtra(errors, '', raw, ['evidence', 'rationale']);
  const items = [];
  if (!Array.isArray(raw.evidence) || raw.evidence.length > 6) errors.push('evidence: must be an array of up to 6 items');
  else {
    raw.evidence.forEach((e, i) => {
      if (!isObj(e)) {
        errors.push(`evidence[${i}]: must be an object`);
        return;
      }
      noExtra(errors, `evidence[${i}].`, e, ['claim', 'resume_quote', 'jd_quote']);
      items.push({
        claim: str(errors, `evidence[${i}].claim`, e.claim, 120),
        resume_quote: str(errors, `evidence[${i}].resume_quote`, e.resume_quote, 300),
        jd_quote: str(errors, `evidence[${i}].jd_quote`, e.jd_quote, 300, { optional: true }),
      });
    });
  }
  const rationale = str(errors, 'rationale', raw.rationale, 600);
  return { ok: errors.length === 0, errors, value: errors.length ? null : { evidence: items, rationale } };
}

export const RECALL_STAGES = ['unknown', ...FUNDING_RANK.filter((r) => r !== 'none')];

export function validateRecall(raw) {
  const errors = [];
  if (!isObj(raw)) return { ok: false, errors: ['recall: must be an object'], value: null };
  noExtra(errors, '', raw, ['stage']);
  if (!RECALL_STAGES.includes(raw.stage)) errors.push(`stage: must be one of ${RECALL_STAGES.join(', ')}`);
  return { ok: errors.length === 0, errors, value: errors.length ? null : { stage: raw.stage } };
}

export function validateTailoring(raw) {
  const errors = [];
  if (!isObj(raw)) return { ok: false, errors: ['tailoring: must be an object'], value: null };
  noExtra(errors, '', raw, ['summary', 'summary_quotes', 'lines']);
  const summary = str(errors, 'summary', raw.summary, 300, { optional: true });
  const summaryQuotes = [];
  if (raw.summary_quotes !== undefined) {
    if (!Array.isArray(raw.summary_quotes) || raw.summary_quotes.length > 3 || raw.summary_quotes.some((q) => typeof q !== 'string')) errors.push('summary_quotes: must be an array of up to 3 strings');
    else summaryQuotes.push(...raw.summary_quotes.map((q) => sanitizeText(q, 300)));
  }
  const lines = [];
  if (!Array.isArray(raw.lines) || raw.lines.length > 8) errors.push('lines: must be an array of up to 8 items');
  else {
    raw.lines.forEach((l, i) => {
      if (!isObj(l)) {
        errors.push(`lines[${i}]: must be an object`);
        return;
      }
      noExtra(errors, `lines[${i}].`, l, ['resume_quote', 'keywords']);
      const keywords = [];
      if (l.keywords !== undefined) {
        if (!Array.isArray(l.keywords) || l.keywords.length > 5 || l.keywords.some((k) => typeof k !== 'string')) errors.push(`lines[${i}].keywords: must be an array of up to 5 strings`);
        else keywords.push(...l.keywords.map((k) => sanitizeText(k, 40)));
      }
      lines.push({ resume_quote: str(errors, `lines[${i}].resume_quote`, l.resume_quote, 300), keywords });
    });
  }
  return { ok: errors.length === 0, errors, value: errors.length ? null : { summary, summary_quotes: summaryQuotes, lines } };
}
export const VALIDATORS = { extract_posting: validateExtraction, build_evidence: validateEvidence, lookup_company_recall: validateRecall, tailor_resume: validateTailoring };
