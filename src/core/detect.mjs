// Regex heuristics that read posting details out of pasted job-description text. Pure, never throws.
// Every field is '' when unknown. The model (extract_posting) may refine company, title and location afterwards.
import { LIMITS } from './screen.mjs';
const NAME = "[A-Z][\\w&.'\\u2019-]*(?:\\s+[A-Z&][\\w&.'\\u2019-]*){0,4}";
const NOT_NAMES = new Set(['the', 'this', 'us', 'you', 'your', 'our', 'them', 'job', 'role', 'team', 'company', 'position', 'opportunity', 'work', 'we', 'it', 'they', 'as', 'in', 'at', 'for', 'a', 'an', 'if', 'what', 'who', 'why', 'how', 'responsibilities', 'requirements', 'qualifications', 'benefits']);
const HEADERS = /^(?:job\s+description|description|overview|about|responsibilities|requirements|qualifications|benefits|summary|key\s+responsibilities|what\s+you(?:'|\u2019)ll\s+do|who\s+you\s+are)\b/i;
const CUR = '(?:INR|Rs\\.?|\\u20B9|USD|US\\$|\\$|EUR|\\u20AC|\\u00A3|GBP)';
const NUM = '\\d[\\d,]*(?:\\.\\d+)?';
const UNIT = '(?:\\s?(?:k|lakhs?|lpa|lacs?|l|m|million)(?![a-z]))?';
const PERIOD = '(?:\\s?(?:per|/|a)\\s?(?:year|yr|annum|month|mo|hour|hr))?';
const RANGE = '\\s?(?:-|\\u2013|to)\\s?';
const AMOUNT = new RegExp(`(?:${CUR}\\s?${NUM}${UNIT}(?:${RANGE}(?:${CUR}\\s?)?${NUM}${UNIT})?|${NUM}(?:${RANGE}${NUM})?\\s?(?:lpa|lakhs?|lacs?)(?![a-z]))${PERIOD}`, 'i');
const LPA_ONLY = new RegExp(`${NUM}(?:${RANGE}${NUM})?\\s?(?:lpa|lakhs?|lacs?)(?![a-z])`, 'i');
const PAY_WORDS = /\b(?:salary|compensation|pay|ctc|remuneration|stipend|package|base)\b/i;
const STAGE_BY_LETTER = { a: 'a', b: 'b', c: 'c', d: 'd-plus', e: 'd-plus', f: 'd-plus', g: 'd-plus', h: 'd-plus' };
const STAGE_RANK = ['seed', 'a', 'b', 'c', 'd-plus'];
const EMPTY = Object.freeze({ company: '', title: '', location: '', payText: '', url: '', fundingStage: '' });
const clean = (s) => String(s || '').replace(/\s+/g, ' ').replace(/^[\s\-\u2013*\u2022:,.;]+|[\s\-\u2013*\u2022:,.;]+$/g, '').trim();
const goodName = (s) => {
  const n = clean(s);
  if (n.length < 2 || NOT_NAMES.has(n.split(/\s+/)[0].toLowerCase())) return '';
  return n;
};
function labelled(lines, labels) {
  const re = new RegExp(`^(?:${labels})\\s*[:\\u2013-]\\s*(.+)$`, 'i');
  for (const l of lines) {
    const m = re.exec(l.replace(/^[-*\u2022]\s*/, ''));
    if (m && clean(m[1])) return clean(m[1]);
  }
  return '';
}
function findCompany(lines) {
  const l1 = labelled(lines, 'company(?:\\s+name)?|employer|organi[sz]ation|hiring\\s+company');
  if (l1) return l1;
  for (const l of lines) {
    const m = new RegExp(`^About\\s+(${NAME})\\s*:?$`).exec(l);
    if (m && goodName(m[1])) return goodName(m[1]);
  }
  const hiring = new RegExp(`(${NAME})\\s+(?:is|are)\\s+(?:now\\s+)?(?:hiring|looking\\s+for|seeking)\\b`);
  for (const l of lines) {
    const m = hiring.exec(l);
    if (m && goodName(m[1])) return goodName(m[1]);
  }
  for (const l of lines) {
    const m = new RegExp(`\\bJoin\\s+(${NAME})`).exec(l);
    if (m && goodName(m[1])) return goodName(m[1]);
  }
  const verb = new RegExp(`^(${NAME})\\s+(?:builds|provides|helps|makes|creates|offers|develops|operates|delivers|runs|empowers|is\\s+a|is\\s+an)\\b`);
  for (const l of lines.slice(0, 8)) {
    const m = verb.exec(l);
    if (m && goodName(m[1])) return goodName(m[1]);
  }
  return '';
}
const isHeaderLine = (l) => HEADERS.test(l) || /^(?:join|we|our|about)\b/i.test(l) || /:\s*$/.test(l) || /^.{1,30}:\s/.test(l);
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
function findTitle(lines, formTitle) {
  const t = labelled(lines, 'job\\s+title|title|position|role');
  if (t) return t;
  if (formTitle) return formTitle;
  for (const l of lines.slice(0, 3)) {
    if (isHeaderLine(l) || /^[-*\u2022]/.test(l)) continue;
    if (l.length < 3 || l.length > 80 || /[.!?]$/.test(l) || l.split(/\s+/).length > 10) continue;
    return clean(l);
  }
  return '';
}
function findLocation(lines) {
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
  let best = -1;
  for (const m of text.matchAll(/\bseries\s+([A-H])\b/gi)) best = Math.max(best, STAGE_RANK.indexOf(STAGE_BY_LETTER[m[1].toLowerCase()]));
  if (best >= 0) return STAGE_RANK[best];
  if (/\b(?:NASDAQ|NYSE)\b|publicly[- ](?:traded|listed)/i.test(text)) return 'listed';
  if (/\b(?:pre-)?seed[- ](?:stage|funded|round|funding)\b|\b(?:pre-)?seed\s+startup\b/i.test(text)) return 'seed';
  return '';
}
const cap = (s, n) => String(s || '').slice(0, n).trim();
// Returns {company, title, location, payText, url, fundingStage}; each '' when unknown.
export function detectPosting(text) {
  try {
    if (typeof text !== 'string' || !text.trim()) return { ...EMPTY };
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const forms = firstLineForms(lines[0]);
    const title = findTitle(lines, forms.title);
    const company = findCompany(lines) || forms.company;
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
