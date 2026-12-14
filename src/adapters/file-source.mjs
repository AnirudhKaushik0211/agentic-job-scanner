// `file` source: a .json array or a directory of .md files with simple front matter (design section 12).
// Unknown keys reject the entry. A bad entry is reported as JD_INVALID and the run continues.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, basename } from 'node:path';

export const MAX_ENTRIES = 200;
const KEYS = ['company', 'title', 'text', 'url', 'location', 'id', 'payText', 'fundingStage'];
const FRONT_KEYS = ['company', 'title', 'url', 'id', 'location', 'payText', 'fundingStage'];
const STAGES = ['seed', 'a', 'b', 'c', 'd-plus', 'listed', 'established'];

export class SourceError extends Error {}

// Returns {entry|null, fields[]} where fields lists the offending field names.
export function validateEntry(raw) {
  const fields = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { entry: null, fields: ['(entry)'] };
  for (const k of Object.keys(raw)) if (!KEYS.includes(k)) fields.push(k);
  const s = (k, min, max, req) => {
    const v = raw[k];
    if (v === undefined || v === null) {
      if (req) fields.push(k);
      return undefined;
    }
    if (typeof v !== 'string') { fields.push(k); return undefined; }
    const t = v.trim();
    if (t.length < min || t.length > max) { fields.push(k); return undefined; }
    return t;
  };
  const entry = {
    company: s('company', 1, 120, true),
    title: s('title', 1, 200, true),
    text: s('text', 80, 20000, true),
    url: s('url', 1, 500, false),
    location: s('location', 1, 120, false),
    id: s('id', 1, 80, false),
    payText: s('payText', 1, 200, false),
    fundingStage: s('fundingStage', 1, 20, false),
  };
  if (entry.url !== undefined && !/^https?:\/\//i.test(entry.url)) fields.push('url');
  if (entry.fundingStage !== undefined && !STAGES.includes(entry.fundingStage)) fields.push('fundingStage');
  for (const k of Object.keys(entry)) if (entry[k] === undefined) delete entry[k];
  return fields.length ? { entry: null, fields: [...new Set(fields)] } : { entry, fields: [] };
}

export function parseFrontMatter(src) {
  const lines = String(src).replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines[0].trim() !== '---') return { error: 'front matter must start with ---' };
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
  if (end < 0) return { error: 'front matter has no closing ---' };
  const raw = {};
  const bad = [];
  for (const line of lines.slice(1, end)) {
    if (!line.trim()) continue;
    const m = line.match(/^([A-Za-z]+):\s*(.*)$/);
    if (!m || !FRONT_KEYS.includes(m[1])) { bad.push(m ? m[1] : '(line)'); continue; }
    raw[m[1]] = m[2].trim();
  }
  raw.text = lines.slice(end + 1).join('\n').trim();
  return { raw, bad };
}

export function loadFilePostings(input) {
  let st;
  try {
    st = statSync(input);
  } catch {
    throw new SourceError('--input path does not exist');
  }
  const items = []; // {ref, raw, bad[]}
  if (st.isDirectory()) {
    const files = readdirSync(input).filter((f) => f.toLowerCase().endsWith('.md')).sort();
    if (files.length > MAX_ENTRIES) throw new SourceError(`input directory has more than ${MAX_ENTRIES} files`);
    for (const f of files) {
      const fm = parseFrontMatter(readFileSync(join(input, f), 'utf8'));
      if (fm.error) items.push({ ref: f, raw: null, bad: ['(front matter)'] });
      else items.push({ ref: f, raw: fm.raw, bad: fm.bad });
    }
  } else {
    let data;
    try {
      data = JSON.parse(readFileSync(input, 'utf8'));
    } catch {
      throw new SourceError('--input is not valid JSON');
    }
    if (!Array.isArray(data)) throw new SourceError('--input JSON must be an array');
    if (data.length > MAX_ENTRIES) throw new SourceError(`input has more than ${MAX_ENTRIES} entries`);
    data.forEach((raw, i) => items.push({ ref: `${basename(input)}#${i + 1}`, raw, bad: [] }));
  }
  const postings = [];
  const rejects = [];
  const warnings = [];
  const ids = new Set();
  for (const it of items) {
    const v = it.raw ? validateEntry(it.raw) : { entry: null, fields: [] };
    const fields = [...new Set([...it.bad, ...v.fields])];
    if (!v.entry || fields.length) {
      rejects.push({ ref: it.ref, code: 'JD_INVALID', fields });
      continue;
    }
    if (v.entry.id !== undefined) {
      if (ids.has(v.entry.id)) {
        warnings.push(`duplicate id in input (${it.ref}); first entry kept`);
        continue;
      }
      ids.add(v.entry.id);
    }
    postings.push(v.entry);
  }
  return { postings, rejects, warnings };
}
