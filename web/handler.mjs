// Pure request handler for POST /api/screen (design section 11). All I/O arrives through injected dependencies,
// so tests and the dev server run it without Vercel. It never logs request content (I6). It never fetches posting.url;
// the only outbound lookup is the fixed Wikidata templates behind the injected publicLookup port, used in live mode only.
import { LIMITS, validateScreenInput, screenPosting } from '../src/core/screen.mjs';
import { LlmError } from '../src/core/llm/provider.mjs';
const LOG_FIELDS = ['mode', 'verdict', 'status', 'ms', 'code'];
// The only shape the handler ever logs: an allow-listed subset of scalar fields.
export function logSafe(fields) {
  const out = {};
  for (const k of LOG_FIELDS) {
    const v = fields && fields[k];
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    else if (typeof v === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(v)) out[k] = v;
  }
  return out;
}
const json = (status, body, extra = {}) => ({ status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra }, body: JSON.stringify(body) });
const parseOrigins = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
export function clientIp(headers) {
  const real = headers['x-real-ip'];
  if (typeof real === 'string' && real.trim()) return real.trim().slice(0, 64);
  const fwd = headers['x-vercel-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim().slice(0, 64);
  return null;
}
// Reads the body while counting bytes; stops as soon as the limit is exceeded. Returns {text} or {tooLarge}.
export async function readBodyLimited(body, max) {
  const enc = new TextEncoder();
  if (body === undefined || body === null) return { text: '' };
  if (typeof body === 'string') return enc.encode(body).length > max ? { tooLarge: true } : { text: body };
  const chunks = [];
  let total = 0;
  for await (const chunk of body) {
    const bytes = typeof chunk === 'string' ? enc.encode(chunk) : chunk;
    total += bytes.length;
    if (total > max) return { tooLarge: true };
    chunks.push(bytes);
  }
  const all = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { all.set(c, off); off += c.length; }
  return { text: new TextDecoder().decode(all) };
}
// deps: {env, createLlm({apiKey, model}), limiter|null, clock, scoreFit, lib, mock, rand?, log?, maxDurationSec?, publicLookup?}
// env: plain record with ALLOWED_ORIGINS, GEMINI_API_KEY, RL_SALT, GEMINI_MODEL (all optional).
// request: {method, headers (lower-case keys), body (string | async iterable of bytes)}
export function createHandler(deps) {
  const { env, createLlm, limiter, clock, scoreFit, lib, mock, rand, log = () => {} } = deps;
  const maxDurationSec = deps.maxDurationSec || 60;
  const deadlineSec = Math.min(40, maxDurationSec - 5);
  const origins = parseOrigins(env.ALLOWED_ORIGINS);
  // Finding 8: live mode needs the key, the salt and the shared counter. Anything missing serves mock only.
  const liveReady = Boolean(env.GEMINI_API_KEY && env.RL_SALT && limiter);
  return async function handle(request) {
    const t0 = clock.now();
    const done = (res, extra = {}) => {
      log(logSafe({ status: res.status, ms: clock.now() - t0, ...extra }));
      return res;
    };
    const headers = request.headers || {};
    if (request.method !== 'POST') return done(json(405, { error: 'METHOD' }, { allow: 'POST' }), { code: 'METHOD' });
    if (origins.length === 0 || !origins.includes(headers.origin)) return done(json(403, { error: 'ORIGIN' }), { code: 'ORIGIN' });
    if (!/^application\/json\s*(;|$)/i.test(String(headers['content-type'] || ''))) return done(json(415, { error: 'CONTENT_TYPE' }), { code: 'CONTENT_TYPE' });
    const declared = Number(headers['content-length']);
    if (Number.isFinite(declared) && declared > LIMITS.bodyBytes) return done(json(413, { error: 'TOO_LARGE' }), { code: 'TOO_LARGE' });
    let read;
    try {
      read = await readBodyLimited(request.body, LIMITS.bodyBytes);
    } catch {
      return done(json(400, { error: 'INPUT_INVALID', fields: ['(body)'] }), { code: 'INPUT_INVALID' });
    }
    if (read.tooLarge) return done(json(413, { error: 'TOO_LARGE' }), { code: 'TOO_LARGE' });
    let parsed;
    try {
      parsed = JSON.parse(read.text);
    } catch {
      return done(json(400, { error: 'INPUT_INVALID', fields: ['(body)'] }), { code: 'INPUT_INVALID' });
    }
    const v = validateScreenInput(parsed);
    if (!v.ok) return done(json(400, { error: 'INPUT_INVALID', fields: v.fields }), { code: 'INPUT_INVALID' });
    const { posting, resume, criteria, seen } = v.value;
    // Decide live or mock-fallback. The limiter is consulted only when live mode is possible.
    let useLive = false;
    let remainingToday = null;
    let fallbackCode = liveReady ? null : 'LIVE_DISABLED';
    if (liveReady) {
      const ip = clientIp(headers);
      const rl = ip ? await limiter.check(ip) : { allowed: false, reason: 'unavailable' };
      if (rl.allowed) {
        useLive = true;
        remainingToday = rl.remaining;
      } else if (rl.reason === 'ip') {
        return done(json(429, { error: 'RATE_LIMIT', offer: ['byok', 'mock'] }, { 'retry-after': String(rl.retryAfter) }), { code: 'RATE_LIMIT' });
      } else {
        fallbackCode = rl.reason === 'global' ? 'GLOBAL_CAP' : 'KV_UNAVAILABLE';
        remainingToday = 0;
      }
    }
    // The public lookup runs only for a request the limiter already counted (live mode), also in the provider-failure re-run.
    const baseDeps = { scoreFit, lib, mock, clock, rand, ...(useLive && typeof deps.publicLookup === 'function' ? { publicLookup: deps.publicLookup } : {}) };
    let out = null;
    let mode = 'mock-fallback';
    if (useLive) {
      try {
        const model = env.GEMINI_MODEL || undefined;
        const llm = createLlm({ apiKey: env.GEMINI_API_KEY, model });
        out = await screenPosting({ posting, resume, criteria, seen, ports: { ...baseDeps, llm }, mode: 'live', model: llm.model || 'live', deadlineMs: t0 + deadlineSec * 1000 });
        mode = out.llmDisabled ? 'mock-fallback' : 'live';
        if (out.llmDisabled) fallbackCode = 'PROVIDER_LIMIT';
      } catch (e) {
        out = null;
        fallbackCode = e instanceof LlmError && e.fatal ? 'PROVIDER_AUTH' : 'PROVIDER_ERROR';
      }
    }
    if (!out) {
      try {
        out = await screenPosting({ posting, resume, criteria, seen, ports: { ...baseDeps, llm: mock }, mode: 'mock', model: 'mock' });
      } catch {
        return done(json(500, { error: 'INTERNAL' }), { code: 'INTERNAL' });
      }
    }
    return done(json(200, { result: out.result, trail: out.trail, meta: { mode, degraded: Boolean(out.result.degraded), remainingToday } }), { mode, verdict: out.result.verdict, code: mode === 'live' ? undefined : fallbackCode });
  };
}
