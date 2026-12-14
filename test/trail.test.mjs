import { test } from 'node:test';
import assert from 'node:assert/strict';
import { whitelistOutput, addStep, createTrail, TRAIL_WHITELIST } from '../src/core/trail.mjs';
import { runPosting } from '../src/core/agent.mjs';
import { makeEnv, samplePostings, resumeText, fixedClock } from './helpers/env.mjs';
import { scripted, extraction } from './helpers/scripted.mjs';
import { getTool, listTools, EFFECTS, defineTool } from '../src/core/tools/registry.mjs';

test('whitelist keeps numbers, booleans, enums and refs, and drops text fields', () => {
  const out = whitelistOutput('extract_posting', { attempts: 1, minYears: 3, family: 'product', injection: false, signals: 0, years_quote: 'Requires 5+ years of experience with SQL and Python', resume_quote: 'secret', family2: 'x' });
  assert.deepEqual(out, { attempts: 1, minYears: 3, family: 'product', injection: false, signals: 0 });
  assert.deepEqual(whitelistOutput('check_duplicates', { status: 'repeat', line: 'tracker.md:3', note: 'text from the log' }), { status: 'repeat', line: 'tracker.md:3' });
  assert.deepEqual(whitelistOutput('check_duplicates', { status: 'repeat', line: 'a long free text line that is not a reference' }), { status: 'repeat' });
  assert.deepEqual(whitelistOutput('decide', { verdict: 'Maybe', rule: '10' }), { rule: '10' });
  assert.deepEqual(whitelistOutput('unknown_tool', { a: 1 }), {});
});

test('whitelist specs contain only number, boolean, ref, hex and enum kinds', () => {
  for (const spec of Object.values(TRAIL_WHITELIST)) for (const kind of Object.values(spec)) assert.ok(['number', 'boolean', 'ref', 'hex'].includes(kind) || Array.isArray(kind));
});

test('steps carry an error code only and llm info has only counters and a hash', async () => {
  const trail = await createTrail({ clock: fixedClock(), posting: { company: 'A', title: 'B' }, mode: 'mock', model: 'mock', criteria: {}, rand: () => 'abcd' });
  const s = addStep(trail, { tool: 'extract_posting', why: 'x', ok: false, ms: 3, output: { minYears: 2 }, llm: { task: 'extract_posting', attempts: 2, promptHash: 'zz not hex', usage: { in: 1, out: 2 } }, error: 'RATE_LIMIT with a very long message that should be cut off at forty chars' });
  assert.equal(s.llm.promptHash, '');
  assert.ok(s.error.length <= 40);
  assert.match(trail.runId, /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z-abcd$/);
});

const windows = (s, n) => { const out = new Set(); for (let i = 0; i + n <= s.length; i++) out.add(s.slice(i, i + n)); return out; };

test('trail JSON never contains a 20+ character substring of the resume or posting text (finding 6)', async () => {
  const llm = scripted({ extract_posting: (c) => extraction({ company: c.input.posting.company, title: c.input.posting.title, years_quote: c.input.posting.text.slice(30, 120), min_years_experience: null }), build_evidence: { evidence: [{ claim: 'SQL', resume_quote: 'Python and SQL', jd_quote: 'Use SQL and Python for data analysis.' }], rationale: 'Resume mentions SQL' } });
  const seen = [{ file: 'tracker.md', n: 3, text: 'Fabrikam Commerce Category Manager applied last month through a referral link' }];
  const checks = [];
  for (const p of samplePostings) {
    for (const env of [makeEnv(), makeEnv({ llm, seenLines: seen })]) {
      const r = await runPosting({ posting: p, env });
      const t = JSON.parse(JSON.stringify(r.trail));
      const meta = [t.posting.company, t.posting.title];
      let json = JSON.stringify(t);
      for (const m of meta) json = json.split(m).join('');
      checks.push({ json, p });
    }
  }
  const corpus = [resumeText, ...samplePostings.map((p) => p.text), seen[0].text];
  for (const { json, p } of checks) {
    const ws = windows(json, 20);
    for (const text of corpus) {
      for (const w of windows(text, 20)) assert.equal(ws.has(w), false, `${p.company}: trail leaks "${w}"`);
    }
  }
});

test('quotes appear in result.evidence only', async () => {
  const r = await runPosting({ posting: samplePostings[0], env: makeEnv() });
  assert.ok(r.evidence.length > 0);
  const json = JSON.stringify(r.trail);
  for (const e of r.evidence) assert.equal(json.includes(e.resume_quote), false);
});

test('tool registry: every tool declares effects from the allowed enum; no tool sends, applies or pushes', () => {
  assert.deepEqual([...EFFECTS], ['none', 'network-read', 'model-call', 'local-read', 'write-local']);
  const tools = listTools();
  assert.ok(tools.length >= 15);
  for (const t of tools) for (const e of t.effects) assert.ok(EFFECTS.includes(e), `${t.name}: ${e}`);
  assert.ok(!tools.some((t) => /^(send|apply|push|message|post)(_|$)|_(send|apply|push|message)$/.test(t.name)));
  assert.throws(() => defineTool({ name: 'bad_tool', effects: ['network-write'], run() {} }), /effects/);
  assert.throws(() => defineTool({ name: 'bad_tool2', effects: [], run() {} }), /effects/);
  assert.ok(getTool('write_jd').effects.includes('write-local'));
});
