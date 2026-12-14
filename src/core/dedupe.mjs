// Dedupe against the owner's seen lines. Port of the scan script's dedupe with renamed statuses.
// seenLines: [{file, n, text}]. Returns {status: 'new'|'repeat'|'different_role', line: {file,n}|null, note}.
import { escapeRegex } from './text.mjs';

export const TITLE_CLASS = (t) => {
  t = String(t).toLowerCase();
  if (/associate product manager|\bapm\b/.test(t)) return 'apm';
  if (/technical product manager|\btpm\b/.test(t)) return 'tpm';
  if (/product owner/.test(t)) return 'po';
  if (/analyst/.test(t)) return 'analyst';
  if (/product manager|\bpm\b|product management/.test(t)) return 'pm';
  return 'other';
};

const GENERIC = new Set(['product', 'manager', 'associate', 'analyst', 'owner', 'technical', 'ai', 'i', 'ii', 'iii', 'the', 'of', 'and', 'for', 'india', 'bengaluru', 'bangalore', 'remote', 'sr', 'senior', 'pm', 'apm', 'a', 'in', 'to', 'with', 'new', 'team', 'hybrid', 'ops', 'operations', 'business', 'growth', 'management', 'based', 'platform']);

const ref = (l) => ({ file: l.file, n: l.n });

// company: {name, aliases?}; posting: {id?, title}. Aliases default to [] (file and web sources have no companies entry).
export function dedupe(company, posting, seenLines) {
  const logs = (seenLines || []).map((l) => ({ ...l, low: String(l.text ?? '').toLowerCase() }));
  const names = [String(company.name || '').replace(/\(.*?\)/g, '').trim(), ...(company.aliases || [])].filter(Boolean);
  const nameRes = names.map((n) => new RegExp('(^|[^a-z0-9])' + escapeRegex(n.toLowerCase()) + '([^a-z0-9]|$)'));
  const coLines = logs.filter((l) => nameRes.some((r) => r.test(l.low)));
  const id = posting.id == null ? '' : String(posting.id);
  const idHit = id.length > 5 ? logs.find((l) => l.low.includes(id.toLowerCase())) : null;
  if (idHit) return { status: 'repeat', line: ref(idHit), note: `job id already in ${idHit.file}:${idHit.n}` };
  if (!coLines.length) return { status: 'new', line: null, note: '' };
  const ntitle = String(posting.title).toLowerCase().replace(/\s+/g, ' ');
  const cls = TITLE_CLASS(posting.title);
  const toks = ntitle.split(/[^a-z0-9]+/).filter((w) => w && !GENERIC.has(w) && w.length > 2);
  for (const l of coLines) {
    const clsLine = TITLE_CLASS(l.text);
    if (l.low.includes(ntitle)) return { status: 'repeat', line: ref(l), note: `same title already in ${l.file}:${l.n}` };
    const hits = toks.filter((w) => new RegExp('\\b' + escapeRegex(w) + '\\b').test(l.low));
    if (clsLine === cls && cls !== 'other' && ((toks.length && hits.length) || !toks.length)) {
      return { status: 'repeat', line: ref(l), note: `similar role already in ${l.file}:${l.n}` };
    }
  }
  const l = coLines[0];
  return { status: 'different_role', line: ref(l), note: `company is in the logs (${coLines.length} line(s), e.g. ${l.file}:${l.n}) but not for this role` };
}
