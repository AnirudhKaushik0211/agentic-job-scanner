import { test } from 'node:test';
import assert from 'node:assert/strict';
import { logSafe, readBodyLimited, clientIp } from '../web/handler.mjs';
import { createGeminiProvider } from '../src/core/llm/gemini.mjs';
import { createPublicLookup } from '../src/adapters/public-lookup.mjs';
import { makeHandler, goodBody, req, webPosting, ORIGIN, SENTINEL_KEY, resumeText, samplePostings } from './helpers/web.mjs';
const parse = (r) => JSON.parse(r.body);
test('200 in live mode returns result, trail and meta; no CORS header, no store', async () => {
  const { handle } = makeHandler();
  const r = await handle(req(goodBody()));
  assert.equal(r.status, 200);
  const b = parse(r);
  assert.equal(b.meta.mode, 'live');
  assert.equal(b.meta.remainingToday, 4);
  assert.ok(['Apply', 'Stretch', 'Skip'].includes(b.result.verdict));
  assert.ok(Array.isArray(b.trail.steps));
  assert.equal('posting' in b.result, false);
  assert.equal(r.headers['cache-control'], 'no-store');
  assert.equal(Object.keys(r.headers).some((k) => k.toLowerCase().startsWith('access-control')), false);
});
test('405 for non-POST', async () => {
  const { handle } = makeHandler();
  const r = await handle(req(goodBody(), { method: 'GET' }));
  assert.equal(r.status, 405);
});
test('403 ORIGIN: missing, different, and ALLOWED_ORIGINS unset', async () => {
  const { handle } = makeHandler();
  for (const origin of [undefined, 'https://evil.example.com', ORIGIN + '/']) {
    const r = await handle(req(goodBody(), { headers: { origin } }));
    assert.equal(r.status, 403);
    assert.equal(parse(r).error, 'ORIGIN');
  }
  const unset = makeHandler({ env: { ALLOWED_ORIGINS: '' } });
  assert.equal((await unset.handle(req(goodBody()))).status, 403);
});
test('allowed origins may be a comma list', async () => {
  const { handle } = makeHandler({ env: { ALLOWED_ORIGINS: `https://a.example.com, ${ORIGIN}` } });
  assert.equal((await handle(req(goodBody()))).status, 200);
});
test('415 for a non-JSON content type', async () => {
  const { handle } = makeHandler();
  const r = await handle(req(goodBody(), { headers: { 'content-type': 'text/plain' } }));
  assert.equal(r.status, 415);
});
test('413 by declared length and by streamed bytes', async () => {
  const { handle } = makeHandler();
  assert.equal((await handle(req(goodBody(), { headers: { 'content-length': '60001' } }))).status, 413);
  async function* chunks() { for (let i = 0; i < 7; i++) yield new TextEncoder().encode('x'.repeat(10000)); }
  const r = await handle(req(null, { raw: chunks() }));
  assert.equal(r.status, 413);
  assert.equal(parse(r).error, 'TOO_LARGE');
});
test('readBodyLimited stops reading once the limit is passed', async () => {
  let pulled = 0;
  async function* chunks() { for (let i = 0; i < 100; i++) { pulled++; yield new Uint8Array(1000); } }
  assert.deepEqual(await readBodyLimited(chunks(), 5000), { tooLarge: true });
  assert.ok(pulled <= 6);
});
test('400 INPUT_INVALID names fields and never echoes input', async () => {
  const { handle } = makeHandler();
  const secret = 'PRIVATE-RESUME-MARKER';
  const cases = [
    [goodBody({ posting: { ...webPosting(0), text: 'short' + secret } }), 'posting.text'],
    [goodBody({ resume: secret }), 'resume'],
    [goodBody({ posting: { ...webPosting(0), url: 'ftp://x.example.com/' + secret } }), 'posting.url'],
    [goodBody({ posting: { ...webPosting(0), extra: secret } }), 'posting.extra'],
    [goodBody({ criteria: { fitRulesOverride: { a: secret } } }), 'criteria.fitRulesOverride'],
    [goodBody({ criteria: { unknownKey: secret } }), 'criteria.unknownKey'],
    [goodBody({ criteria: { applyMinFit: 10, stretchMinFit: 50 } }), 'criteria.stretchMinFit'],
    [goodBody({ criteria: { conflict: { entities: ['x'.repeat(5000)] } } }), 'criteria.(over 4 KB)'],
    [goodBody({ seen: Array.from({ length: 51 }, () => 'line') }), 'seen'],
    [goodBody({ seen: ['y'.repeat(201)] }), 'seen'],
    [{ ...goodBody(), other: secret }, 'other'],
  ];
  for (const [body, field] of cases) {
    const r = await handle(req(body));
    assert.equal(r.status, 400, field);
    const b = parse(r);
    assert.equal(b.error, 'INPUT_INVALID');
    assert.ok(b.fields.length >= 1, field);
    assert.equal(r.body.includes(secret), false, field);
    if (!field.includes('(')) assert.ok(b.fields.includes(field), `${field} in ${b.fields}`);
  }
  assert.equal((await handle(req(null, { raw: '{not json' }))).status, 400);
  assert.equal((await handle(req(null, { raw: '[]' }))).status, 400);
});
test('limits at the boundaries are accepted', async () => {
  const { handle } = makeHandler({ env: { RL_SALT: '' } });
  const text = webPosting(0).text.padEnd(20000, ' x').slice(0, 20000);
  assert.equal((await handle(req(goodBody({ posting: { ...webPosting(0), text } })))).status, 200);
  assert.equal((await handle(req(goodBody({ seen: Array.from({ length: 50 }, () => 'a line') })))).status, 200);
});
test('RL_SALT unset: live mode is disabled and the model is never created (finding 8)', async () => {
  let created = 0;
  const { handle } = makeHandler({ env: { RL_SALT: '' }, createLlm: () => { created++; throw new Error('must not run'); } });
  const r = await handle(req(goodBody()));
  assert.equal(r.status, 200);
  assert.equal(parse(r).meta.mode, 'mock-fallback');
  assert.equal(created, 0);
});
test('no limiter configured (UPSTASH_* unset): mock-fallback only', async () => {
  let created = 0;
  const { handle } = makeHandler({ limiter: null, createLlm: () => { created++; return null; } });
  assert.equal(parse(await handle(req(goodBody()))).meta.mode, 'mock-fallback');
  assert.equal(created, 0);
});
test('GEMINI_API_KEY unset: mock-fallback', async () => {
  const { handle } = makeHandler({ env: { GEMINI_API_KEY: '' } });
  assert.equal(parse(await handle(req(goodBody()))).meta.mode, 'mock-fallback');
});
test('per-IP limit exceeded: 429 with Retry-After and the offer of modes (a) and (c)', async () => {
  const { handle } = makeHandler({ ipDailyLimit: 2 });
  assert.equal((await handle(req(goodBody()))).status, 200);
  assert.equal((await handle(req(goodBody()))).status, 200);
  const r = await handle(req(goodBody()));
  assert.equal(r.status, 429);
  assert.equal(r.headers['retry-after'], String(14 * 3600));
  assert.deepEqual(parse(r).offer, ['byok', 'mock']);
});
test('global cap reached and store outage both fall back to mock', async () => {
  const cap = makeHandler({ globalDailyCap: 1 });
  assert.equal(parse(await cap.handle(req(goodBody()))).meta.mode, 'live');
  const b = parse(await cap.handle(req(goodBody(), { headers: { 'x-real-ip': '198.51.100.9' } })));
  assert.equal(b.meta.mode, 'mock-fallback');
  assert.equal(b.meta.remainingToday, 0);
  const down = makeHandler();
  down.kv.fail = true;
  assert.equal(parse(await down.handle(req(goodBody()))).meta.mode, 'mock-fallback');
});
test('a request without a client IP header is served by mock (fail closed)', async () => {
  const { handle } = makeHandler();
  const r = await handle({ method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(goodBody()) });
  assert.equal(parse(r).meta.mode, 'mock-fallback');
  assert.equal(clientIp({ 'x-vercel-forwarded-for': '198.51.100.4, 10.0.0.1' }), '198.51.100.4');
  assert.equal(clientIp({ 'x-real-ip': '198.51.100.5', 'x-forwarded-for': '1.1.1.1' }), '198.51.100.5');
});
test('provider auth failure (401) falls back to mock and reports PROVIDER_AUTH in the log only', async () => {
  const logs = [];
  const fetchImpl = async () => ({ status: 401, json: async () => ({}) });
  const { handle } = makeHandler({ createLlm: ({ apiKey }) => createGeminiProvider({ apiKey, fetchImpl, sleep: async () => {} }), log: (l) => logs.push(l) });
  const r = await handle(req(goodBody()));
  assert.equal(r.status, 200);
  assert.equal(parse(r).meta.mode, 'mock-fallback');
  assert.equal(logs[0].code, 'PROVIDER_AUTH');
  assert.equal(r.body.includes(SENTINEL_KEY), false);
});
test('provider rate limit (429) mid-run reports mock-fallback', async () => {
  const fetchImpl = async () => ({ status: 429, json: async () => ({}) });
  const { handle } = makeHandler({ createLlm: ({ apiKey }) => createGeminiProvider({ apiKey, fetchImpl, sleep: async () => {} }) });
  const r = await handle(req(goodBody()));
  assert.equal(r.status, 200);
  const b = parse(r);
  assert.equal(b.meta.mode, 'mock-fallback');
  assert.equal(b.meta.degraded, true);
});
test('log whitelist: only mode, verdict, status, ms, code; no pasted text; no key', async () => {
  const logs = [];
  const { handle } = makeHandler({ log: (l) => logs.push(l) });
  await handle(req(goodBody()));
  await handle(req(goodBody({ resume: 'x' })));
  assert.equal(logs.length, 2);
  for (const l of logs) assert.ok(Object.keys(l).every((k) => ['mode', 'verdict', 'status', 'ms', 'code'].includes(k)), JSON.stringify(l));
  const text = JSON.stringify(logs);
  assert.equal(text.includes(resumeText.slice(0, 40)), false);
  assert.equal(text.includes(SENTINEL_KEY), false);
  assert.deepEqual(logSafe({ mode: 'live', verdict: 'Apply', status: 200, ms: 5, code: 'x', resume: 'secret', error: new Error('boom') }), { mode: 'live', verdict: 'Apply', status: 200, ms: 5, code: 'x' });
  assert.deepEqual(logSafe({ code: 'has spaces and text', verdict: { a: 1 } }), {});
});
test('the API key never appears in any response', async () => {
  const { handle } = makeHandler();
  for (const body of [goodBody(), goodBody({ resume: 'x' })]) assert.equal((await handle(req(body))).body.includes(SENTINEL_KEY), false);
});

// ---- public lookup port (Wikidata): only for requests the limiter counted ----
const noStage = (over = {}) => { const { fundingStage, ...p } = webPosting(0); return { ...p, ...over }; };
const listedStub = () => { const calls = []; const fn = async (company, opts) => { calls.push([company, Boolean(opts)]); return { outcome: 'found', stage: 'listed', requests: 2, cached: false }; }; fn.calls = calls; return fn; };
test('public lookup: live mode with a listed answer gives Apply for a posting with no stage', async () => {
  const publicLookup = listedStub();
  const { handle } = makeHandler({ publicLookup });
  const b = parse(await handle(req(goodBody({ posting: noStage() }))));
  assert.equal(b.meta.mode, 'live');
  assert.equal(b.result.verdict, 'Apply');
  assert.equal(b.result.facts.funding.source, 'public');
  assert.equal(b.result.detected.fundingSource, 'public');
  assert.equal(b.result.detected.fundingStage, 'listed');
  assert.equal(b.result.detected.fundingBasis, 'Wikidata: listed on a stock exchange');
  assert.equal(publicLookup.calls.length, 1);
  assert.equal(publicLookup.calls[0][0], webPosting(0).company);
});
test('public lookup: not called for 429, RL_SALT unset, no limiter, missing key, global cap or KV outage', async () => {
  const capped = listedStub();
  const a = makeHandler({ ipDailyLimit: 1, publicLookup: capped });
  assert.equal((await a.handle(req(goodBody({ posting: noStage() })))).status, 200);
  assert.equal(capped.calls.length, 1);
  assert.equal((await a.handle(req(goodBody({ posting: noStage() })))).status, 429);
  assert.equal(capped.calls.length, 1);
  const cases = [
    { env: { RL_SALT: '' } },
    { limiter: null },
    { env: { GEMINI_API_KEY: '' } },
  ];
  for (const opt of cases) {
    const stub = listedStub();
    const { handle } = makeHandler({ ...opt, publicLookup: stub });
    const b = parse(await handle(req(goodBody({ posting: noStage() }))));
    assert.equal(b.meta.mode, 'mock-fallback');
    assert.equal(stub.calls.length, 0);
    assert.notEqual(b.result.facts.funding.source, 'public');
  }
  const cap = listedStub();
  const g = makeHandler({ globalDailyCap: 1, publicLookup: cap });
  await g.handle(req(goodBody({ posting: noStage() })));
  assert.equal(cap.calls.length, 1);
  const b2 = parse(await g.handle(req(goodBody({ posting: noStage() }), { headers: { 'x-real-ip': '198.51.100.9' } })));
  assert.equal(b2.meta.mode, 'mock-fallback');
  assert.equal(cap.calls.length, 1);
  const kvStub = listedStub();
  const down = makeHandler({ publicLookup: kvStub });
  down.kv.fail = true;
  await down.handle(req(goodBody({ posting: noStage() })));
  assert.equal(kvStub.calls.length, 0);
});
test('public lookup: a user-supplied stage and a stage in the JD skip the lookup', async () => {
  const stub = listedStub();
  const { handle } = makeHandler({ publicLookup: stub });
  assert.equal(parse(await handle(req(goodBody()))).result.facts.funding.source, 'user');
  const jd = noStage({ text: webPosting(0).text + '\nNorthwind Labs is a Series C funded company.' });
  const b = parse(await handle(req(goodBody({ posting: jd }))));
  assert.equal(b.result.facts.funding.source, 'jd-text');
  assert.equal(b.result.detected.fundingStage, 'c');
  assert.equal(b.result.detected.fundingSource, 'jd-text');
  assert.equal(b.result.detected.fundingBasis, 'Series C');
  assert.equal(stub.calls.length, 0);
});
test('public lookup: the real adapter requests only the fixed Wikidata templates, never posting.url, whatever the company text', async () => {
  const requested = [];
  const fetchImpl = async (url) => { requested.push(url); return new Response(JSON.stringify({ search: [] }), { status: 200, headers: { 'content-type': 'application/json' } }); };
  const publicLookup = createPublicLookup({ fetchImpl });
  const logs = [];
  const { handle } = makeHandler({ publicLookup, log: (l) => logs.push(l) });
  const posting = noStage({ company: 'http://evil.test@x//..', url: 'http://169.254.169.254/latest/meta-data' });
  const r = await handle(req(goodBody({ posting })));
  assert.equal(r.status, 200);
  assert.ok(requested.length >= 1 && requested.length <= 2);
  for (const u of requested) {
    assert.ok(u.startsWith('https://www.wikidata.org/w/api.php?'), u);
    const x = new URL(u);
    assert.equal(x.hostname, 'www.wikidata.org');
    assert.equal(x.pathname, '/w/api.php');
    assert.equal(u.includes('169.254'), false);
  }
  const text = JSON.stringify(logs);
  assert.equal(text.includes('evil.test'), false);
  assert.equal(text.includes(webPosting(0).text.slice(0, 30)), false);
  assert.ok(logs.every((l) => Object.keys(l).every((k) => ['mode', 'verdict', 'status', 'ms', 'code'].includes(k))));
});
test('public lookup: a failing lookup still returns 200 with Stretch', async () => {
  const publicLookup = async () => { throw new Error('boom'); };
  const { handle } = makeHandler({ publicLookup });
  const r = await handle(req(goodBody({ posting: noStage() })));
  assert.equal(r.status, 200);
  assert.equal(parse(r).result.verdict, 'Stretch');
});
test('public lookup: the provider-failure mock re-run still uses the counted lookup port', async () => {
  const stub = listedStub();
  const fetchImpl = async () => ({ status: 401, json: async () => ({}) });
  const { handle } = makeHandler({ publicLookup: stub, createLlm: ({ apiKey }) => createGeminiProvider({ apiKey, fetchImpl, sleep: async () => {} }) });
  const b = parse(await handle(req(goodBody({ posting: noStage() }))));
  assert.equal(b.meta.mode, 'mock-fallback');
  assert.equal(stub.calls.length, 1);
});
test('handler mock-fallback: Bluebird JD text alone (no company, no stage) is Apply with source jd-text; without the sentence it is Stretch', async () => {
  const { handle } = makeHandler({ limiter: null });
  const text = samplePostings[9].text;
  const a = parse(await handle(req({ posting: { text, title: 'Associate Product Manager', payText: 'INR 21 LPA' }, resume: resumeText, criteria: {} })));
  assert.equal(a.meta.mode, 'mock-fallback');
  assert.equal(a.result.verdict, 'Apply');
  assert.equal(a.result.detected.fundingStage, 'c');
  assert.equal(a.result.detected.fundingSource, 'jd-text');
  const b = parse(await handle(req({ posting: { text: text.replace('\nBluebird Logistics is a Series C funded company.', ''), title: 'Associate Product Manager', payText: 'INR 21 LPA' }, resume: resumeText, criteria: {} })));
  assert.equal(b.result.verdict, 'Stretch');
  assert.equal(b.result.detected.fundingSource, 'unknown');
});