// Daily rate limits backed by a shared counter store (Upstash Redis REST). Design section 11 and review finding 5:
// the per-IP counter is incremented first and the global counter only when the IP is still within its limit,
// so one abusive address cannot use up the global cap. Any store failure fails closed (the caller serves mock).
export const DEFAULTS = Object.freeze({ ipDailyLimit: 5, globalDailyCap: 150 });
const TTL_SECONDS = 90000;
async function sha256Hex(s) {
  const buf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const utcDate = (ms) => new Date(ms).toISOString().slice(0, 10);
export const secondsUntilUtcMidnight = (ms) => {
  const d = new Date(ms);
  return Math.max(1, Math.ceil((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - ms) / 1000));
};
// kv.pipeline(commands) -> Promise<array of integers>, one entry per command. Throws on any failure.
export function createRateLimiter({ kv, salt, clock, ipDailyLimit = DEFAULTS.ipDailyLimit, globalDailyCap = DEFAULTS.globalDailyCap }) {
  if (!kv || !salt) throw new Error('rate limiter needs kv and salt');
  const bump = async (key) => {
    const res = await kv.pipeline([['INCR', key], ['EXPIRE', key, String(TTL_SECONDS), 'NX']]);
    const n = Number(res && res[0]);
    if (!Number.isInteger(n) || n < 1) throw new Error('bad counter reply');
    return n;
  };
  return {
    ipDailyLimit,
    globalDailyCap,
    // Returns {allowed:true, remaining} | {allowed:false, reason:'ip'|'global'|'unavailable', retryAfter?}
    async check(ip) {
      try {
        const now = clock.now();
        const date = utcDate(now);
        const ipKey = `rl:ip:${await sha256Hex(`${ip}${salt}${date}`)}`;
        const ipCount = await bump(ipKey);
        if (ipCount > ipDailyLimit) return { allowed: false, reason: 'ip', retryAfter: secondsUntilUtcMidnight(now) };
        const globalCount = await bump(`cap:global:${date}`);
        if (globalCount > globalDailyCap) return { allowed: false, reason: 'global' };
        return { allowed: true, remaining: ipDailyLimit - ipCount };
      } catch {
        return { allowed: false, reason: 'unavailable' };
      }
    },
  };
}
// Upstash REST pipeline: POST <url>/pipeline with [["INCR","k"],...] and a bearer token. UNVERIFIED against the live service.
export function createUpstashKv({ url, token, fetchImpl = globalThis.fetch, timeoutMs = 2000 }) {
  const base = String(url).replace(/\/+$/, '');
  return {
    async pipeline(commands) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeoutMs);
      try {
        const res = await fetchImpl(`${base}/pipeline`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify(commands),
          signal: ctl.signal,
        });
        if (!res.ok) throw new Error('kv status');
        const data = await res.json();
        if (!Array.isArray(data) || data.length !== commands.length || data.some((d) => !d || d.error !== undefined)) throw new Error('kv reply');
        return data.map((d) => d.result);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
