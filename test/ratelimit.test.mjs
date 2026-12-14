import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRateLimiter, createUpstashKv, secondsUntilUtcMidnight } from '../web/ratelimit.mjs';
import { FakeKv, constClock, fixedNow } from './helpers/web.mjs';
const limiter = (kv, over = {}) => createRateLimiter({ kv, salt: 'salt', clock: constClock, ...over });
test('finding 5: 20 requests from one IP raise the global counter by at most IP_DAILY_LIMIT', async () => {
  const kv = new FakeKv();
  const rl = limiter(kv, { ipDailyLimit: 5, globalDailyCap: 150 });
  const results = [];
  for (let i = 0; i < 20; i++) results.push(await rl.check('198.51.100.1'));
  assert.equal(results.filter((r) => r.allowed).length, 5);
  assert.equal(results.filter((r) => !r.allowed && r.reason === 'ip').length, 15);
  assert.ok(kv.globalCount() <= 5);
  assert.equal(kv.globalCount(), 5);
});
test('a second IP still gets its own allowance after the first is exhausted', async () => {
  const kv = new FakeKv();
  const rl = limiter(kv, { ipDailyLimit: 2 });
  for (let i = 0; i < 6; i++) await rl.check('198.51.100.1');
  assert.equal((await rl.check('198.51.100.2')).allowed, true);
  assert.equal(kv.globalCount(), 3);
});
test('remaining count and retryAfter', async () => {
  const rl = limiter(new FakeKv(), { ipDailyLimit: 2 });
  assert.equal((await rl.check('a')).remaining, 1);
  assert.equal((await rl.check('a')).remaining, 0);
  const r = await rl.check('a');
  assert.equal(r.reason, 'ip');
  assert.equal(r.retryAfter, 14 * 3600);
  assert.equal(secondsUntilUtcMidnight(fixedNow), 14 * 3600);
});
test('global cap reached', async () => {
  const rl = limiter(new FakeKv(), { ipDailyLimit: 5, globalDailyCap: 2 });
  assert.equal((await rl.check('a')).allowed, true);
  assert.equal((await rl.check('b')).allowed, true);
  const r = await rl.check('c');
  assert.deepEqual([r.allowed, r.reason], [false, 'global']);
});
test('store failure fails closed', async () => {
  const kv = new FakeKv();
  kv.fail = true;
  const r = await limiter(kv).check('a');
  assert.deepEqual([r.allowed, r.reason], [false, 'unavailable']);
  const bad = { pipeline: async () => ['x', 1] };
  assert.equal((await limiter(bad).check('a')).reason, 'unavailable');
});
test('keys hold a salted hash, never the raw IP, and the counters roll over by UTC date', async () => {
  const kv = new FakeKv();
  await limiter(kv).check('203.0.113.99');
  const keys = [...kv.counters.keys()];
  assert.ok(keys.some((k) => /^rl:ip:[0-9a-f]{64}$/.test(k)));
  assert.ok(keys.includes('cap:global:2026-01-15'));
  assert.ok(keys.every((k) => !k.includes('203.0.113.99')));
  const next = createRateLimiter({ kv, salt: 'salt', clock: { now: () => fixedNow + 24 * 3600 * 1000 } });
  await next.check('203.0.113.99');
  assert.ok(kv.counters.has('cap:global:2026-01-16'));
});
test('upstash adapter sends a bearer-authenticated pipeline and parses results', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => { seen.push({ url, init }); return { ok: true, json: async () => [{ result: 3 }, { result: 0 }] }; };
  const kv = createUpstashKv({ url: 'https://kv.example.com/', token: 'tok', fetchImpl });
  assert.deepEqual(await kv.pipeline([['INCR', 'k'], ['EXPIRE', 'k', '90000', 'NX']]), [3, 0]);
  assert.equal(seen[0].url, 'https://kv.example.com/pipeline');
  assert.equal(seen[0].init.headers.authorization, 'Bearer tok');
  assert.deepEqual(JSON.parse(seen[0].init.body), [['INCR', 'k'], ['EXPIRE', 'k', '90000', 'NX']]);
});
test('upstash adapter rejects non-2xx, error entries and wrong shapes', async () => {
  const make = (res) => createUpstashKv({ url: 'https://kv.example.com', token: 't', fetchImpl: async () => res });
  await assert.rejects(make({ ok: false, json: async () => [] }).pipeline([['INCR', 'k']]));
  await assert.rejects(make({ ok: true, json: async () => [{ error: 'x' }] }).pipeline([['INCR', 'k']]));
  await assert.rejects(make({ ok: true, json: async () => [] }).pipeline([['INCR', 'k']]));
  await assert.rejects(createUpstashKv({ url: 'https://kv.example.com', token: 't', fetchImpl: async () => { throw new Error('net'); } }).pipeline([['INCR', 'k']]));
});
