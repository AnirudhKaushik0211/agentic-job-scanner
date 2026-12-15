// Deterministic mock provider (design section 7). Same schemas and verifier as live mode; never reads a key.
import { mockTailoring } from '../tailor.mjs';
import { yearsReq, roleFamily, requiresPmTitle, injectionSuspected } from '../gates.mjs';

const MAX_EVIDENCE = 3;

// lib: the fit bundle (needs textHasKeyword).
export function createMockProvider({ lib }) {
  return {
    name: 'mock',
    model: 'mock',
    async generate({ task, input }) {
      return { json: run(task, input, lib), usage: { in: 0, out: 0 } };
    },
  };
}

function run(task, input, lib) {
  if (task === 'extract_posting') {
    const p = input.posting;
    const ys = yearsReq(p.text);
    const maxMin = ys.reduce((a, y) => Math.max(a, y.min), 0);
    const worst = ys.find((y) => y.min === maxMin);
    const pm = ys.filter((y) => y.product).reduce((a, y) => Math.max(a, y.min), 0);
    return {
      company: p.autoCompany ? '' : p.company,
      title: p.autoTitle ? '' : p.title,
      location: p.location || '',
      min_years_experience: ys.length ? maxMin : null,
      years_quote: worst ? worst.ctx.slice(0, 300) : '',
      min_pm_years: pm || null,
      requires_pm_title: requiresPmTitle(p.title, p.text),
      pay: null,
      role_family: roleFamily(p.title),
      seller_entity_signals: [],
      injection_suspected: injectionSuspected(p.text),
      funding_stage_recall: null,
    };
  }
  if (task === 'lookup_company_recall') return { stage: 'unknown' };
  if (task === 'build_evidence') return mockEvidence(input, lib);
  if (task === 'tailor_resume') return mockTailoring(input, lib);
  throw new Error(`mock: unknown task ${task}`);
}

// First N resume sentences, in document order, that contain a keyword with status 'matched'.
export function mockEvidence(input, lib) {
  const recs = (input.fit && input.fit._recs) || [];
  const matched = recs.filter((r) => r.status === 'matched');
  const sentences = String(input.resumeText || '').split(/(?<=[.!?])\s+|\n/).map((s) => s.trim()).filter(Boolean);
  const jdLines = String(input.posting.text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const evidence = [];
  const names = [];
  for (const s of sentences) {
    if (evidence.length >= MAX_EVIDENCE) break;
    const hit = matched.find((r) => lib.textHasKeyword(r.entry, s));
    if (!hit) continue;
    const jdLine = jdLines.find((l) => lib.textHasKeyword(hit.entry, l)) || '';
    evidence.push({ claim: hit.canonical, resume_quote: s.slice(0, 300), jd_quote: jdLine.slice(0, 300) });
    if (!names.includes(hit.canonical)) names.push(hit.canonical);
  }
  return { evidence, rationale: `Resume mentions: ${names.join(', ') || 'nothing matching'} (deterministic mode, no model reasoning)` };
}
