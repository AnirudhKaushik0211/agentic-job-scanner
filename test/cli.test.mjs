import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { main, parseArgs } from '../src/cli/main.mjs';
import { ROOT, samplePostings, checkGolden } from './helpers/env.mjs';

const SAMPLES = join(ROOT, 'samples', 'postings.json');
const SENTINEL = 'SENTINEL-KEY-' + 'Q'.repeat(30);
const tmp = () => mkdtempSync(join(tmpdir(), 'cli-'));
const rm = (d) => rmSync(d, { recursive: true, force: true });
const fixed = { now: () => Date.UTC(2026, 0, 15, 10, 2, 11) };

async function run(argv, cwd, io = {}) {
  const out = [];
  const err = [];
  const code = await main(argv, { cwd, stdout: (s) => out.push(s), stderr: (s) => err.push(s), clock: fixed, env: {}, ...io });
  return { code, out: out.join('\n'), err: err.join('\n') };
}
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));

test('dry-run over the samples exits 0, writes REPORT.md, trail JSON, and jd.md only for Apply/Stretch', async () => {
  const d = tmp();
  try {
    const r = await run(['--dry-run', '--source', 'file', '--input', SAMPLES, '--out', './out/tasks'], d);
    assert.equal(r.code, 0, r.err);
    const runDir = join(d, 'runs', '2026-01-15');
    const files = readdirSync(runDir);
    assert.ok(files.includes('REPORT.md'));
    assert.equal(files.filter((f) => f.endsWith('.trail.json')).length, 10);
    const folders = readdirSync(join(d, 'out', 'tasks')).sort();
    const verdicts = Object.fromEntries(files.filter((f) => f.endsWith('.trail.json')).map((f) => { const t = JSON.parse(readFileSync(join(runDir, f), 'utf8')); return [t.posting.company, t.verdict]; }));
    const expectedFolders = samplePostings.filter((p) => ['Apply', 'Stretch'].includes(verdicts[p.company])).map((p) => `agent-${p.company.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${p.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`).sort();
    assert.deepEqual(folders, expectedFolders);
    for (const f of folders) assert.ok(existsSync(join(d, 'out', 'tasks', f, 'jd.md')));
    assert.ok(folders.length >= 2 && folders.length < 9);
    checkGolden('samples/expected/verdicts.json', verdicts, assert);
    const report = readFileSync(join(runDir, 'REPORT.md'), 'utf8');
    assert.match(report, /conflict guardrail is OFF/);
    assert.match(report, /Postings examined \| 10/);
  } finally { rm(d); }
});

test('the documented command runs as a script from a clean cwd', () => {
  const d = tmp();
  try {
    const p = spawnSync(process.execPath, [join(ROOT, 'src', 'cli', 'main.mjs'), '--dry-run', '--source', 'file', '--input', SAMPLES, '--out', './out/tasks'], { cwd: d, encoding: 'utf8', env: { ...process.env, GEMINI_API_KEY: SENTINEL } });
    assert.equal(p.status, 0, p.stderr);
    assert.ok(existsSync(join(d, 'runs', '2026-01-15')) || readdirSync(join(d, 'runs')).length === 1);
    // The sentinel key must not appear in console output or any written file (dry-run never reads it).
    assert.equal((p.stdout + p.stderr).includes(SENTINEL), false);
    for (const f of walk(d)) assert.equal(readFileSync(f, 'utf8').includes(SENTINEL), false, f);
  } finally { rm(d); }
});

test('dry-run with a sentinel GEMINI_API_KEY in the environment leaves it out of all output (in-process)', async () => {
  const d = tmp();
  try {
    const r = await run(['--dry-run', '--input', SAMPLES], d, { env: { GEMINI_API_KEY: SENTINEL } });
    assert.equal(r.code, 0);
    assert.equal((r.out + r.err).includes(SENTINEL), false);
    for (const f of walk(d)) assert.equal(readFileSync(f, 'utf8').includes(SENTINEL), false, f);
  } finally { rm(d); }
});

test('dry-run defaults: source file, jd output under ./out/tasks, runs under ./runs', async () => {
  const d = tmp();
  try {
    const r = await run(['--dry-run', '--input', SAMPLES], d);
    assert.equal(r.code, 0);
    assert.ok(existsSync(join(d, 'out', 'tasks')));
    assert.ok(existsSync(join(d, 'runs')));
  } finally { rm(d); }
});

test('a second run never overwrites existing jd.md files', async () => {
  const d = tmp();
  try {
    await run(['--dry-run', '--input', SAMPLES], d);
    const file = walk(join(d, 'out')).find((f) => f.endsWith('jd.md'));
    writeFileSync(file, 'EDITED BY HAND');
    const r = await run(['--dry-run', '--input', SAMPLES], d);
    assert.equal(r.code, 0);
    assert.equal(readFileSync(file, 'utf8'), 'EDITED BY HAND');
  } finally { rm(d); }
});

test('unknown flags, including --company and --no-write-jd, exit 2 with usage', async () => {
  const d = tmp();
  try {
    for (const argv of [['--company', 'x'], ['--no-write-jd'], ['--bogus'], ['--source', 'web'], ['--max-postings', '0'], ['--max-postings', '201'], ['--max-postings', 'abc'], ['--input']]) {
      const r = await run(['--dry-run', ...argv], d);
      assert.equal(r.code, 2, argv.join(' '));
      assert.match(r.err, /usage:/);
    }
    assert.deepEqual(readdirSync(d), []);
  } finally { rm(d); }
});

test('parseArgs accepts the five documented flags', () => {
  const r = parseArgs(['--dry-run', '--source', 'file', '--input', 'a.json', '--out', 'o', '--max-postings', '7']);
  assert.deepEqual(r.args, { dryRun: true, source: 'file', input: 'a.json', out: 'o', maxPostings: 7, tailor: false });
  assert.equal(parseArgs(['--tailor']).args.tailor, true);
});

test('input errors exit 2: missing --input, missing path, bad criteria, unknown config key, bad resume', async () => {
  const d = tmp();
  try {
    assert.equal((await run(['--dry-run', '--source', 'file'], d)).code, 2);
    assert.equal((await run(['--dry-run', '--input', join(d, 'nope.json')], d)).code, 2);
    mkdirSync(join(d, 'config'));
    writeFileSync(join(d, 'config', 'criteria.json'), JSON.stringify({ skipAtYears: 3, stretchAtYears: 5 }));
    const bad = await run(['--dry-run', '--input', SAMPLES], d);
    assert.equal(bad.code, 2);
    assert.match(bad.err, /skipAtYears/);
    writeFileSync(join(d, 'config', 'criteria.json'), '{}');
    writeFileSync(join(d, 'config', 'config.json'), JSON.stringify({ surprise: 1 }));
    assert.equal((await run(['--dry-run', '--input', SAMPLES], d)).code, 2);
    writeFileSync(join(d, 'config', 'config.json'), JSON.stringify({ resume: { path: 'missing.docx' } }));
    assert.equal((await run(['--dry-run', '--input', SAMPLES], d)).code, 2);
  } finally { rm(d); }
});

test('--source scan without scanner.dir exits 1 with the README hint', async () => {
  const d = tmp();
  try {
    const r = await run(['--dry-run', '--source', 'scan'], d);
    assert.equal(r.code, 1);
    assert.match(r.err, /scan source unavailable: set scanner\.dir in config\/config\.json/);
  } finally { rm(d); }
});

test('--max-postings truncates and the report states the unexamined count', async () => {
  const d = tmp();
  try {
    const r = await run(['--dry-run', '--input', SAMPLES, '--max-postings', '4'], d);
    assert.equal(r.code, 0);
    const report = readFileSync(join(d, 'runs', '2026-01-15', 'REPORT.md'), 'utf8');
    assert.match(report, /Postings examined \| 4/);
    assert.match(report, /Not examined \(cut by --max-postings\) \| 6/);
  } finally { rm(d); }
});

test('invalid input entries are recorded as JD_INVALID and the run continues', async () => {
  const d = tmp();
  try {
    writeFileSync(join(d, 'in.json'), JSON.stringify([samplePostings[0], { company: 'Bad', title: 'T', text: 'short' }]));
    const r = await run(['--dry-run', '--input', join(d, 'in.json')], d);
    assert.equal(r.code, 0);
    const files = readdirSync(join(d, 'runs', '2026-01-15'));
    assert.ok(files.includes('invalid-1.trail.json'));
    assert.match(readFileSync(join(d, 'runs', '2026-01-15', 'REPORT.md'), 'utf8'), /JD_INVALID/);
  } finally { rm(d); }
});

test('seen logs and conflict criteria from config are honoured', async () => {
  const d = tmp();
  try {
    mkdirSync(join(d, 'config'));
    writeFileSync(join(d, 'config', 'criteria.json'), JSON.stringify({ conflict: { entities: ['Northwind'], phrases: [] } }));
    writeFileSync(join(d, 'tracker.md'), '| 1 | 2026-01-01 | Fabrikam Commerce | Category Manager | Applied |\n');
    writeFileSync(join(d, 'config', 'config.json'), JSON.stringify({ logs: ['tracker.md'] }));
    const r = await run(['--dry-run', '--input', SAMPLES], d);
    assert.equal(r.code, 0);
    const t = (c) => JSON.parse(readFileSync(join(d, 'runs', '2026-01-15', readdirSync(join(d, 'runs', '2026-01-15')).find((f) => f.startsWith(c))), 'utf8'));
    assert.equal(t('northwind').verdict, 'Skip');
    assert.match(t('northwind').reasons[0], /conflict list entry/);
    assert.equal(t('fabrikam').verdict, 'Skip');
    assert.match(t('fabrikam').reasons[0], /tracker\.md:1/);
    assert.doesNotMatch(readFileSync(join(d, 'runs', '2026-01-15', 'REPORT.md'), 'utf8'), /guardrail is OFF/);
  } finally { rm(d); }
});

// ---- live mode with a stub fetch: no real key, no network ----
const geminiOk = (obj) => ({ status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }], usageMetadata: {} }) });
function liveConfig(d, ack = true) {
  mkdirSync(join(d, 'config'), { recursive: true });
  writeFileSync(join(d, 'config', 'criteria.json'), '{}');
  writeFileSync(join(d, 'config', 'config.json'), JSON.stringify({ resume: { path: join(ROOT, 'samples', 'resume.docx') }, provider: { acknowledgeDataSharing: ack } }));
}

test('live mode requires acknowledgeDataSharing and a key (exit 2, exit 3)', async () => {
  const d = tmp();
  try {
    liveConfig(d, false);
    assert.equal((await run(['--source', 'file', '--input', SAMPLES], d, { env: { GEMINI_API_KEY: SENTINEL } })).code, 2);
    liveConfig(d, true);
    const r = await run(['--source', 'file', '--input', SAMPLES], d, { env: {} });
    assert.equal(r.code, 3);
    assert.match(r.err, /GEMINI_API_KEY/);
  } finally { rm(d); }
});

test('live mode against a stub fetch completes and never prints or stores the key', async () => {
  const d = tmp();
  try {
    liveConfig(d);
    const headers = [];
    const urls = [];
    const fetchImpl = async (url, init) => {
      urls.push(url);
      if (new URL(url).hostname === 'www.wikidata.org') return { status: 404, headers: { get: () => '' }, text: async () => '' };
      headers.push(init.headers['x-goog-api-key']);
      const body = JSON.parse(init.body);
      const sys = body.systemInstruction.parts[0].text;
      if (/extract structured facts/.test(sys)) return geminiOk({ company: 'x', title: 'y', min_years_experience: null, years_quote: '', min_pm_years: null, requires_pm_title: false, pay: null, role_family: 'product', seller_entity_signals: [], injection_suspected: false });
      if (/recall the latest known funding/.test(sys)) return geminiOk({ stage: 'unknown' });
      return geminiOk({ evidence: [{ claim: 'SQL', resume_quote: 'Python and SQL', jd_quote: '' }], rationale: 'Resume mentions SQL' });
    };
    const r = await run(['--source', 'file', '--input', SAMPLES, '--max-postings', '3'], d, { env: { GEMINI_API_KEY: SENTINEL }, fetchImpl, sleep: async () => {} });
    assert.equal(r.code, 0, r.err);
    assert.ok(headers.length > 0 && headers.every((h) => h === SENTINEL));
    assert.equal((r.out + r.err).includes(SENTINEL), false);
    for (const f of walk(d)) assert.equal(readFileSync(f, 'utf8').includes(SENTINEL), false, f);
    assert.match(r.err, /generativelanguage\.googleapis\.com/);
    assert.match(r.err, /www\.wikidata\.org/);
    assert.match(readFileSync(join(d, 'runs', '2026-01-15', 'REPORT.md'), 'utf8'), /Mode: live/);
    assert.ok(urls.every((u) => ['generativelanguage.googleapis.com', 'www.wikidata.org'].includes(new URL(u).hostname)), urls.join(' '));
  } finally { rm(d); }
});
test('live mode: a posting with no stage reaches Wikidata (fixed template only); a 404 leaves the run completing as Stretch', async () => {
  const d = tmp();
  try {
    liveConfig(d);
    const { fundingStage, ...p } = samplePostings[0];
    const file = join(d, 'one.json');
    writeFileSync(file, JSON.stringify([p]));
    const urls = [];
    const fetchImpl = async (url, init) => {
      urls.push(url);
      if (new URL(url).hostname === 'www.wikidata.org') return { status: 404, headers: { get: () => '' }, text: async () => '' };
      const sys = JSON.parse(init.body).systemInstruction.parts[0].text;
      if (/extract structured facts/.test(sys)) return geminiOk({ company: 'x', title: 'y', min_years_experience: null, years_quote: '', min_pm_years: null, requires_pm_title: false, pay: null, role_family: 'product', seller_entity_signals: [], injection_suspected: false, funding_stage_recall: null });
      if (/recall the latest known funding/.test(sys)) return geminiOk({ stage: 'unknown' });
      return geminiOk({ evidence: [{ claim: 'SQL', resume_quote: 'Python and SQL', jd_quote: '' }], rationale: 'Resume mentions SQL' });
    };
    const r = await run(['--source', 'file', '--input', file], d, { env: { GEMINI_API_KEY: SENTINEL }, fetchImpl, sleep: async () => {} });
    assert.equal(r.code, 0, r.err);
    const wiki = urls.filter((u) => new URL(u).hostname === 'www.wikidata.org');
    assert.ok(wiki.length >= 1 && wiki.length <= 2);
    for (const u of wiki) { const x = new URL(u); assert.equal(x.pathname, '/w/api.php'); assert.equal(x.protocol, 'https:'); }
    assert.ok(urls.every((u) => ['generativelanguage.googleapis.com', 'www.wikidata.org'].includes(new URL(u).hostname)));
    assert.match(r.out, /Stretch/);
  } finally { rm(d); }
});
test('dry-run never calls out: no Wikidata port, no fetch', async () => {
  const d = tmp();
  try {
    const urls = [];
    const r = await run(['--dry-run', '--source', 'file', '--input', SAMPLES, '--out', './out/tasks'], d, { fetchImpl: async (u) => { urls.push(u); throw new Error('no network in dry-run'); } });
    assert.equal(r.code, 0, r.err);
    assert.equal(urls.length, 0);
    assert.equal(/wikidata/.test(r.err), false);
  } finally { rm(d); }
});

test('live mode: provider 401 exits 3 without echoing the key', async () => {
  const d = tmp();
  try {
    liveConfig(d);
    const r = await run(['--source', 'file', '--input', SAMPLES], d, { env: { GEMINI_API_KEY: SENTINEL }, fetchImpl: async () => ({ status: 401, json: async () => ({}) }), sleep: async () => {} });
    assert.equal(r.code, 3);
    assert.equal((r.out + r.err).includes(SENTINEL), false);
  } finally { rm(d); }
});

test('live mode: 404 model-not-found exits 3 with a configuration hint', async () => {
  const d = tmp();
  try {
    liveConfig(d);
    const r = await run(['--source', 'file', '--input', SAMPLES], d, { env: { GEMINI_API_KEY: SENTINEL }, fetchImpl: async () => ({ status: 404, json: async () => ({}) }), sleep: async () => {} });
    assert.equal(r.code, 3);
    assert.match(r.err, /model not found/);
  } finally { rm(d); }
});

test('live mode: quota exhaustion degrades the run instead of failing it', async () => {
  const d = tmp();
  try {
    liveConfig(d);
    let calls = 0;
    const r = await run(['--source', 'file', '--input', SAMPLES, '--max-postings', '4'], d, { env: { GEMINI_API_KEY: SENTINEL }, fetchImpl: async () => { calls++; return { status: 429, json: async () => ({}) }; }, sleep: async () => {} });
    assert.equal(r.code, 0);
    assert.ok(calls <= 6, `calls ${calls}`);
    assert.match(readFileSync(join(d, 'runs', '2026-01-15', 'REPORT.md'), 'utf8'), /degraded/);
  } finally { rm(d); }
});
