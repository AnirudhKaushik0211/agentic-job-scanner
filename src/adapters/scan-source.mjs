// `scan` source: loads the owner's scan.cjs/lib.cjs via createRequire and applies the same candidate pipeline as
// its main() (design D5, review finding 3). It never calls main(). The only network access is through lib.cjs,
// to the four public ATS hosts.
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export class ScanUnavailable extends Error {}

const ATS = ['greenhouse', 'lever', 'ashby', 'smartrecruiters'];
const TOKEN_RE = /^[A-Za-z0-9_.-]{1,80}$/;
const NEEDED = ['normalise', 'locationGate', 'BROAD_TITLE', 'EXCLUDE_COMPANY', 'htmlToText', 'get', 'fetchBoard'];

export function loadScanModules(scannerDir) {
  if (!scannerDir || !existsSync(join(scannerDir, 'scan.cjs')) || !existsSync(join(scannerDir, 'lib.cjs'))) {
    throw new ScanUnavailable('scan source unavailable: set scanner.dir in config/config.json (see README)');
  }
  const req = createRequire(join(scannerDir, 'x.cjs'));
  let scan;
  try {
    scan = req(join(scannerDir, 'scan.cjs'));
  } catch {
    throw new ScanUnavailable('scan source unavailable: scan.cjs could not be loaded');
  }
  const missing = NEEDED.filter((k) => scan[k] === undefined);
  if (missing.length) throw new ScanUnavailable('scan source unavailable: scan.cjs does not export the required names (apply the two-line importability edit)');
  return scan;
}

// Returns {postings, companies, notExamined, manual[], warnings[], counts}. Order: companies file order, then posting order.
export async function loadScanPostings({ scannerDir, companiesPath, maxPostings, scan }) {
  const mod = scan || loadScanModules(scannerDir);
  const file = companiesPath && existsSync(companiesPath) ? companiesPath : join(scannerDir, 'companies.json');
  const warnings = [];
  if (!(companiesPath && existsSync(companiesPath))) warnings.push('companies list read from scanner.dir (no config/companies.json)');
  let companies;
  try {
    companies = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new ScanUnavailable('scan source unavailable: companies file is missing or not valid JSON');
  }
  const manual = [];
  const counts = { listed: companies.length, excluded: 0, failedFunding: 0, notOnAts: 0, fetchFailed: 0, invalid: 0 };
  const all = [];
  for (const c of companies) {
    if (mod.EXCLUDE_COMPANY.test(c.name) || c.fundingClass === 'excluded') { counts.excluded++; continue; }
    if (c.fundingPass === false) { counts.failedFunding++; continue; }
    if (!c.ats) { counts.notOnAts++; manual.push(c.name); continue; }
    if (!ATS.includes(c.ats) || !TOKEN_RE.test(String(c.token || ''))) {
      counts.invalid++;
      warnings.push(`companies entry skipped: unsupported ats or invalid token (${String(c.name).slice(0, 60)})`);
      continue;
    }
    const r = await mod.fetchBoard(c.ats, c.token);
    if (r.status !== 200 || !r.jobs) { counts.fetchFailed++; warnings.push(`fetch failed for ${String(c.name).slice(0, 60)} (HTTP ${r.status})`); continue; }
    for (const j of r.jobs) {
      const p = mod.normalise(c, j);
      if (!p) continue;
      if (!mod.locationGate(p)) continue;
      if (!mod.BROAD_TITLE.test(p.title) || /\b(intern|internship)\b/i.test(p.title)) continue;
      const posting = {
        company: c.name, title: p.title, text: p.text || '', url: p.applyUrl || p.url || '', location: (p.locations || []).join(' | '),
        id: String(p.id), payText: p.payText || undefined, pay: p.pay, salaryRange: p.salaryRange,
        _scan: { ats: c.ats, token: c.token, id: String(p.id), needsDetail: Boolean(p.needsDetail) },
      };
      if (p.needsDetail) posting.text = (await fetchDetail(mod, posting)) || '';
      all.push(posting);
    }
  }
  const kept = maxPostings ? all.slice(0, maxPostings) : all;
  return { postings: kept, companies, notExamined: all.length - kept.length, manual, warnings, counts };
}

// SmartRecruiters lists carry no description; fetch the detail for the few postings that pass the filters.
async function fetchDetail(mod, posting) {
  const { token, id } = posting._scan;
  try {
    const dr = await mod.get(`https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(token)}/postings/${encodeURIComponent(id)}`);
    const dj = JSON.parse(dr.body);
    const s = (dj.jobAd && dj.jobAd.sections) || {};
    if (dj.postingUrl) posting.url = dj.postingUrl;
    return mod.htmlToText(Object.values(s).map((x) => (x.title ? x.title + '\n' : '') + (x.text || '')).join('\n\n'));
  } catch {
    return '';
  }
}

export function makeRefetch(scan) {
  return async (posting) => (posting._scan && posting._scan.needsDetail ? fetchDetail(scan, posting) : null);
}
