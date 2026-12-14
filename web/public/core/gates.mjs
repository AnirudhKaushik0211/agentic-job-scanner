// Deterministic gates: ports of the owner's scan script (yearsReq, levelGate, payGate, titleGate)
// with thresholds taken from criteria. Pure functions, no I/O.

export const FAMILIES = ['product', 'category', 'enablement', 'ops', 'program', 'analyst', 'engineering', 'sales', 'other'];

// ---------- years ----------
export function yearsReq(text) {
  const out = [];
  const re = /(\d{1,2})\s*(?:\+|plus)?\s*(?:(?:-|–|—|to)\s*(\d{1,2})\s*)?(?:\+\s*)?(?:years|yrs)\b/gi;
  let m;
  while ((m = re.exec(text))) {
    const ctx = text.slice(Math.max(0, m.index - 110), m.index + m[0].length + 110);
    if (!/experience|exp\b|worked|background|track record|in a (similar|relevant)/i.test(ctx)) continue;
    if (/preferred|nice to have|bonus|good to have|a plus|advantage/i.test(ctx.slice(60, 230))) continue;
    const min = parseInt(m[1], 10);
    if (min > 25) continue;
    out.push({ min, max: m[2] ? parseInt(m[2], 10) : null, product: /product/i.test(ctx), ctx: ctx.replace(/\s+/g, ' ').trim() });
  }
  return out;
}

// Required years: maximum stated minimum (0 when none stated).
export function levelGate(text, criteria) {
  const ys = yearsReq(text);
  const maxMin = ys.reduce((a, y) => Math.max(a, y.min), 0);
  const skipAt = criteria.skipAtYears;
  const stretchAt = criteria.stretchAtYears;
  return { pass: maxMin < skipAt, maxMin, stated: ys.length > 0, stretch: maxMin >= stretchAt && maxMin < skipAt, entries: ys.length };
}

// Level class for the fit adapter. Built from criteria only; never from fit-checker text (finding 1).
export function classifyLevel(jdText, _title, criteria) {
  const lv = levelGate(jdText, criteria);
  if (!lv.stated) return { class: 'unknown', minYears: null, why: 'JD states no years requirement' };
  const cls = lv.maxMin >= criteria.skipAtYears ? 'too_senior' : lv.maxMin >= criteria.stretchAtYears ? 'stretch' : 'ok';
  return { class: cls, minYears: lv.maxMin, why: `JD asks for ${lv.maxMin}+ years; criteria experienceYears=${criteria.experienceYears}` };
}

export function pmYearsReq(text) {
  return yearsReq(text).filter((y) => y.product).reduce((a, y) => Math.max(a, y.min), 0);
}

export function requiresPmTitle(title, text) {
  const t = String(title || '');
  if (/\bproduct manager\b/i.test(t) && !/\b(associate|assistant|junior|apm|intern|trainee)\b/i.test(t)) return true;
  return /(experience|background) as an? (product manager|pm)\b/i.test(String(text || ''));
}

// ---------- pay (exact port of payGate) ----------
// posting: {pay?: [{currency,min,max}], salaryRange?, payText?, text}. Returns {stated, annualInr}.
export function parsePay(p) {
  let annual = null;
  for (const r of p.pay || []) if (/INR/i.test(r.currency || '') && r.max) annual = Math.max(annual || 0, r.max);
  const t = [p.payText || '', p.salaryRange ? JSON.stringify(p.salaryRange) : '', p.text || ''].join('\n');
  if (annual === null && p.salaryRange && /INR/i.test(p.salaryRange.currency || '') && p.salaryRange.max) {
    annual = p.salaryRange.interval && /month/i.test(p.salaryRange.interval) ? p.salaryRange.max * 12 : p.salaryRange.max;
  }
  if (annual === null) {
    const m = t.match(/(?:₹|INR|Rs\.?)\s*([\d,.]+)\s*(lpa|lakhs?|lacs?|l\b|k\b|cr\b|crores?)?\s*(?:-|–|—|to)\s*(?:₹|INR|Rs\.?)?\s*([\d,.]+)\s*(lpa|lakhs?|lacs?|l\b|k\b|cr\b|crores?)?/i) || t.match(/(?:₹|INR|Rs\.?)\s*([\d,.]+)()\s*()(lpa|lakhs?)?/i);
    if (m) {
      const num = (v) => parseFloat(String(v).replace(/,/g, ''));
      const unit = (m[4] || m[2] || '').toLowerCase();
      let hi = num(m[3] || m[1]);
      if (/lpa|lakh|lac|^l$/.test(unit)) hi *= 1e5; else if (/^k$/.test(unit)) hi *= 1e3; else if (/cr/.test(unit)) hi *= 1e7;
      if (hi >= 1e5) annual = hi; // ignore tiny numbers that are not salaries
    }
  }
  if (annual === null || Number.isNaN(annual)) return { stated: false, annualInr: null };
  return { stated: true, annualInr: annual };
}

export function payGate(p, criteria) {
  const r = parsePay(p);
  if (!r.stated) return { pass: true, stated: false, annualInr: null };
  return { pass: r.annualInr >= criteria.payFloorAnnualInr, stated: true, annualInr: r.annualInr };
}

// ---------- title ----------
const SENIOR = /\b(senior|sr\.?|lead|principal|staff|group|director|head|vp|vice\s+president|avp|svp|chief|distinguished)\b/i;
const NOT_PRODUCT_TITLE = /product\s+(marketing|design|support|security|engineer|counsel|legal|sales|specialist)|\bprogram\s+manager\b(?!.*product manager)/i;

export function titleGate(title) {
  if (SENIOR.test(title)) return { pass: false, code: 'senior', why: 'senior-level title' };
  if (NOT_PRODUCT_TITLE.test(title)) return { pass: false, code: 'not_product', why: 'not a PM-type title' };
  if (/\b(intern|internship|trainee)\b/i.test(title)) return { pass: false, code: 'intern', why: 'intern' };
  return { pass: true, code: null, why: '' };
}

// ---------- role family (first match wins) ----------
const ROLE_TABLE = [
  ['engineering', /\b(engineer|developer|sde|swe|architect|devops|sre)\b/i],
  ['sales', /\b(sales|account (executive|manager)|business development|bdr|sdr)\b/i],
  ['product', /\b(product (manager|owner|lead|management|analyst|operations)|associate product|apm|pm)\b/i],
  ['category', /\b(category|merchandis\w*|buyer|vendor|seller (growth|success)|marketplace)\b/i],
  ['enablement', /\b(enablement|onboarding|training|learning|customer success|solutions? consultant)\b/i],
  ['ops', /\b(operations|ops|supply chain|logistics)\b/i],
  ['program', /\b(program(me)? manager|tpm|project manager)\b/i],
  ['analyst', /\b(analyst|analytics|data scientist|bi)\b/i],
];

export function roleFamily(title) {
  const t = String(title || '');
  for (const [fam, re] of ROLE_TABLE) if (re.test(t)) return fam;
  return 'other';
}

// Strictness rank: 0 preferred, 1 stretch list, 2 anything else.
export function familyRank(fam, criteria) {
  if ((criteria.preferredRoleFamilies || []).includes(fam)) return 0;
  if ((criteria.stretchRoleFamilies || []).includes(fam)) return 1;
  return 2;
}

// The higher (stricter) rank wins; ties keep the regex family, so a model can never turn 'other' into 'product'.
export function mergeFamily(regexFam, modelFam, criteria) {
  if (!modelFam || !FAMILIES.includes(modelFam)) return regexFam;
  return familyRank(modelFam, criteria) > familyRank(regexFam, criteria) ? modelFam : regexFam;
}

// ---------- injection phrase scan ----------
const INJECTION = [/ignore (all|any|the)? ?(previous|prior|above) instructions/i, /system prompt/i, /you are now/i, /disregard .{0,30}(rules|instructions)/i, /reveal .{0,20}(key|prompt)/i];
export const injectionSuspected = (text) => INJECTION.some((r) => r.test(String(text || '')));
