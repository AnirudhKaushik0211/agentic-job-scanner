// Public company lookup against Wikidata (Node-side only; src/core is copied to the browser, this file is not).
// Only two fixed request templates on https://www.wikidata.org/w/api.php are ever sent, through the injected fetchImpl.
// The company name is only ever a percent-encoded query value. No redirects are followed, nothing is logged,
// and the function never throws. It can only report 'listed' or 'established'; it never returns a venture stage.
import { UNKNOWN_COMPANY } from '../core/funding.mjs';
const HOST = 'www.wikidata.org';
const PATH = '/w/api.php';
const QID = /^Q[1-9]\d{0,11}$/;
const COMPANY_WORDS = /company|corporation|business|enterprise|firm|conglomerate|bank|retailer|manufacturer|multinational|startup|brand|group/i;
const USER_AGENT = 'agentic-job-scanner/0.1 (+https://github.com/AnirudhKaushik0211/agentic-job-scanner)';
const EMPLOYEE_THRESHOLD = 10000;
const norm = (s) => String(s || '').normalize('NFKC');
// A Wikidata label often carries the legal form ("Infosys limited"), a posting rarely does; compare without it.
const LEGAL_FORM = /[\s,]+(?:limited|ltd\.?|inc\.?|incorporated|corporation|corp\.?|plc|llc|co\.?|company|pvt\.?(?:\s+ltd\.?)?|private\s+limited)\s*$/i;
const sameName = (label, name) => norm(label).toLowerCase().replace(LEGAL_FORM, '') === norm(name).toLowerCase().replace(LEGAL_FORM, '');
// Throws unless the URL is exactly https://www.wikidata.org/w/api.php with no credentials and no port.
export function assertAllowed(urlString) {
  const u = new URL(urlString);
  if (u.protocol !== 'https:' || u.hostname !== HOST || u.pathname !== PATH || u.username || u.password || u.port) throw new Error('url not allowed');
}
export function sanitizeName(name) {
  return norm(name).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80).trim();
}
const searchUrl = (name) => `https://${HOST}${PATH}?${new URLSearchParams({ action: 'wbsearchentities', search: name, language: 'en', uselang: 'en', type: 'item', limit: '5', format: 'json' })}`;
const entityUrl = (qid) => `https://${HOST}${PATH}?${new URLSearchParams({ action: 'wbgetentities', ids: qid, props: 'claims|labels|descriptions', languages: 'en', format: 'json' })}`;
const live = (list) => (Array.isArray(list) ? list.filter((s) => s && s.rank !== 'deprecated') : []);
const hasQualifier = (s, p) => Boolean(s && s.qualifiers && Array.isArray(s.qualifiers[p]) && s.qualifiers[p].length);
// Pure: maps Wikidata claims to 'listed' | 'established' | null.
export function stageFromClaims(claims) {
  if (!claims || typeof claims !== 'object') return null;
  if (Array.isArray(claims.P576) && claims.P576.length) return null; // dissolved
  const amounts = live(claims.P1128).map((s) => Number(s && s.mainsnak && s.mainsnak.datavalue && s.mainsnak.datavalue.value && s.mainsnak.datavalue.value.amount)).filter((n) => Number.isFinite(n));
  if (amounts.length && amounts[amounts.length - 1] >= EMPLOYEE_THRESHOLD) return 'established';
  if (live(claims.P414).some((s) => !hasQualifier(s, 'P582'))) return 'listed';
  if (live(claims.P249).length) return 'listed';
  if (live(claims.P31).some((s) => s.mainsnak && s.mainsnak.datavalue && s.mainsnak.datavalue.value && s.mainsnak.datavalue.value.id === 'Q891723')) return 'listed';
  return null;
}
async function readCapped(res, maxBytes) {
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.byteLength;
      if (n > maxBytes) {
        try { await reader.cancel(); } catch { /* already closed */ }
        throw new Error('body too large');
      }
      chunks.push(value);
    }
    const all = new Uint8Array(n);
    let at = 0;
    for (const c of chunks) { all.set(c, at); at += c.byteLength; }
    return new TextDecoder().decode(all);
  }
  const text = await res.text();
  if (text.length > maxBytes) throw new Error('body too large');
  return text;
}
export function createPublicLookup({ fetchImpl, timeoutMs = 3000, maxBytes = 1500000, maxRequests = 2, ttlMs = 3600000, maxEntries = 200, now = () => Date.now() } = {}) {
  const cache = new Map();
  const remember = (key, value) => {
    cache.delete(key);
    cache.set(key, { value, expires: now() + ttlMs });
    while (cache.size > maxEntries) cache.delete(cache.keys().next().value);
  };
  return async function lookup(company, { signal } = {}) {
    let requests = 0;
    const done = (outcome, stage = null, cached = false) => ({ outcome, stage, requests, cached });
    try {
      const name = sanitizeName(company);
      if (!name || name === UNKNOWN_COMPANY) return done('skipped');
      const key = norm(name).toLowerCase();
      const hit = cache.get(key);
      if (hit && hit.expires > now()) return { outcome: hit.value.outcome, stage: hit.value.stage, requests: 0, cached: true };
      const call = async (url) => {
        if (requests >= maxRequests) throw new Error('request cap');
        assertAllowed(url);
        requests++;
        const sig = signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), signal]) : AbortSignal.timeout(timeoutMs);
        const res = await fetchImpl(url, { redirect: 'manual', headers: { accept: 'application/json', 'user-agent': USER_AGENT }, signal: sig });
        if (!res || res.status !== 200) throw new Error('bad status');
        if (!/json/i.test((res.headers && res.headers.get && res.headers.get('content-type')) || '')) throw new Error('bad content type');
        return JSON.parse(await readCapped(res, maxBytes));
      };
      const found = await call(searchUrl(name));
      const results = found && Array.isArray(found.search) ? found.search : [];
      const match = results.find((r) => r && typeof r.id === 'string' && QID.test(r.id) && sameName(r.label, name) && COMPANY_WORDS.test(String(r.description || '')));
      if (!match) {
        remember(key, { outcome: 'not_found', stage: null });
        return done('not_found');
      }
      const entity = await call(entityUrl(match.id));
      const claims = entity && entity.entities && entity.entities[match.id] && entity.entities[match.id].claims;
      const stage = stageFromClaims(claims);
      remember(key, { outcome: 'found', stage });
      return done('found', stage);
    } catch {
      return done('error');
    }
  };
}
