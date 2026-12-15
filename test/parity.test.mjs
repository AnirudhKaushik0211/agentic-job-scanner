import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/cli/main.mjs';
import { loadResumeText } from '../src/adapters/resume-docx.mjs';
import { screenInBrowser } from '../web/public/app.js';
import { ROOT, samplePostings } from './helpers/env.mjs';
import { makeHandler, req, webPosting, constClock, fixedNow } from './helpers/web.mjs';
const defaults = JSON.parse(readFileSync(join(ROOT, 'web', 'public', 'defaults.criteria.json'), 'utf8'));
const resume = loadResumeText(join(ROOT, 'samples', 'resume.docx'));
// Three documented differences: the CLI draws a random run-id suffix, only the CLI has a jd.md writer (so the
// write_jd step output, written or no_writer, is blanked), and the web always runs tailor_resume while the CLI only does
// with --tailor, so tailor_resume steps are dropped and the step numbers and decision positions are closed up.
// Everything else in a trail must match exactly.
function norm(trail) {
  const t = JSON.parse(JSON.stringify(trail).replace(/"runId":"([^"]*)-[0-9a-f]{4}"/, '"runId":"$1-xxxx"'));
  const gone = t.steps.filter((s) => s.tool === 'tailor_resume').map((s) => s.n);
  t.steps = t.steps.filter((s) => s.tool !== 'tailor_resume');
  t.steps.forEach((s, i) => { s.n = i + 1; });
  for (const d of t.decisions) d.at -= gone.filter((n) => n <= d.at).length;
  for (const s of t.steps) if (s.tool === 'write_jd') s.output = {};
  return t;
}
async function viaCli() {
  const dir = mkdtempSync(join(tmpdir(), 'parity-'));
  try {
    writeFileSync(join(dir, 'postings.json'), JSON.stringify(samplePostings.map((_, i) => webPosting(i))));
    const code = await main(['--dry-run', '--source', 'file', '--input', 'postings.json', '--out', 'out'], { cwd: dir, stdout: () => {}, stderr: () => {}, clock: constClock, env: {} });
    assert.equal(code, 0);
    const runDir = join(dir, 'runs', readdirSync(join(dir, 'runs'))[0]);
    const trails = readdirSync(runDir).filter((f) => f.endsWith('.trail.json')).map((f) => JSON.parse(readFileSync(join(runDir, f), 'utf8')));
    return Object.fromEntries(trails.map((t) => [`${t.posting.company}|${t.posting.title}`, t]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
test('CLI, handler and browser entry give identical verdicts and trails on every sample', async () => {
  const cli = await viaCli();
  const { handle } = makeHandler({ env: { RL_SALT: '' } }); // mock-fallback path: same provider as the CLI dry run
  assert.equal(Object.keys(cli).length, samplePostings.length);
  const verdicts = new Set();
  for (let i = 0; i < samplePostings.length; i++) {
    const p = webPosting(i);
    const ref = cli[`${p.company}|${p.title}`];
    assert.ok(ref, p.company);
    const res = await handle(req({ posting: p, resume, criteria: defaults }));
    assert.equal(res.status, 200);
    const viaHandler = JSON.parse(res.body);
    const viaBrowser = await screenInBrowser({ posting: p, resume, criteria: defaults }, { mode: 'mock', clock: { now: () => fixedNow }, rand: () => 'abcd' });
    assert.equal(viaBrowser.ok, true);
    // handler vs browser: identical trail and result
    assert.deepEqual(viaHandler.trail, viaBrowser.trail, p.company);
    assert.deepEqual(viaHandler.result, viaBrowser.result, p.company);
    // CLI vs web: identical verdict, reasons and trail (run-id suffix aside)
    assert.equal(viaHandler.result.verdict, ref.verdict, p.company);
    assert.deepEqual(viaHandler.result.reasons, ref.reasons, p.company);
    assert.deepEqual(norm(viaHandler.trail), norm(ref), p.company);
    verdicts.add(viaHandler.result.verdict);
  }
  assert.deepEqual([...verdicts].sort(), ['Apply', 'Skip', 'Stretch']);
});
test('the browser entry agrees with the committed golden verdicts', async () => {
  const golden = JSON.parse(readFileSync(join(ROOT, 'samples', 'expected', 'verdicts.json'), 'utf8'));
  for (let i = 0; i < samplePostings.length; i++) {
    const p = webPosting(i);
    const b = await screenInBrowser({ posting: p, resume, criteria: defaults }, { mode: 'mock', clock: constClock, rand: () => 'abcd' });
    assert.equal(b.result.verdict, golden[p.company], p.company);
  }
});
