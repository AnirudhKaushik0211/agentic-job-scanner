import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, samplePostings, resumeText } from './helpers/env.mjs';
import { SENTINEL_KEY, webPosting } from './helpers/web.mjs';
import { buildWeb } from '../scripts/build-web.mjs';
import { buildApiRequest, screenInBrowser, screenOnServer, readCriteria, fillCriteria, init, messageFor } from '../web/public/app.js';
const PUB = join(ROOT, 'web', 'public');
const html = readFileSync(join(PUB, 'index.html'), 'utf8');
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
const defaults = JSON.parse(readFileSync(join(PUB, 'defaults.criteria.json'), 'utf8'));
const form = (extra = {}) => ({ posting: webPosting(0), resume: resumeText, criteria: defaults, seen: [], apiKey: SENTINEL_KEY, key: SENTINEL_KEY, ...extra });
test('buildApiRequest never contains the key, even when the form state holds it', () => {
  const r = buildApiRequest(form());
  const all = JSON.stringify(r);
  assert.equal(all.includes(SENTINEL_KEY), false);
  assert.equal(r.url, '/api/screen');
  assert.deepEqual(Object.keys(JSON.parse(r.init.body)).sort(), ['criteria', 'posting', 'resume']);
  assert.equal(JSON.stringify(r.init.headers).toLowerCase().includes('key'), false);
});
test('mode (a) sends the key only to the Gemini host, in a header, and never to our origin', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return { status: 401, json: async () => ({}) }; };
  const r = await screenInBrowser(form(), { mode: 'byok', apiKey: SENTINEL_KEY, fetchImpl });
  assert.deepEqual([r.ok, r.code], [false, 'KEY_REJECTED']);
  assert.ok(calls.length >= 1);
  for (const c of calls) {
    assert.ok(c.url.startsWith('https://generativelanguage.googleapis.com/'));
    assert.equal(c.url.includes(SENTINEL_KEY), false);
    assert.equal(c.init.headers['x-goog-api-key'], SENTINEL_KEY);
  }
  assert.equal(JSON.stringify(r).includes(SENTINEL_KEY), false);
  assert.equal((await screenInBrowser(form(), { mode: 'byok', apiKey: '', fetchImpl })).code, 'KEY_MISSING');
});
test('mode (c) makes no network call and mode (b) posts only to /api/screen', async () => {
  const fetchImpl = async () => { throw new Error('no network expected'); };
  const r = await screenInBrowser(form(), { mode: 'mock', fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(r.meta.mode, 'mock');
  const urls = [];
  const srv = await screenOnServer(form(), { fetchImpl: async (u) => { urls.push(u); return { status: 429, json: async () => ({ error: 'RATE_LIMIT' }) }; } });
  assert.deepEqual(urls, ['/api/screen']);
  assert.deepEqual([srv.ok, srv.status, srv.code], [false, 429, 'RATE_LIMIT']);
  assert.match(messageFor(srv), /own key/);
});
test('browser validation rejects out-of-range input with field names', async () => {
  const r = await screenInBrowser(form({ resume: 'too short' }), { mode: 'mock' });
  assert.deepEqual([r.ok, r.fields], [false, ['resume']]);
});
test('page markup: password key input, verbatim privacy notice, no inline script or style', () => {
  assert.match(html, /<input type="password" id="api-key" autocomplete="off"/);
  const notice = "In modes (a) and (b), the job text, resume text and criteria you paste are sent to Google's Gemini API to produce the screening. We do not store or log them. Google's free-tier terms may let Google retain and use submitted content. Do not paste anything you are not willing to send to Google. Mode (c) sends nothing.";
  assert.ok(html.includes(notice));
  for (const m of html.matchAll(/<script\b[^>]*>/gi)) assert.match(m[0], /\bsrc="app\.js"/);
  assert.equal(/<script[^>]*>\s*\S/.test(html.replace(/<script[^>]*src=[^>]*>\s*<\/script>/g, '')), false);
  assert.equal(/\sstyle\s*=|\son[a-z]+\s*=/i.test(html), false);
  assert.equal(/<(link|script|img)[^>]+(https?:)?\/\//i.test(html), false);
  assert.equal(readFileSync(join(PUB, 'style.css'), 'utf8').includes('@import'), false);
});
test('no innerHTML-class sinks, console.*, storage or cookies in web/ and api/ (hand-written files)', () => {
  const files = [...walk(join(ROOT, 'web')).filter((f) => !f.includes(join('web', 'public', 'core')) && !f.includes(join('web', 'public', 'vendor'))), ...walk(join(ROOT, 'api'))].filter((f) => /\.(m?js|html)$/.test(f));
  assert.ok(files.length >= 6);
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    assert.equal(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\s*\(|new Function|createContextualFragment/.test(src), false, `${f}: html sink`);
    assert.equal(/\bconsole\./.test(src), false, `${f}: console`);
    assert.equal(/localStorage|sessionStorage|document\.cookie/.test(src), false, `${f}: storage`);
  }
});
test('the generated core copy has no html sinks or console either', () => {
  for (const f of [...walk(join(PUB, 'core')), ...walk(join(PUB, 'vendor'))]) {
    const src = readFileSync(f, 'utf8');
    assert.equal(/innerHTML|outerHTML|document\.write|\beval\s*\(|\bconsole\./.test(src), false, f);
  }
});
test('only api/screen.mjs reads GEMINI_API_KEY from the environment', () => {
  const files = [...walk(join(ROOT, 'web')), ...walk(join(ROOT, 'api')), ...walk(join(ROOT, 'src'))].filter((f) => /\.m?js$/.test(f) && !f.includes('vendor'));
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    if (/process\.env\.GEMINI_API_KEY/.test(src)) assert.ok(f.endsWith(join('api', 'screen.mjs')), f);
  }
  assert.equal(/process\.env\.GEMINI_API_KEY/.test(readFileSync(join(ROOT, 'api', 'screen.mjs'), 'utf8')), true);
});
test('web/public is in sync with src/core, the bundle and the samples (scripts/build-web.mjs)', () => {
  assert.deepEqual(buildWeb({ check: true }).stale, []);
  const s = JSON.parse(readFileSync(join(PUB, 'samples.json'), 'utf8'));
  assert.equal(s.postings.length, samplePostings.length);
  assert.equal('fitRulesOverride' in defaults, false);
});
// ---- minimal DOM stub: records property writes and fails on any markup assignment ----
function fakeDom() {
  const els = new Map();
  const make = (tag) => {
    const handlers = {};
    const el = {
      tag, value: '', checked: false, hidden: false, children: [], _text: '', handlers,
      appendChild(c) { el.children.push(c); },
      addEventListener(ev, fn) { handlers[ev] = fn; },
      click() { return handlers.click && handlers.click(); },
      set innerHTML(_v) { throw new Error('innerHTML is forbidden'); },
      get textContent() { return el._text; },
      set textContent(v) { el._text = v; if (v === '') el.children = []; },
    };
    return el;
  };
  for (const m of html.matchAll(/\bid="([^"]+)"/g)) els.set(m[1], make('x'));
  els.get('ack').checked = true;
  return { els, getElementById: (id) => els.get(id), createElement: (t) => make(t), querySelectorAll: () => [], querySelector: () => null };
}
test('DOM wiring: sample load, run in mock mode and render with textContent only', async () => {
  const doc = fakeDom();
  const samples = JSON.parse(readFileSync(join(PUB, 'samples.json'), 'utf8'));
  init(doc, { samples, defaults });
  assert.equal(doc.els.get('sample').children.length, samples.postings.length);
  assert.equal(doc.els.get('c-skipAtYears').value, String(defaults.skipAtYears));
  doc.els.get('sample').value = '0';
  doc.els.get('sample').handlers.change();
  assert.equal(doc.els.get('company').value, samples.postings[0].company);
  await doc.els.get('run').click();
  assert.equal(doc.els.get('out').hidden, false);
  assert.ok(['Apply', 'Stretch', 'Skip'].some((v) => doc.els.get('verdict').textContent.startsWith(v)));
  assert.ok(doc.els.get('trail').children.length >= 5);
  assert.ok(doc.els.get('trail').children.every((c) => typeof c.textContent === 'string' && c.textContent.length));
});
test('criteria form round-trips the defaults', () => {
  const vals = {};
  fillCriteria((id, v) => { vals[id] = v; }, defaults);
  const back = readCriteria((id) => vals[id]);
  for (const k of Object.keys(back)) assert.deepEqual(back[k], defaults[k], k);
});
