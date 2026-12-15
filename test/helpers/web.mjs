// Shared helpers for the web tests: a fake counter store, a handler factory and request builders.
import { createHandler } from '../../web/handler.mjs';
import { createRateLimiter } from '../../web/ratelimit.mjs';
import { scoreFit, lib } from '../../src/adapters/fit-node.mjs';
import { mock, resumeText, samplePostings, criteriaWith } from './env.mjs';
export const ORIGIN = 'https://demo.example.com';
export const SENTINEL_KEY = 'SENTINEL-KEY-' + 'Z'.repeat(30);
export class FakeKv {
  constructor() { this.counters = new Map(); this.calls = 0; this.fail = false; }
  async pipeline(commands) {
    this.calls++;
    if (this.fail) throw new Error('kv down');
    return commands.map(([cmd, key]) => {
      if (cmd === 'INCR') { const n = (this.counters.get(key) || 0) + 1; this.counters.set(key, n); return n; }
      return 1;
    });
  }
  globalCount() { return [...this.counters].filter(([k]) => k.startsWith('cap:global:')).reduce((a, [, v]) => a + v, 0); }
}
export const fixedNow = Date.UTC(2026, 0, 15, 10, 0, 0);
export const constClock = { now: () => fixedNow };
// A distinct provider object backed by the mock, so the handler treats it as a live model.
export const liveLikeLlm = () => ({ name: 'live-like', model: 'live-like', generate: (a) => mock.generate(a) });
export function makeHandler({ env = {}, kv = new FakeKv(), limiter, createLlm = liveLikeLlm, log = () => {}, ipDailyLimit = 5, globalDailyCap = 150, publicLookup } = {}) {
  const e = { ALLOWED_ORIGINS: ORIGIN, GEMINI_API_KEY: SENTINEL_KEY, RL_SALT: 'salt', ...env };
  const lim = limiter === undefined ? createRateLimiter({ kv, salt: 'salt', clock: constClock, ipDailyLimit, globalDailyCap }) : limiter;
  return { kv, handle: createHandler({ env: e, createLlm, limiter: lim, clock: constClock, scoreFit, lib, mock, rand: () => 'abcd', log, maxDurationSec: 60, publicLookup }) };
}
export const webPosting = (i = 0) => { const { id, ...p } = samplePostings[i]; return p; };
export const goodBody = (over = {}) => ({ posting: webPosting(0), resume: resumeText, criteria: {}, ...over });
export const req = (body, { headers = {}, method = 'POST', raw } = {}) => ({
  method,
  headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-real-ip': '203.0.113.7', ...headers },
  body: raw !== undefined ? raw : JSON.stringify(body),
});
export { criteriaWith, resumeText, samplePostings };
