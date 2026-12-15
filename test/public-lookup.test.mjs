import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPublicLookup, stageFromClaims, assertAllowed } from '../src/adapters/public-lookup.mjs';
const json = (obj, init = {}) => new Response(JSON.stringify(obj), { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' }, ...init });
const stmt = (extra = {}) => ({ mainsnak: { snaktype: 'value' }, rank: 'normal', ...extra });
const amount = (n, rank = 'normal') => ({ mainsnak: { datavalue: { value: { amount: n } } }, rank });
const search = (label, description = 'multinational IT company', id = 'Q1000') => ({ search: [{ id, label, description }] });
const entity = (claims, id = 'Q1000') => ({ entities: { [id]: { claims } } });
// A recording stub: responds to the two Wikidata actions from the given bodies.
function stub({ searchBody, entityBody, onCall } = {}) {
  const urls = [];
  const fetchImpl = async (url, opts) => {
    urls.push({ url, opts });
    if (onCall) return onCall(url, opts);
    const action = new URL(url).searchParams.get('action');
    return json(action === 'wbsearchentities' ? searchBody : entityBody);
  };
  return { fetchImpl, urls };
}
const checkTemplate = (url) => {
  const u = new URL(url);
  assert.equal(u.protocol, 'https:');
  assert.equal(u.hostname, 'www.wikidata.org');
  assert.equal(u.pathname, '/w/api.php');
  assert.ok(['wbsearchentities', 'wbgetentities'].includes(u.searchParams.get('action')));
};
test('listed company is found through exactly two template requests', async () => {
  const s = stub({ searchBody: search('Infosys'), entityBody: entity({ P414: [stmt()] }) });
  const r = await createPublicLookup({ fetchImpl: s.fetchImpl })('Infosys');
  assert.deepEqual(r, { outcome: 'found', stage: 'listed', requests: 2, cached: false });
  assert.equal(s.urls.length, 2);
  for (const { url, opts } of s.urls) {
    checkTemplate(url);
    assert.equal(opts.redirect, 'manual');
  }
  assert.equal(new URL(s.urls[0].url).searchParams.get('search'), 'Infosys');
  assert.equal(new URL(s.urls[1].url).searchParams.get('ids'), 'Q1000');
});
test('hostile company names never change host or path and are sent as the encoded search value', async () => {
  for (const name of ['http://evil.test/x', '//evil.test', '../../etc', 'a@evil.test', 'a b%2f..', 'x\u0000y\r\nHost: evil.test']) {
    const s = stub({ searchBody: { search: [] } });
    const r = await createPublicLookup({ fetchImpl: s.fetchImpl })(name);
    assert.equal(r.outcome, 'not_found', name);
    assert.equal(s.urls.length, 1);
    checkTemplate(s.urls[0].url);
    const sent = new URL(s.urls[0].url).searchParams.get('search');
    assert.equal(sent, name.replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim());
  }
});
test('assertAllowed accepts only the fixed host and path', () => {
  assertAllowed('https://www.wikidata.org/w/api.php?action=wbsearchentities');
  for (const bad of ['http://www.wikidata.org/w/api.php', 'https://evil.test/w/api.php', 'https://www.wikidata.org/w/other.php', 'https://user:pw@www.wikidata.org/w/api.php', 'https://www.wikidata.org:8443/w/api.php', 'https://www.wikidata.org.evil.test/w/api.php', 'not a url']) {
    assert.throws(() => assertAllowed(bad), bad);
  }
});
test('a 302 is an error and its location is never requested', async () => {
  const s = stub({ onCall: async () => new Response(null, { status: 302, headers: { location: 'https://evil.test/' } }) });
  const r = await createPublicLookup({ fetchImpl: s.fetchImpl })('Acme');
  assert.equal(r.outcome, 'error');
  assert.equal(s.urls.length, 1);
  assert.equal(s.urls.some((u) => u.url.includes('evil.test')), false);
});
test('a request that never settles ends with an error within the timeout', async () => {
  const s = stub({ onCall: (_url, opts) => new Promise((_res, rej) => opts.signal.addEventListener('abort', () => rej(new Error('aborted')))) });
  const t0 = Date.now();
  const r = await createPublicLookup({ fetchImpl: s.fetchImpl, timeoutMs: 30 })('Acme');
  assert.equal(r.outcome, 'error');
  assert.ok(Date.now() - t0 < 2000);
});
test('a caller abort signal ends the lookup with an error', async () => {
  const ac = new AbortController();
  const s = stub({ onCall: (_url, opts) => new Promise((_res, rej) => opts.signal.addEventListener('abort', () => rej(new Error('aborted')))) });
  const p = createPublicLookup({ fetchImpl: s.fetchImpl })('Acme', { signal: ac.signal });
  ac.abort();
  assert.equal((await p).outcome, 'error');
});
test('oversize body, bad JSON, wrong content type and HTTP 500 are errors', async () => {
  const cases = [
    () => json({ search: [], pad: 'x'.repeat(200) }),
    () => new Response('{not json', { status: 200, headers: { 'content-type': 'application/json' } }),
    () => new Response('{}', { status: 200, headers: { 'content-type': 'text/html' } }),
    () => new Response('{}', { status: 500, headers: { 'content-type': 'application/json' } }),
  ];
  for (const make of cases) {
    const s = stub({ onCall: async () => make() });
    const r = await createPublicLookup({ fetchImpl: s.fetchImpl, maxBytes: 100 })('Acme');
    assert.equal(r.outcome, 'error');
    assert.equal(r.stage, null);
  }
});
test('a throwing fetchImpl gives an error and never throws', async () => {
  const r = await createPublicLookup({ fetchImpl: async () => { throw new Error('boom'); } })('Acme');
  assert.equal(r.outcome, 'error');
});
test('requests never exceed 2 even with two exact matches', async () => {
  const body = { search: [{ id: 'Q1', label: 'Acme', description: 'company' }, { id: 'Q2', label: 'Acme', description: 'company' }] };
  const s = stub({ searchBody: body, entityBody: entity({}, 'Q1') });
  const r = await createPublicLookup({ fetchImpl: s.fetchImpl })('Acme');
  assert.equal(s.urls.length, 2);
  assert.equal(r.requests, 2);
  const capped = stub({ searchBody: body, entityBody: entity({}, 'Q1') });
  const r2 = await createPublicLookup({ fetchImpl: capped.fetchImpl, maxRequests: 1 })('Acme');
  assert.equal(capped.urls.length, 1);
  assert.equal(r2.outcome, 'error');
});
test('only exact label matches with a company-like description count; bad ids are ignored', async () => {
  const cases = [
    { search: [{ id: 'Q1', label: 'Acme Studios', description: 'company' }] },
    { search: [{ id: 'Q1', label: 'Acme', description: 'film from 1999' }] },
    { search: [{ id: 'Q1/../x', label: 'Acme', description: 'company' }] },
    { search: [{ id: 'Q0', label: 'Acme', description: 'company' }] },
    { search: 'nope' },
  ];
  for (const body of cases) {
    const s = stub({ searchBody: body });
    const r = await createPublicLookup({ fetchImpl: s.fetchImpl })('Acme');
    assert.deepEqual(r, { outcome: 'not_found', stage: null, requests: 1, cached: false }, JSON.stringify(body));
  }
});
test('skipped for empty and unknown names, with zero requests', async () => {
  const s = stub({});
  const lookup = createPublicLookup({ fetchImpl: s.fetchImpl });
  for (const n of ['', '   ', null, undefined, 'Unknown company']) assert.deepEqual(await lookup(n), { outcome: 'skipped', stage: null, requests: 0, cached: false });
  assert.equal(s.urls.length, 0);
});
test('cache hit costs 0 requests; errors are not cached; entries expire and are evicted', async () => {
  let t = 0;
  const s = stub({ searchBody: search('Acme'), entityBody: entity({ P249: [stmt()] }) });
  const lookup = createPublicLookup({ fetchImpl: s.fetchImpl, now: () => t, ttlMs: 1000, maxEntries: 2 });
  assert.equal((await lookup('Acme')).requests, 2);
  const again = await lookup('  ACME ');
  assert.deepEqual(again, { outcome: 'found', stage: 'listed', requests: 0, cached: true });
  assert.equal(s.urls.length, 2);
  t = 2000;
  assert.equal((await lookup('Acme')).cached, false);
  let fail = true;
  const e = stub({ onCall: async () => (fail ? new Response('x', { status: 500 }) : json({ search: [] })) });
  const l2 = createPublicLookup({ fetchImpl: e.fetchImpl });
  assert.equal((await l2('Zed')).outcome, 'error');
  fail = false;
  assert.equal((await l2('Zed')).outcome, 'not_found');
  assert.equal((await l2('Zed')).cached, true);
  const ev = stub({ searchBody: { search: [] } });
  const l3 = createPublicLookup({ fetchImpl: ev.fetchImpl, maxEntries: 2 });
  for (const n of ['One', 'Two', 'Three']) await l3(n);
  await l3('One');
  assert.equal(ev.urls.length, 4);
});
test('stageFromClaims fixtures', () => {
  const nyse = { mainsnak: {}, rank: 'normal', qualifiers: {} };
  assert.equal(stageFromClaims({ P414: [nyse, stmt()], P1128: [amount('+300000')] }), 'established');
  assert.equal(stageFromClaims({ P414: [nyse] }), 'listed');
  assert.equal(stageFromClaims({ P249: [stmt()] }), 'listed');
  assert.equal(stageFromClaims({ P31: [{ mainsnak: { datavalue: { value: { id: 'Q891723' } } } }] }), 'listed');
  assert.equal(stageFromClaims({ P414: [{ ...nyse, qualifiers: { P582: [{}] } }, { ...nyse, qualifiers: { P582: [{}] } }] }), null);
  assert.equal(stageFromClaims({ P1128: [amount('+2000')] }), null);
  assert.equal(stageFromClaims({ P414: [nyse], P576: [stmt()] }), null);
  assert.equal(stageFromClaims({ P1128: [amount('+50000', 'deprecated'), amount('+500')] }), null);
  assert.equal(stageFromClaims({ P1128: [amount('+500'), amount('+20000')] }), 'established');
  assert.equal(stageFromClaims(null), null);
  assert.equal(stageFromClaims({}), null);
});
test('the adapter never returns a venture stage', async () => {
  const s = stub({ searchBody: search('Acme'), entityBody: entity({ P414: [stmt()], P1128: [amount('+20000')] }) });
  const r = await createPublicLookup({ fetchImpl: s.fetchImpl })('Acme');
  assert.ok(['listed', 'established', null].includes(r.stage));
});

test('real Wikidata shape (item 10): "Infosys limited" matches "Infosys", the first relevance hit wins and 3 large P1128 values give established', async () => {
  const realSearch = { search: [
    { id: 'Q26989', label: 'Infosys limited', description: 'Indian multinational technology company' },
    { id: 'Q134655575', label: 'Infosys', description: 'foreign company wholesaling computers in France' },
  ] };
  const claims = {
    P414: [stmt({ qualifiers: { P249: [] } }), stmt({ qualifiers: { P249: [], P580: [], P582: [] } })],
    P1128: [amount('+193383'), amount('+200364', 'preferred'), amount('+328594')],
  };
  const s = stub({ searchBody: realSearch, entityBody: entity(claims, 'Q26989') });
  const r = await createPublicLookup({ fetchImpl: s.fetchImpl })('Infosys');
  assert.deepEqual(r, { outcome: 'found', stage: 'established', requests: 2, cached: false });
  assert.equal(new URL(s.urls[1].url).searchParams.get('ids'), 'Q26989');
  const other = stub({ searchBody: { search: [{ id: 'Q5', label: 'Infosys Prize', description: 'award' }] } });
  assert.equal((await createPublicLookup({ fetchImpl: other.fetchImpl })('Infosys')).outcome, 'not_found');
});