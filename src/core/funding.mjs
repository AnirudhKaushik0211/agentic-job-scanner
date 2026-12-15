// Funding-stage hints read from posting text. Pure, no I/O, isomorphic. Never throws.
// A JD claim is only as trustworthy as the JD itself; the source label ('jd-text') shows that to the user.
import { FUNDING_RANK } from './criteria.mjs';
export const UNKNOWN_COMPANY = 'Unknown company';
const LETTER = { A: 'a', B: 'b', C: 'c', D: 'd-plus', E: 'd-plus', F: 'd-plus', G: 'd-plus', H: 'd-plus' };
const EXPERIENCE = /\b(?:experience|worked|working|exposure|background)\b/i;
const CLIENT_WORDS = /\b(?:clients?|customers?|serves?|serving|partner(?:s|ing)?|work(?:ing)?\s+with|advis\w+|consult\w+|for|with)\b/i;
const SERIES = /\b(?:Series|SERIES|series)[\s-]+([A-H])\b/g;
const SEED = /\b(?:pre-)?seed[\s-]+(?:stage|funded|round|funding|backed|startup)\b/gi;
const LISTED = [
  /\b(?:NYSE|NASDAQ)\b/gi,
  /\b(?:NSE|BSE|LSE|TSX)\s*:\s*[A-Z][A-Z0-9.&-]{0,9}\b/g,
  /\b(?:listed|traded)\s+(?:on|in)\s+(?:the\s+)?(?:NSE|BSE|LSE|TSX|NYSE|NASDAQ|(?:[\w&.-]+\s+){0,3}stock\s+exchange)\b/gi,
  /\bpublicly[- ](?:traded|listed)\b/gi,
];
const FORTUNE = [
  /\b(?:is|are|we(?:'re|\u2019re|\s+are)|as)\s+(?:an?\s+|the\s+)?(?:[\w-]+\s+){0,2}Fortune\s+(?:100|500)\b/gi,
  /\bFortune\s+(?:100|500)\s+(?:company|firm|corporation|enterprise|employer)\b/gi,
];
const UNICORN = /\bunicorn\s+(?:startup|company)\b/gi;
const BOOTSTRAPPED = /\bbootstrapped\b/i;
const YC = /\b(?:YC|Y\s*Combinator)[\s-]+backed\b|\bbacked\s+by\s+(?:YC|Y\s*Combinator)\b/i;
const rank = (s) => FUNDING_RANK.indexOf(s);
const phraseOf = (s) => String(s).replace(/\s+/g, ' ').trim().slice(0, 40);
// Text of the same sentence that sits up to `n` characters before index i.
const before = (text, i, n) => text.slice(Math.max(0, i - n), i).split(/[.!?\n]/).pop();
export function detectFundingStage(text) {
  try {
    if (typeof text !== 'string' || !text) return null;
    let best = null;
    const take = (stage, m) => {
      if (!best || rank(stage) > rank(best.stage)) best = { stage, phrase: phraseOf(m[0]), hint: null };
    };
    for (const m of text.matchAll(SERIES)) {
      if (EXPERIENCE.test(before(text, m.index, 40))) continue;
      const pre = /pre[-\s]$/i.test(text.slice(Math.max(0, m.index - 4), m.index));
      if (pre) take('seed', { 0: text.slice(m.index - 4, m.index + m[0].length) });
      else take(LETTER[m[1]], m);
    }
    for (const m of text.matchAll(SEED)) if (!EXPERIENCE.test(before(text, m.index, 40))) take('seed', m);
    for (const re of LISTED) for (const m of text.matchAll(re)) take('listed', m);
    for (const re of FORTUNE) {
      for (const m of text.matchAll(re)) if (!CLIENT_WORDS.test(before(text, m.index, 60))) take('established', m);
    }
    for (const m of text.matchAll(UNICORN)) if (!EXPERIENCE.test(before(text, m.index, 40))) take('d-plus', m);
    if (best) return best;
    const b = BOOTSTRAPPED.exec(text);
    if (b) return { stage: null, phrase: phraseOf(b[0]), hint: 'bootstrapped' };
    const y = YC.exec(text);
    if (y) return { stage: null, phrase: phraseOf(y[0]), hint: 'yc-backed' };
    return null;
  } catch {
    return null;
  }
}
