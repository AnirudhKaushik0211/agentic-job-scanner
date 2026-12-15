// Resume tailoring with code-enforced grounding (invariants I3, I6). Pure.
// The model may only point at existing resume lines. Code keeps a suggestion when its quote is a verbatim
// substring of the resume, outputs the original resume line, and derives the gaps itself.
import { validateTailoring } from './schemas.mjs';
import { normQuote, sanitizeText, escapeRegex } from './text.mjs';
import { mentionsKeyword } from './verify.mjs';
export const MIN_QUOTE = 15;
const MAX_MOCK_LINES = 6;
export const resumeLines = (text) => String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
function gapsOf(fit) {
  const out = [];
  for (const k of (fit && fit.keywords) || []) {
    if (k.status === 'unsupported' && (k.section === 'required' || k.section === 'responsibilities') && !out.includes(k.canonical)) out.push(k.canonical);
  }
  return out;
}
const inResume = (word, resumeText) => new RegExp(`(?<![A-Za-z0-9])${escapeRegex(word)}(?![A-Za-z0-9])`, 'i').test(resumeText);
// The one generated sentence must be supported by the resume: verbatim quotes, no new numbers, every content word
// present in the resume, and no mention of a keyword the resume does not show.
const FUNCTION_WORDS = new Set(['a', 'an', 'the', 'and', 'or', 'with', 'in', 'of', 'on', 'for', 'to', 'at', 'by', 'who', 'that', 'is', 'are', 'was', 'were', 'has', 'have', 'had', 'as', 'from', 'across', 'using', 'while']);
function summaryOk(summary, quotes, resumeText, resumeN, fit) {
  if (!summary) return false;
  if (!quotes.length) return false;
  for (const q of quotes) {
    const n = normQuote(q);
    if (n.length < MIN_QUOTE || !resumeN.includes(n)) return false;
  }
  const resumeNums = new Set(resumeText.match(/\d+/g) || []);
  for (const d of summary.match(/\d+/g) || []) if (!resumeNums.has(d)) return false;
  // Every word must appear in the resume (whole word, any case) unless it is a plain function word. This also
  // covers lowercase and first-word claims such as titles, seniority, certifications or tools.
  const words = summary.match(/[A-Za-z][A-Za-z0-9+#]*/g) || [];
  for (const w of words) if (!FUNCTION_WORDS.has(w.toLowerCase()) && !inResume(w, resumeText)) return false;
  for (const k of fit.keywords || []) if (k.status !== 'matched' && mentionsKeyword(k.canonical, summary)) return false;
  return true;
}
// Returns {ok, summary, lines:[{text, quote, keywords}], gaps, tailoredText, dropped}.
export function verifyTailoring({ raw, resumeText, fit }) {
  const rl = resumeLines(resumeText);
  const gaps = gapsOf(fit);
  const schema = validateTailoring(raw);
  if (!schema.ok) return { ok: false, summary: '', lines: [], gaps, tailoredText: rl.join('\n'), dropped: 0 };
  const rlN = rl.map(normQuote);
  const resumeN = normQuote(resumeText);
  const matched = new Map((fit.keywords || []).filter((k) => k.status === 'matched').map((k) => [normQuote(k.canonical), k.canonical]));
  let dropped = 0;
  const used = new Set();
  const lines = [];
  for (const item of schema.value.lines) {
    const q = normQuote(item.resume_quote);
    const idx = q.length >= MIN_QUOTE ? rlN.findIndex((l) => l.includes(q)) : -1;
    if (idx < 0) { dropped++; continue; }
    if (used.has(idx)) continue;
    used.add(idx);
    const keywords = [];
    for (const k of item.keywords) {
      const canon = matched.get(normQuote(k));
      if (canon && !keywords.includes(canon)) keywords.push(canon);
    }
    lines.push({ text: rl[idx], quote: item.resume_quote, keywords });
  }
  let summary = '';
  if (schema.value.summary) {
    if (summaryOk(schema.value.summary, schema.value.summary_quotes, resumeText, resumeN, fit)) summary = sanitizeText(schema.value.summary, 300);
    else dropped++;
  }
  const parts = [];
  if (summary) parts.push(`Suggested summary (review before use): ${summary}`);
  for (const l of lines) parts.push(l.text);
  rl.forEach((l, i) => { if (!used.has(i)) parts.push(l); });
  return { ok: true, summary, lines, gaps, tailoredText: parts.join('\n'), dropped };
}
// Deterministic tailoring in the model's reply shape: resume lines ranked by how many matched keywords they show.
export function mockTailoring({ fit, resumeText }, lib) {
  const recs = ((fit && fit._recs) || []).filter((r) => r.status === 'matched');
  const scored = resumeLines(resumeText).map((line, i) => {
    const hits = recs.filter((r) => lib.textHasKeyword(r.entry, line));
    return { line, i, count: hits.length, keywords: [...new Set(hits.map((h) => h.canonical))].slice(0, 5) };
  });
  const top = scored.filter((s) => s.count > 0).sort((a, b) => b.count - a.count || a.i - b.i).slice(0, MAX_MOCK_LINES);
  return { summary: '', summary_quotes: [], lines: top.map((s) => ({ resume_quote: s.line.slice(0, 300), keywords: s.keywords })) };
}
