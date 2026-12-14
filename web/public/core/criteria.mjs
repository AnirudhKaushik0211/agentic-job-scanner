// Criteria schema, defaults and strict validation. Pure. Unknown keys are rejected.
import { FAMILIES } from './gates.mjs';

export const FUNDING_STAGES = ['any', 'seed', 'a', 'b', 'c', 'd-plus', 'listed', 'established'];
// Rank order for the funding rule: none < seed < a < b < c < d-plus < listed < established.
export const FUNDING_RANK = ['none', 'seed', 'a', 'b', 'c', 'd-plus', 'listed', 'established'];

// Shipped example values; they belong to no real person.
export const DEFAULT_CRITERIA = Object.freeze({
  experienceYears: 3,
  hasPmTitle: false,
  pmYears: 0,
  skipAtYears: 6,
  stretchAtYears: 5,
  skipOverBy: 1,
  minFundingStage: 'c',
  payFloorAnnualInr: 1200000,
  payUnstated: 'stretch',
  preferredRoleFamilies: ['product'],
  stretchRoleFamilies: ['category', 'ops', 'enablement'],
  // Calibrated in Spike 0 (see test/fit.test.mjs): the fit engine scores a strong full-keyword match about 62-65\n  // for a candidate without the target title (20% transfer discount), a partial match about 44 and a mostly\n  // unsupported posting about 26. Apply from 55, Skip below 30.
  applyMinFit: 55,
  stretchMinFit: 30,
  conflict: { entities: [], phrases: [] },
  education: [],
  certifications: [],
  languages: [],
  locationAliases: [],
  locationLabel: '',
  fitRulesOverride: {},
});

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function checkNumber(errors, key, v, min, max, int) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max || (int && !Number.isInteger(v))) {
    errors.push(`${key}: must be ${int ? 'an integer' : 'a number'} from ${min} to ${max}`);
    return false;
  }
  return true;
}

function checkStrings(errors, key, v, maxItems, maxLen) {
  if (!Array.isArray(v) || v.length > maxItems || v.some((s) => typeof s !== 'string' || s.length === 0 || s.length > maxLen)) {
    errors.push(`${key}: must be an array of up to ${maxItems} non-empty strings of up to ${maxLen} characters`);
    return false;
  }
  return true;
}

function checkEnumList(errors, key, v, allowed, maxItems) {
  if (!Array.isArray(v) || v.length > maxItems || v.some((s) => !allowed.includes(s))) {
    errors.push(`${key}: must be an array (max ${maxItems}) of ${allowed.join(', ')}`);
    return false;
  }
  return true;
}

// profile: 'cli' (default) or 'web' (rejects fitRulesOverride, caps size at 4 KB).
// Returns {errors[], warnings[], value}. value is only meaningful when errors is empty.
export function validate(input, { profile = 'cli' } = {}) {
  const errors = [];
  const warnings = [];
  if (input === undefined || input === null) input = {};
  if (!isObj(input)) return { errors: ['criteria: must be an object'], warnings, value: null };
  if (profile === 'web' && JSON.stringify(input).length > 4096) errors.push('criteria: must be 4 KB or smaller');
  const known = Object.keys(DEFAULT_CRITERIA);
  for (const k of Object.keys(input)) if (!known.includes(k)) errors.push(`${k}: unknown key`);
  if (profile === 'web' && 'fitRulesOverride' in input) errors.push('fitRulesOverride: not allowed in the web profile');
  const v = { ...structuredClone(DEFAULT_CRITERIA), ...structuredClone(input) };

  checkNumber(errors, 'experienceYears', v.experienceYears, 0, 40, false);
  if (typeof v.hasPmTitle !== 'boolean') errors.push('hasPmTitle: must be a boolean');
  checkNumber(errors, 'pmYears', v.pmYears, 0, 40, false);
  const okSkip = checkNumber(errors, 'skipAtYears', v.skipAtYears, 1, 40, true);
  const okStretch = checkNumber(errors, 'stretchAtYears', v.stretchAtYears, 1, 40, true);
  if (okSkip && okStretch && v.skipAtYears <= v.stretchAtYears) errors.push('skipAtYears: must be greater than stretchAtYears');
  checkNumber(errors, 'skipOverBy', v.skipOverBy, 0, 10, false);
  if (!FUNDING_STAGES.includes(v.minFundingStage)) errors.push(`minFundingStage: must be one of ${FUNDING_STAGES.join(', ')}`);
  checkNumber(errors, 'payFloorAnnualInr', v.payFloorAnnualInr, 0, 1e8, false);
  if (!['pass', 'stretch'].includes(v.payUnstated)) errors.push('payUnstated: must be pass or stretch');
  checkEnumList(errors, 'preferredRoleFamilies', v.preferredRoleFamilies, FAMILIES, 9);
  checkEnumList(errors, 'stretchRoleFamilies', v.stretchRoleFamilies, FAMILIES, 9);
  const okApply = checkNumber(errors, 'applyMinFit', v.applyMinFit, 0, 100, false);
  const okStr = checkNumber(errors, 'stretchMinFit', v.stretchMinFit, 0, 100, false);
  if (okApply && okStr && v.stretchMinFit >= v.applyMinFit) errors.push('stretchMinFit: must be less than applyMinFit');

  if (!isObj(v.conflict) || Object.keys(v.conflict).some((k) => !['entities', 'phrases'].includes(k))) {
    errors.push('conflict: must be an object with only entities and phrases');
    v.conflict = { entities: [], phrases: [] };
  } else {
    v.conflict = { entities: v.conflict.entities ?? [], phrases: v.conflict.phrases ?? [] };
    checkStrings(errors, 'conflict.entities', v.conflict.entities, 50, 80);
    checkStrings(errors, 'conflict.phrases', v.conflict.phrases, 50, 80);
  }

  // education: validated array of {degree, school, notes}, at most 10 entries (design review finding 1).
  if (!Array.isArray(v.education) || v.education.length > 10 || v.education.some((e) => !isObj(e) || Object.keys(e).some((k) => !['degree', 'school', 'notes'].includes(k)) || typeof e.degree !== 'string' || e.degree.length > 80 || ['school', 'notes'].some((k) => e[k] !== undefined && (typeof e[k] !== 'string' || e[k].length > 80)))) {
    errors.push('education: must be an array (max 10) of {degree, school, notes} strings of up to 80 characters');
  }
  checkStrings(errors, 'certifications', v.certifications, 50, 80);
  checkStrings(errors, 'languages', v.languages, 50, 80);
  checkStrings(errors, 'locationAliases', v.locationAliases, 50, 80);
  if (typeof v.locationLabel !== 'string' || v.locationLabel.length > 80) errors.push('locationLabel: must be a string of up to 80 characters');
  if (!isObj(v.fitRulesOverride)) errors.push('fitRulesOverride: must be an object');

  if (!errors.length && v.conflict.entities.length === 0 && v.conflict.phrases.length === 0) {
    warnings.push('conflict guardrail is OFF: criteria.conflict has no entities or phrases');
  }
  return { errors, warnings, value: errors.length ? null : v };
}
