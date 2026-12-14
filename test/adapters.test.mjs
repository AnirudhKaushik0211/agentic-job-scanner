import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadResumeText, InputError } from '../src/adapters/resume-docx.mjs';
import { readSeenLines } from '../src/adapters/logs.mjs';
import { createRunStore } from '../src/adapters/run-store.mjs';
import { loadScanModules, loadScanPostings, makeRefetch, ScanUnavailable } from '../src/adapters/scan-source.mjs';
import { writeDocx } from './helpers/make-docx.mjs';
import { ROOT } from './helpers/env.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'ad-'));
const rm = (d) => rmSync(d, { recursive: true, force: true });

test('resume-docx reads the committed sample .docx and a generated one, read-only', () => {
  const sample = loadResumeText(join(ROOT, 'samples', 'resume.docx'));
  assert.ok(sample.includes('Python and SQL'));
  assert.equal(sample, readFileSync(join(ROOT, 'samples', 'resume.txt'), 'utf8').trimEnd());
  const d = tmp();
  try {
    writeDocx(join(d, 'r.docx'), ['A & B <tag>', 'x'.repeat(250)]);
    const t = loadResumeText(join(d, 'r.docx'));
    assert.ok(t.startsWith('A & B <tag>'));
  } finally { rm(d); }
});

test('resume-docx rejects missing, tiny, huge and corrupt files', () => {
  const d = tmp();
  try {
    assert.throws(() => loadResumeText(join(d, 'none.docx')), InputError);
    writeDocx(join(d, 'tiny.docx'), ['short']);
    assert.throws(() => loadResumeText(join(d, 'tiny.docx')), /200 to 20,000/);
    writeDocx(join(d, 'huge.docx'), ['y'.repeat(20001)]);
    assert.throws(() => loadResumeText(join(d, 'huge.docx')), /200 to 20,000/);
    writeFileSync(join(d, 'bad.docx'), 'not a zip at all');
    assert.throws(() => loadResumeText(join(d, 'bad.docx')), /could not be read/);
  } finally { rm(d); }
});

test('logs adapter reads non-empty lines with file and line number, warns on missing files', () => {
  const d = tmp();
  try {
    writeFileSync(join(d, 'tracker.md'), 'one\n\n  \nthree\r\nfour');
    const r = readSeenLines([join(d, 'tracker.md'), join(d, 'gone.md')]);
    assert.deepEqual(r.lines.map((l) => `${l.file}:${l.n}`), ['tracker.md:1', 'tracker.md:4', 'tracker.md:5']);
    assert.equal(r.warnings.length, 1);
  } finally { rm(d); }
});

test('run store: unique trail names and a report file', () => {
  const d = tmp();
  try {
    const s = createRunStore({ runsDir: join(d, 'runs'), date: '2026-01-15' });
    const a = s.writeTrail({ company: 'A', title: 'B' }, { n: 1 });
    const b = s.writeTrail({ company: 'A', title: 'B' }, { n: 2 });
    assert.notEqual(a, b);
    s.writeReport('# r');
    assert.deepEqual(readdirSync(join(d, 'runs', '2026-01-15')).sort(), ['REPORT.md', a, b].sort());
  } finally { rm(d); }
});

// ---- scan source with a fake scanner folder (no network, no real scan.cjs) ----
function fakeScanner() {
  const d = tmp();
  const boards = {
    one: [
      { id: 'a1', title: 'Associate Product Manager', locations: ['Springfield'], text: 'x'.repeat(120) },
      { id: 'a2', title: 'Product Intern', locations: ['Springfield'], text: 'x'.repeat(120) },
      { id: 'a3', title: 'Warehouse Lead', locations: ['Springfield'], text: 'x'.repeat(120) },
      { id: 'a4', title: 'Product Analyst', locations: ['Elsewhere'], text: 'x'.repeat(120) },
      { id: 'a5', title: 'Product Owner', locations: ['Springfield'], text: 'y'.repeat(120) },
    ],
    two: [{ id: 'b1', title: 'Product Manager', locations: ['Springfield'], needsDetail: true }],
  };
  writeFileSync(join(d, 'boards.json'), JSON.stringify(boards));
  writeFileSync(join(d, 'lib.cjs'), 'module.exports = {};\n');
  writeFileSync(join(d, 'scan.cjs'), `
const boards = require('./boards.json');
module.exports = {
  normalise: (c, j) => ({ company: c.name, ats: c.ats, id: String(j.id), title: j.title, locations: j.locations || [], remote: false, url: 'https://example.com/' + j.id, text: j.text || '', pay: [], needsDetail: !!j.needsDetail }),
  locationGate: (p) => (/springfield/i.test(p.locations.join(' ')) ? 'Springfield' : null),
  BROAD_TITLE: /product/i,
  EXCLUDE_COMPANY: /^megacorp\\b/i,
  htmlToText: (s) => String(s),
  get: async () => ({ status: 200, body: JSON.stringify({ postingUrl: 'https://example.com/detail', jobAd: { sections: { a: { title: 'About', text: 'detail text for the role '.repeat(6) } } } }) }),
  fetchBoard: async (ats, token) => (token === 'broken' ? { status: 500 } : { status: 200, jobs: boards[token] || [] }),
};
`);
  writeFileSync(join(d, 'companies.json'), JSON.stringify([
    { name: 'Alpha', ats: 'greenhouse', token: 'one', fundingPass: true, fundingClass: 'listed' },
    { name: 'MegaCorp', ats: 'greenhouse', token: 'one', fundingPass: true },
    { name: 'Failing Funding', ats: 'lever', token: 'one', fundingPass: false },
    { name: 'No Board', fundingPass: true },
    { name: 'Bad Token', ats: 'lever', token: '../etc', fundingPass: true },
    { name: 'Weird Ats', ats: 'workday', token: 'x', fundingPass: true },
    { name: 'Broken', ats: 'ashby', token: 'broken', fundingPass: true },
    { name: 'Beta', ats: 'smartrecruiters', token: 'two', fundingPass: true },
  ]));
  return d;
}

test('scan source: importability check and clear errors when unavailable', () => {
  assert.throws(() => loadScanModules(undefined), (e) => e instanceof ScanUnavailable && /scanner\.dir/.test(e.message));
  const d = tmp();
  try {
    assert.throws(() => loadScanModules(d), ScanUnavailable);
    writeFileSync(join(d, 'scan.cjs'), 'module.exports = {};');
    writeFileSync(join(d, 'lib.cjs'), 'module.exports = {};');
    assert.throws(() => loadScanModules(d), /does not export/);
  } finally { rm(d); }
});

test('scan candidate pipeline: company skips, location, title, intern, order, detail fetch (finding 3)', async () => {
  const d = fakeScanner();
  try {
    const r = await loadScanPostings({ scannerDir: d, companiesPath: null, maxPostings: 50 });
    assert.deepEqual(r.postings.map((p) => `${p.company}:${p.id}`), ['Alpha:a1', 'Alpha:a5', 'Beta:b1']);
    assert.equal(r.counts.excluded, 1);
    assert.equal(r.counts.failedFunding, 1);
    assert.equal(r.counts.notOnAts, 1);
    assert.equal(r.counts.invalid, 2);
    assert.equal(r.counts.fetchFailed, 1);
    assert.deepEqual(r.manual, ['No Board']);
    assert.ok(r.postings[2].text.includes('detail text'));
    assert.equal(r.postings[2].url, 'https://example.com/detail');
    assert.equal(r.notExamined, 0);
    assert.ok(r.warnings.some((w) => /unsupported ats or invalid token/.test(w)));
  } finally { rm(d); }
});

test('scan source: --max-postings truncates in deterministic order and reports the unexamined count', async () => {
  const d = fakeScanner();
  try {
    const r = await loadScanPostings({ scannerDir: d, companiesPath: null, maxPostings: 2 });
    assert.deepEqual(r.postings.map((p) => p.id), ['a1', 'a5']);
    assert.equal(r.notExamined, 1);
  } finally { rm(d); }
});

test('scan source: refetch fetches SmartRecruiters detail only', async () => {
  const d = fakeScanner();
  try {
    const scan = loadScanModules(d);
    const refetch = makeRefetch(scan);
    assert.equal(await refetch({ _scan: { needsDetail: false } }), null);
    const t = await refetch({ _scan: { needsDetail: true, token: 'two', id: 'b1' } });
    assert.ok(t.includes('detail text'));
  } finally { rm(d); }
});

test('importing scan.cjs from the owner folder (when present) exposes 14 names and writes nothing', { skip: !process.env.JOB_SCAN_DIR }, () => {
  const before = readdirSync(process.env.JOB_SCAN_DIR).sort();
  const scan = loadScanModules(process.env.JOB_SCAN_DIR);
  assert.equal(Object.keys(scan).length, 14);
  assert.deepEqual(readdirSync(process.env.JOB_SCAN_DIR).sort(), before);
});
