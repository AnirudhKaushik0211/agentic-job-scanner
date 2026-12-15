// Regex heuristics that read posting details out of pasted job-description text. Pure, never throws.
// Every field is '' when unknown. The model (extract_posting) may refine company, title and location afterwards.
import { LIMITS } from './screen.mjs';
import { detectFundingStage } from './funding.mjs';
const NAME = "[A-Z][\\w&.'\\u2019-]*(?:\\s+[A-Z&][\\w&.'\\u2019-]*){0,4}";
const CUR = '(?:INR|Rs\\.?|\\u20B9|USD|US\\$|\\$|EUR|\\u20AC|\\u00A3|GBP)';
const NUM = '\\d[\\d,]*(?:\\.\\d+)?';
const UNIT = '(?:\\s?(?:k|lakhs?|lpa|lacs?|l|m|million)(?![a-z]))?';
const PERIOD = '(?:\\s?(?:per|/|a)\\s?(?:year|yr|annum|month|mo|hour|hr))?';
const RANGE = '\\s?(?:-|\\u2013|to)\\s?';
const AMOUNT = new RegExp(`(?:${CUR}\\s?${NUM}${UNIT}(?:${RANGE}(?:${CUR}\\s?)?${NUM}${UNIT})?|${NUM}(?:${RANGE}${NUM})?\\s?(?:lpa|lakhs?|lacs?)(?![a-z]))${PERIOD}`, 'i');
const LPA_ONLY = new RegExp(`${NUM}(?:${RANGE}${NUM})?\\s?(?:lpa|lakhs?|lacs?)(?![a-z])`, 'i');
const PAY_WORDS = /\b(?:salary|compensation|pay|ctc|remuneration|stipend|package|base)\b/i;
const EMPTY = Object.freeze({ company: '', title: '', location: '', payText: '', url: '', fundingStage: '' });
const clean = (s) => String(s || '').replace(/\s+/g, ' ').replace(/^[\s\-\u2013*\u2022:,.;]+|[\s\-\u2013*\u2022:,.;]+$/g, '').trim();
// Lines used for company and title patterns are cut to SCAN characters, so no pattern can run long on a 20,000 character line.
const SCAN = 400;
const GENERIC_FIRST = new Set(['the', 'this', 'us', 'you', 'your', 'our', 'them', 'job', 'role', 'team', 'company', 'position', 'opportunity', 'work', 'we', 'it', 'they', 'as', 'in', 'at', 'for', 'a', 'an', 'if', 'what', 'who', 'why', 'how', 'responsibilities', 'requirements', 'qualifications', 'benefits', 'join', 'overview', 'description', 'function', 'about', 'summary', 'working', 'choose', 'life', 'culture']);
const GENERIC_LAST = new Set(['role', 'job', 'team', 'function', 'company', 'description', 'overview', 'responsibilities', 'position', 'opportunity', 'us', 'you', 'requirements', 'qualifications', 'benefits']);
const VERBS = '(?:builds|provides|helps|makes|creates|offers|develops|operates|delivers|runs|empowers|(?:is|are)\\s+[a-z])';
const PAREN = '(?:\\s*[(\\[][^)\\]]{0,80}[)\\]])?';
// Trailing notes that are not part of a company name: bracketed notes, funding and listing phrases, legal suffixes.
const TAIL_NOTE = /\s*[(\[][^)\]]{0,100}[)\]]\s*$/;
const TAIL_FUNDING = /\s*(?:[-\u2013\u2014|:,]\s*|\s)(?:series\s+[a-k]\b.{0,60}|seed(?:\s+stage)?\b.{0,40}|(?:vc|venture|pe)[- ]backed\b.{0,40}|backed\s+by\b.{0,60}|funded\b.{0,40}|(?:nasdaq|nyse|bse|nse)\b.{0,20}|publicly\s+(?:listed|traded)\b.{0,20})$/i;
const TAIL_DESCRIPTOR = /\s*,\s*(?:an?|the)\s+[^,]{1,60}\s+company$/i;
const TAIL_LEGAL = /,?\s+(?:inc|llc|ltd|limited|corp|corporation|gmbh|plc|pvt\.?\s+ltd|private\s+limited)\.?$/i;
const TAIL_DASH = /\s+[-\u2013\u2014|]\s+[^-\u2013\u2014|]{1,60}$/;
function cleanCompany(s) {
  let n = clean(s);
  for (let i = 0; i < 4; i++) {
    const before = n;
    n = n.replace(TAIL_NOTE, '');
    n = n.replace(TAIL_FUNDING, '');
    n = n.replace(TAIL_DESCRIPTOR, '');
    n = n.replace(TAIL_LEGAL, '');
    n = clean(n);
    if (n === before) break;
  }
  // "Acme - Bengaluru office" style tails: keep only the part before the dash when the tail looks like a note.
  const dash = TAIL_DASH.exec(n);
  if (dash && /\b(?:series|funded|backed|office|hiring|careers|jobs|startup|unicorn)\b/i.test(dash[0])) n = clean(n.slice(0, dash.index));
  return n;
}
const goodName = (s) => {
  const n = cleanCompany(s);
  if (n.length < 2 || n.length > SCAN) return '';
  const w = n.toLowerCase().split(/\s+/);
  if (GENERIC_FIRST.has(w[0]) || /^you(?:'|\u2019)/.test(w[0]) || GENERIC_LAST.has(w[w.length - 1])) return '';
  return n;
};
const LABEL_SEP = '\\s*[:\\u2013\\u2014-]\\s*';
function labelledAll(lines, labels, accept) {
  const re = new RegExp(`^(?:${labels})${LABEL_SEP}(.+)$`, 'i');
  for (const l of lines) {
    const m = re.exec(l.replace(/^[-*\u2022]\s*/, ''));
    if (m && clean(m[1]) && (!accept || accept(clean(m[1])))) return clean(m[1]);
  }
  return '';
}
const labelled = (lines, labels) => labelledAll(lines, labels, null);
// A name taken from the start of free text: must be followed by the end, punctuation or a verb.
function leadName(s) {
  const m = new RegExp(`^(${NAME})(?=$|\\s*[,(:\\-\\u2013\\u2014|.]|\\s+${VERBS}|\\s+is\\b)`).exec(clean(s));
  return m ? goodName(m[1]) : '';
}
// Collects {name, score} candidates; the most specific consistent one wins.
function findCompany(lines) {
  const cands = [];
  const add = (name, score) => { if (name) cands.push({ name, score }); };
  const labelledName = labelledAll(lines, 'company(?:\\s+name)?|employer|organi[sz]ation|hiring\\s+company', (v) => Boolean(goodName(v)));
  if (labelledName) return goodName(labelledName);
  lines.forEach((l, i) => {
    let m = new RegExp(`^About\\s+the\\s+company${LABEL_SEP}(.+)$`, 'i').exec(l);
    if (m) add(leadName(m[1]), 90);
    if (/^About\s+(?:us|the\s+company|the\s+organi[sz]ation)\s*:?$/i.test(l) && lines[i + 1]) add(leadName(lines[i + 1]), 85);
    m = new RegExp(`^About\\s+(${NAME})\\s*:?$`).exec(l);
    if (m) add(goodName(m[1]), 80);
    m = new RegExp(`^(${NAME})\\s+Overview\\s*:?$`).exec(l);
    if (m) add(goodName(m[1]), 75);
    m = new RegExp(`^Why\\s+(${NAME})\\s*\\??$`).exec(l);
    if (m) add(goodName(m[1]), 70);
    m = new RegExp(`\\bAt\\s+(${NAME}),\\s+(?:we|our|you)\\b`).exec(l);
    if (m) add(goodName(m[1]), 70);
    m = new RegExp(`\\bJoin\\s+(${NAME})`).exec(l);
    if (m) add(goodName(m[1]), 60);
    m = new RegExp(`(${NAME})${PAREN}\\s+(?:is|are)\\s+(?:now\\s+)?(?:hiring|looking\\s+for|seeking)\\b`).exec(l);
    if (m) add(goodName(m[1]), 60);
    if (i < 8) {
      m = new RegExp(`^(${NAME})${PAREN}\\s+${VERBS}`).exec(l);
      if (m) add(goodName(m[1]), 55);
    }
  });
  if (!cands.length) return '';
  let best = cands.reduce((a, b) => (b.score > a.score ? b : a));
  // A longer candidate that extends the best name by whole words is more specific (TELUS -> TELUS Digital).
  for (const c of cands) {
    const a = best.name.toLowerCase();
    const b = c.name.toLowerCase();
    if (b.length > a.length && b.startsWith(`${a} `) && c.score >= best.score - 30) best = c;
  }
  return best.name;
}
const ROLE_WORD = /\b(?:manager|product|owner|analyst|associate|lead|specialist|strategist|engineer|consultant|director|program(?:me)?|operations|head|coordinator|officer|architect|designer|scientist|developer|executive|intern)\b/i;
const SECTION_HEADER = /^(?:about\s+(?:the\s+)?(?:job|role|us|company|team|you|function|position|opportunity|organi[sz]ation|this\s+\w+)|overview|job\s+description|description|responsibilities|key\s+responsibilities|requirements|qualifications|benefits|summary|role\s+overview|job\s+overview|the\s+role|what\s+you(?:'|\u2019)ll\s+do|who\s+you\s+are|why\s+.{1,40}|.{1,40}\s+(?:overview|description|responsibilities|requirements|qualifications|summary)|your\s+end\s+game|key\s+skills|skills)\s*[:.]?$/i;
function looksLikeTitle(s) {
  if (/^\s*[-*\u2022\d]/.test(s)) return false;
  const t = clean(s);
  if (t.length < 3 || t.length > 90) return false;
  if (SECTION_HEADER.test(t) || !ROLE_WORD.test(t)) return false;
  if (/[.!?]$/.test(t) || /^[-*\u2022]/.test(t) || /^[^:]{1,30}:\s/.test(t) || /:$/.test(t)) return false;
  if (/^(?:we|our|you|your|i|the|this|join|about|are|at)\b/i.test(t) || /\b(?:is|are|will|you|we)\b/.test(t) && t.split(/\s+/).length > 6) return false;
  return t.split(/\s+/).length <= 12;
}
const STOP = /\s+(?:in|within|on|at|for|to|who|with|that|reporting|based)\s+/i;
function sentenceTitle(lines) {
  const looking = /\b(?:looking\s+for|hiring|seeking|searching\s+for)\s+(?:an?|the)\s+([^.,;:!?\n]{3,100})/i;
  const asA = /\bas\s+an?\s+([^.,;:!?\n]{3,100}?),?\s+you(?:'ll|\u2019ll|\s+will)\b/i;
  for (const l of lines.slice(0, 60)) {
    for (const re of [looking, asA]) {
      const m = re.exec(l);
      if (!m) continue;
      const cand = clean(m[1].split(STOP)[0]);
      if (cand.length >= 3 && cand.length <= 80 && ROLE_WORD.test(cand) && cand.split(/\s+/).length <= 9) return cand;
    }
  }
  return '';
}
function firstLineForms(first) {
  if (!first || first.length > 120) return { title: '', company: '' };
  let m = /^(.{3,100}?)\s+(?:at|@)\s+([A-Z].{1,80})$/.exec(first);
  if (m) return { title: clean(m[1]), company: goodName(m[2]) };
  m = /^(.{3,100}?)\s+[-\u2013\u2014|]\s+(.{2,80})$/.exec(first);
  if (m) {
    const tail = clean(m[2]);
    const notCompany = /remote|hybrid|on-?site|full[- ]time|part[- ]time|contract|\d/i.test(tail);
    return { title: clean(m[1]), company: notCompany ? '' : goodName(tail) };
  }
  return { title: '', company: '' };
}
// Order: explicit label, "Title at Company" first line, a short role-like line near the top, then a sentence in the text.
function findTitle(lines, formTitle) {
  const t = labelledAll(lines, 'job\\s+title|position\\s+title|job\\s+role|title|position|role', (v) => !/[.!?]$/.test(v));
  if (t) return t;
  if (formTitle) return formTitle;
  for (const l of lines.slice(0, 4)) if (looksLikeTitle(l)) return clean(l);
  return sentenceTitle(lines);
}function findLocation(lines) {
  const l = labelled(lines, 'location|work\\s+location|office|based\\s+in');
  if (l) return l;
  for (const line of lines.slice(0, 60)) {
    const m = /(?<!\bno\s)(?<!\bnot\s)(?<!non-)\b(Remote|Hybrid|On-?site)\b/i.exec(line);
    if (m) return m[1][0].toUpperCase() + m[1].slice(1).toLowerCase();
  }
  return '';
}
function findUrl(text) {
  const m = /https?:\/\/[^\s<>"')\]]+/i.exec(text);
  if (!m) return '';
  const u = m[0].replace(/[.,;:!?]+$/, '');
  return u.length <= LIMITS.urlMax ? u : '';
}
function findPay(lines) {
  for (const l of lines) {
    if (!PAY_WORDS.test(l)) continue;
    const m = AMOUNT.exec(l);
    if (m) return clean(m[0]);
  }
  for (const l of lines) {
    const m = LPA_ONLY.exec(l);
    if (m) return clean(m[0]);
  }
  return '';
}
function findFunding(text) {
  return (detectFundingStage(text) || {}).stage || '';
}
const cap = (s, n) => String(s || '').slice(0, n).trim();
// Returns {company, title, location, payText, url, fundingStage}; each '' when unknown.
export function detectPosting(text) {
  try {
    if (typeof text !== 'string' || !text.trim()) return { ...EMPTY };
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const short = lines.map((l) => l.slice(0, SCAN));
    const forms = firstLineForms(short[0]);
    const title = findTitle(short, forms.title);
    const company = findCompany(short) || forms.company;
    return {
      company: cap(company, LIMITS.companyMax),
      title: cap(title, LIMITS.titleMax),
      location: cap(findLocation(lines), LIMITS.locationMax),
      payText: cap(findPay(lines), LIMITS.payTextMax),
      url: findUrl(text),
      fundingStage: findFunding(text),
    };
  } catch {
    return { ...EMPTY };
  }
}
