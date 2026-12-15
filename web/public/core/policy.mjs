// Decision policy (design section 8). Pure. Model values can only tighten a verdict (invariant I1).
import { levelGate, pmYearsReq, requiresPmTitle, roleFamily, parsePay, titleGate, injectionSuspected, mergeFamily, FAMILIES } from './gates.mjs';
import { FUNDING_RANK } from './criteria.mjs';
import { normKey, normQuote, escapeRegex } from './text.mjs';

export const VERDICT_RANK = { Skip: 0, Stretch: 1, Apply: 2 };

// ---------- facts ----------
export function regexFacts(posting, criteria) {
  const text = posting.text || '';
  const lv = levelGate(`${posting.title}\n${text}`, criteria);
  return {
    years: lv.maxMin,
    yearsStated: lv.stated,
    pmYears: pmYearsReq(text),
    requiresPmTitle: requiresPmTitle(posting.title, text),
    family: roleFamily(posting.title),
    pay: parsePay(posting),
    title: titleGate(posting.title || ''),
    titleMissing: Boolean(posting.titleMissing),
    injection: injectionSuspected(text),
  };
}

const quoteInText = (quote, text) => Boolean(quote) && normQuote(text).includes(normQuote(quote));

// Merge regex facts with a validated model extraction (or null). Every override is noted.
// Numeric requirements take the stricter value; pay can only tighten (design review finding 4).
export function mergeFacts(rx, model, posting, criteria) {
  const notes = [];
  const facts = {
    years: rx.years,
    pmYears: rx.pmYears,
    requiresPmTitle: rx.requiresPmTitle,
    family: rx.family,
    pay: { stated: rx.pay.stated, annualInr: rx.pay.annualInr, source: rx.pay.stated ? 'regex' : 'none' },
    title: rx.title,
    titleMissing: rx.titleMissing,
    injection: rx.injection,
    signals: [],
    notes,
    modelPay: null,
  };
  if (!model) return facts;
  const text = posting.text || '';
  const wantsYears = (model.min_years_experience || 0) > 0 || (model.min_pm_years || 0) > 0;
  if (wantsYears) {
    if (!quoteInText(model.years_quote, text)) notes.push('model years discarded: quote not found in posting');
    else {
      if ((model.min_years_experience || 0) !== rx.years) notes.push('years: regex and model disagree, stricter value used');
      facts.years = Math.max(facts.years, model.min_years_experience || 0);
      facts.pmYears = Math.max(facts.pmYears, model.min_pm_years || 0);
    }
  }
  if (model.requires_pm_title && !facts.requiresPmTitle) {
    facts.requiresPmTitle = true;
    notes.push('requires_pm_title set by model');
  }
  const fam = mergeFamily(rx.family, model.role_family, criteria);
  if (fam !== rx.family) notes.push('role family tightened by model');
  facts.family = fam;
  facts.signals = model.seller_entity_signals || [];
  facts.injection = facts.injection || Boolean(model.injection_suspected);
  const mp = model.pay;
  if (!rx.pay.stated && mp && /^INR$/i.test(mp.currency) && mp.period === 'year' && typeof mp.annual_max === 'number' && quoteInText(mp.pay_quote, text)) {
    facts.modelPay = { annualInr: mp.annual_max };
    if (mp.annual_max < criteria.payFloorAnnualInr) {
      facts.pay = { stated: true, annualInr: mp.annual_max, source: 'model' };
      notes.push('pay below floor per model (unverified)');
    } else notes.push('pay per model, unverified; not used to loosen the verdict');
  } else if (mp && !rx.pay.stated) notes.push('model pay ignored (not annual INR with a posting quote)');
  return facts;
}

// ---------- conflict (rule 2) ----------
const entityRe = (e) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(normKey(e))}(?![\\p{L}\\p{N}])`, 'u');

// Returns {entry, where} or null. extra: optional {entry, where} from outside rules (e.g. a scan-source exclusion).
export function matchConflict({ criteria, company, aliases = [], text, signals = [], extra = null }) {
  const names = [company, ...aliases].map(normKey).filter(Boolean);
  const head = normKey(String(text || '').slice(0, 500));
  const full = normKey(text);
  for (const entity of criteria.conflict.entities) {
    const re = entityRe(entity);
    if (names.some((n) => re.test(n))) return { entry: entity, where: 'company name' };
    if (re.test(head)) return { entry: entity, where: 'posting head' };
    if (signals.some((s) => re.test(normKey(s)))) return { entry: entity, where: 'model signal' };
  }
  for (const phrase of criteria.conflict.phrases) {
    if (full.includes(normKey(phrase))) return { entry: phrase, where: 'posting text' };
  }
  return extra;
}

// ---------- funding ----------
const CLASS_RANK = { fail: 'none', late: 'd-plus', acquired: 'established', listed: 'listed', established: 'established' };
const frank = (r) => FUNDING_RANK.indexOf(r);

// Precedence: config > user (posting.fundingStage) > jd-text > public > model > none.
// entry: companies.json entry or null; jdStage: {stage, phrase} from the JD text; publicStage: 'listed'|'established'|null;
// recall: validated {stage, confidence, basis} or null (unverified, never raises or Skips a verdict).
export function resolveFunding({ entry, posting, recall, jdStage = null, publicStage = null }) {
  if (entry) {
    if (entry.fundingClass === 'excluded') return { source: 'config', rank: null, passFalse: false, excluded: true, verified: true };
    const rank = CLASS_RANK[entry.fundingClass] || null;
    const passFalse = entry.fundingPass === false;
    const verified = rank !== null || entry.fundingPass === true || passFalse;
    return { source: 'config', rank, passFalse, excluded: false, verified };
  }
  if (posting.fundingStage && frank(posting.fundingStage) > 0) return { source: 'user', rank: posting.fundingStage, passFalse: false, excluded: false, verified: true };
  if (jdStage && jdStage.stage && frank(jdStage.stage) > 0) return { source: 'jd-text', rank: jdStage.stage, passFalse: false, excluded: false, verified: true, phrase: jdStage.phrase || '' };
  if (publicStage && frank(publicStage) > 0) return { source: 'public', rank: publicStage, passFalse: false, excluded: false, verified: true };
  if (recall && recall.stage !== 'unknown' && frank(recall.stage) > 0) return { source: 'model', rank: recall.stage, passFalse: false, excluded: false, verified: false, confidence: recall.confidence || null, basis: recall.basis || '' };
  return { source: 'none', rank: null, passFalse: false, excluded: false, verified: false };
}

// ---------- decide ----------
// input: {criteria, facts, dedupe, conflict, funding, fit|null, lowConfidence, degraded, forcedSkip}
export function decide({ criteria, facts, dedupe, conflict, funding, fit, lowConfidence = false, degraded = false, forcedSkip = null }) {
  const skip = (rule, reason) => ({ verdict: 'Skip', rule, reasons: [reason], caps: [] });
  if (forcedSkip) return skip('0', forcedSkip);
  if (dedupe && dedupe.status === 'repeat') return skip('1', `already in seen log (${dedupe.line.file}:${dedupe.line.n})`);
  if (conflict) return skip('2', `conflict list entry "${conflict.entry}" matched in ${conflict.where}`);
  if (funding.excluded) return skip('2', 'excluded in companies file');
  if (facts.years >= criteria.skipAtYears) return skip('3', `JD requires ${facts.years}+ years (skip at ${criteria.skipAtYears})`);
  if (!facts.title.pass) return skip('3b', `title: ${facts.title.why}`);
  if (facts.requiresPmTitle && !criteria.hasPmTitle) return skip('4', 'JD requires a product manager title');
  if (facts.pmYears > criteria.pmYears && facts.pmYears - criteria.pmYears >= criteria.skipOverBy) {
    return skip('4', `JD requires ${facts.pmYears}+ years of product experience (criteria pmYears ${criteria.pmYears})`);
  }
  if (facts.pay.stated && facts.pay.annualInr < criteria.payFloorAnnualInr) {
    return skip('5', `stated pay ~INR ${(facts.pay.annualInr / 1e5).toFixed(1)} LPA is below the floor${facts.pay.source === 'model' ? ' (per model, unverified)' : ''}`);
  }
  if (criteria.minFundingStage !== 'any') {
    if (funding.passFalse) return skip('6', 'company fails the funding rule in the companies file');
    if (funding.verified && funding.rank !== null && frank(funding.rank) < frank(criteria.minFundingStage)) {
      return skip('6', `funding ${funding.rank} is below minimum ${criteria.minFundingStage}`);
    }
  }
  const inPref = criteria.preferredRoleFamilies.includes(facts.family);
  const inStretch = criteria.stretchRoleFamilies.includes(facts.family);
  // Without a title the role family is unknown: do not Skip on it, but the verdict cannot be Apply.
  if (!inPref && !inStretch && !facts.titleMissing) {
    return skip('7', facts.family === 'other' ? 'title not classified' : `role family ${facts.family} is not in the preferred or stretch lists`);
  }
  if (fit && fit.fitPct < criteria.stretchMinFit) return skip('8', `fit ${fit.fitPct}% is below stretchMinFit ${criteria.stretchMinFit}`);

  const caps = [];
  if (facts.years >= criteria.stretchAtYears) caps.push(`JD requires ${facts.years}+ years (stretch at ${criteria.stretchAtYears})`);
  if (!inPref && inStretch) caps.push(`role family ${facts.family} is a stretch family`);
  if (fit && fit.fitPct < criteria.applyMinFit) caps.push(`fit ${fit.fitPct}% is below applyMinFit ${criteria.applyMinFit}`);
  if (facts.titleMissing) caps.push('title not detected');
  if (criteria.minFundingStage !== 'any' && !funding.verified) caps.push('funding unknown or unverified');
  if (lowConfidence) caps.push('thin posting: low confidence');
  if (!facts.pay.stated && criteria.payUnstated === 'stretch') caps.push('pay not stated');
  if (!fit) caps.push('fit not computed');
  if (fit && !fit.keywords.some((k) => k.status === 'matched')) caps.push('no matched keyword in the fit');
  if (degraded) caps.push('degraded run (model unavailable or budget reached)');
  if (caps.length) return { verdict: 'Stretch', rule: '9', reasons: caps, caps };
  return { verdict: 'Apply', rule: '10', reasons: [`fit ${fit ? fit.fitPct : '?'}% and every gate passed`], caps: [] };
}

export const isHardSkip = (d) => d.verdict === 'Skip' && ['0', '1', '2', '3', '3b', '4', '5', '6', '7'].includes(d.rule);
export const FAMILY_LIST = FAMILIES;
