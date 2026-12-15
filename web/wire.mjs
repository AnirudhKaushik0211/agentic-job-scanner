// Default wiring for the handler: Node fit adapter, mock provider, Gemini provider factory, optional Upstash limiter.
// `env` is a plain record; this module never reads process.env.
import { createHandler } from './handler.mjs';
import { createRateLimiter, createUpstashKv } from './ratelimit.mjs';
import { createGeminiProvider } from '../src/core/llm/gemini.mjs';
import { createMockProvider } from '../src/core/llm/mock.mjs';
import { scoreFit, lib } from '../src/adapters/fit-node.mjs';
import { createPublicLookup } from '../src/adapters/public-lookup.mjs';
export const MAX_DURATION_SEC = 60; // keep in sync with vercel.json (asserted by test/vercel-json.test.mjs)
// One lookup (and its in-memory cache) per fetch function for the life of the process.
const lookups = new WeakMap();
function sharedLookup(fetchImpl) {
  if (typeof fetchImpl !== 'function') return undefined;
  if (!lookups.has(fetchImpl)) lookups.set(fetchImpl, createPublicLookup({ fetchImpl }));
  return lookups.get(fetchImpl);
}
export function buildHandler(env, { fetchImpl = globalThis.fetch, log, clock = { now: () => Date.now() } } = {}) {
  const num = (v, d) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : d);
  let limiter = null;
  if (env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN && env.RL_SALT) {
    limiter = createRateLimiter({
      kv: createUpstashKv({ url: env.UPSTASH_REDIS_REST_URL, token: env.UPSTASH_REDIS_REST_TOKEN, fetchImpl }),
      salt: env.RL_SALT,
      clock,
      ipDailyLimit: num(env.IP_DAILY_LIMIT, 5),
      globalDailyCap: num(env.GLOBAL_DAILY_CAP, 150),
    });
  }
  return createHandler({
    env, limiter, clock, scoreFit, lib, log, maxDurationSec: MAX_DURATION_SEC, publicLookup: sharedLookup(fetchImpl),
    mock: createMockProvider({ lib }),
    createLlm: ({ apiKey, model }) => createGeminiProvider({ apiKey, model, fetchImpl, timeoutMs: 12000, maxOutputTokens: 1024 }),
  });
}
