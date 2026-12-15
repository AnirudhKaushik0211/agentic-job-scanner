import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, samplePostings, resumeText } from './helpers/env.mjs';
import { SENTINEL_KEY, webPosting } from './helpers/web.mjs';
import { DEFAULT_CRITERIA } from '../src/core/criteria.mjs';
import { buildWeb } from '../scripts/build-web.mjs';
import { buildApiRequest, screenInBrowser, screenOnServer, readCriteria, fillCriteria, init, messageFor, FIELD_TEXT } from '../web/public/app.js';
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
    assert.equal(/sessionStorage|document\.cookie/.test(src), false, `${f}: storage`);
    if (!f.endsWith(join('public', 'app.js'))) assert.equal(/localStorage/.test(src), false, `${f}: localStorage outside app.js`);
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
    const classes = new Set();
    const el = {
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
      files: null,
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
  for (const id of ['detected', 'tailor-section']) els.get(id).hidden = true;
  return { els, getElementById: (id) => els.get(id), createElement: (t) => make(t), querySelectorAll: () => [], querySelector: () => null };
}
function memStorage() {
  const m = new Map();
  return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } };
}
const samplesJson = () => JSON.parse(readFileSync(join(PUB, 'samples.json'), 'utf8'));
test('DOM wiring: Try a sample, run in mock mode, detected details and tailoring render with textContent only', async () => {
  const doc = fakeDom();
  const samples = samplesJson();
  init(doc, { samples, defaults });
  assert.equal(doc.els.get('c-skipAtYears').value, String(defaults.skipAtYears));
  assert.equal(doc.els.get('detected').hidden, true);
  doc.els.get('try-sample').handlers.click();
  assert.equal(doc.els.get('jd').value, samples.postings[0].text);
  assert.equal(doc.els.get('resume').value, samples.resume);
  assert.equal(doc.els.get('detected').hidden, false);
  assert.equal(doc.els.get('company').value, samples.postings[0].company);
  await doc.els.get('run').click();
  assert.equal(doc.els.get('out').hidden, false);
  assert.ok(['Apply', 'Stretch', 'Skip'].some((v) => doc.els.get('verdict').textContent.startsWith(v)));
  assert.ok(doc.els.get('trail').children.length >= 5);
  assert.ok(doc.els.get('trail').children.every((c) => typeof c.textContent === 'string' && c.textContent.length));
  assert.equal(doc.els.get('tailor-section').hidden, false);
  assert.ok(doc.els.get('tailor-lines').children.length >= 1);
  const resumeLines = samples.resume.split(/\r?\n/);
  for (const li of doc.els.get('tailor-lines').children) assert.ok(resumeLines.includes(li.textContent), 'tailored line is a resume line');
});
test('a pasted JD without company or title still screens and fills Detected details', async () => {
  const doc = fakeDom();
  init(doc, { samples: samplesJson(), defaults });
  doc.els.get('jd').value = `Company: Acme Robotics\nJob Title: Product Manager\nLocation: Remote\n${samplesJson().postings[0].text}`;
  doc.els.get('resume').value = resumeText;
  doc.els.get('jd').handlers.input();
  assert.equal(doc.els.get('detected').hidden, false);
  assert.equal(doc.els.get('company').value, 'Acme Robotics');
  doc.els.get('title').value = 'Edited by visitor';
  doc.els.get('title').handlers.input();
  doc.els.get('jd').handlers.input();
  assert.equal(doc.els.get('title').value, 'Edited by visitor');
  await doc.els.get('run').click();
  assert.equal(doc.els.get('out').hidden, false);
});
test('resume is stored only after opt-in, restored on load and removed by Clear', () => {
  const storage = memStorage();
  const doc = fakeDom();
  init(doc, { samples: samplesJson(), defaults, storage });
  doc.els.get('resume').value = resumeText;
  doc.els.get('resume').handlers.input();
  assert.equal(storage.m.size, 0, 'nothing stored before opt-in');
  doc.els.get('remember').checked = true;
  doc.els.get('remember').handlers.change();
  assert.equal(storage.m.size, 2);
  const doc2 = fakeDom();
  init(doc2, { samples: samplesJson(), defaults, storage });
  assert.equal(doc2.els.get('resume').value, resumeText);
  assert.equal(doc2.els.get('remember').checked, true);
  doc2.els.get('clear-resume').click();
  assert.equal(storage.m.size, 0);
  assert.equal(doc2.els.get('resume').value, '');
  assert.equal(doc2.els.get('remember').checked, false);
});
test('page markup: main flow, collapsed criteria with every c-* id and #seen, mode and privacy closed', () => {
  const crit = /<details id="criteria-details">([\s\S]*?)<\/details>/.exec(html);
  assert.ok(crit, 'criteria-details has no open attribute');
  for (const id of ['c-minFundingStage', 'c-experienceYears', 'c-hasPmTitle', 'c-pmYears', 'c-stretchAtYears', 'c-skipAtYears', 'c-payFloorAnnualInr', 'c-payUnstated', 'c-preferredRoleFamilies', 'c-stretchRoleFamilies', 'c-applyMinFit', 'c-stretchMinFit', 'c-conflictEntities', 'c-conflictPhrases', 'seen']) assert.ok(crit[1].includes(`id="${id}"`), id);
  const mode = /<details id="mode-details">([\s\S]*?)<\/details>/.exec(html);
  assert.ok(mode && mode[1].includes('id="ack"') && mode[1].includes('id="api-key"'));
  assert.equal(/<details[^>]*\sopen/.test(html), false);
  for (const id of ['try-sample', 'jd', 'resume', 'remember', 'clear-resume', 'run', 'detected', 'tailor-lines', 'tailor-gaps', 'tailor-summary', 'tailor-text', 'tailor-copy', 'tailor-section']) assert.ok(html.includes(`id="${id}"`), id);
  assert.equal(html.includes('id="sample"'), false);
  assert.ok(html.includes('Saved in this browser only'));
  assert.match(html, /<input type="checkbox" id="remember">/);
  assert.ok(html.includes('Default mode runs entirely in your browser and sends nothing; see Mode and privacy for the Gemini modes.'));
});
test('requests carry only criteria, posting and resume; the storage keys never appear', () => {
  const body = buildApiRequest(form()).init.body;
  assert.equal(body.includes('ajs.resume'), false);
  assert.equal(body.includes('ajs.remember'), false);
  assert.equal(body.includes(SENTINEL_KEY), false);
});
test('resume-store.js has no literal localStorage and app.js is the only file naming it', () => {
  assert.equal(/localStorage/.test(readFileSync(join(PUB, 'resume-store.js'), 'utf8')), false);
  assert.equal(/localStorage/.test(readFileSync(join(PUB, 'app.js'), 'utf8')), true);
});
test('criteria form round-trips the defaults', () => {
  const vals = {};
  fillCriteria((id, v) => { vals[id] = v; }, defaults);
  const back = readCriteria((id) => vals[id]);
  for (const k of Object.keys(back)) assert.deepEqual(back[k], defaults[k], k);
});

// ---- funding-stage select and the Bluebird sample (stage only in the JD text) ----
const bluebird = () => samplePostings[9];
const withoutStage = (t) => t.replace('\nBluebird Logistics is a Series C funded company.', '');
test('Bluebird is the 10th web sample and has no fundingStage field of its own', () => {
  const s = samplesJson();
  assert.equal(s.postings.length, 10);
  assert.equal(s.postings[9].company, 'Bluebird Logistics');
  assert.equal('fundingStage' in s.postings[9], false);
  assert.ok(s.postings[9].text.includes('Series C'));
});
test('browser mock mode: Bluebird JD text alone gives Apply from the JD stage; without the sentence it is Stretch', async () => {
  const run = (text) => screenInBrowser({ posting: { text, title: bluebird().title, payText: bluebird().payText }, resume: resumeText, criteria: defaults, seen: [] }, { mode: 'mock' });
  const withStage = await run(bluebird().text);
  assert.equal(withStage.ok, true);
  assert.equal(withStage.result.verdict, 'Apply');
  assert.equal(withStage.result.detected.fundingStage, 'c');
  assert.equal(withStage.result.detected.fundingSource, 'jd-text');
  const removed = await run(withoutStage(bluebird().text));
  assert.equal(removed.result.verdict, 'Stretch');
  assert.equal(removed.result.detected.fundingStage, '');
  assert.equal(removed.result.detected.fundingSource, 'unknown');
  assert.equal(removed.result.facts.funding.source, 'none');
});
test('DOM: a pasted Series C JD pre-fills the select with the label from JD text, and clearing the stage resets it', () => {
  const doc = fakeDom();
  init(doc, { samples: samplesJson(), defaults });
  doc.els.get('jd').value = bluebird().text;
  doc.els.get('jd').handlers.input();
  assert.equal(doc.els.get('fundingStage').value, 'c');
  assert.equal(doc.els.get('fundingSource').textContent, 'from JD text');
  doc.els.get('jd').value = withoutStage(bluebird().text);
  doc.els.get('jd').handlers.input();
  assert.equal(doc.els.get('fundingStage').value, '');
  assert.equal(doc.els.get('fundingSource').textContent, 'unknown');
});
test('DOM mode (b): the select is sent only after the visitor touched it; a model recall pre-fills but is not sent', async () => {
  const doc = fakeDom();
  doc.querySelector = () => ({ value: 'server' });
  const text = withoutStage(bluebird().text);
  const base = await screenInBrowser({ posting: { text }, resume: resumeText, criteria: defaults, seen: [] }, { mode: 'mock' });
  const result = { ...base.result, detected: { ...base.result.detected, fundingStage: 'listed', fundingSource: 'model', fundingBasis: 'high confidence: recalled' } };
  const bodies = [];
  const fetchImpl = async (_u, init) => { bodies.push(JSON.parse(init.body)); return { status: 200, json: async () => ({ result, trail: base.trail, meta: { mode: 'live', degraded: false, remainingToday: 3 } }) }; };
  init(doc, { samples: samplesJson(), defaults, fetchImpl });
  doc.els.get('jd').value = text;
  doc.els.get('resume').value = resumeText;
  doc.els.get('jd').handlers.input();
  await doc.els.get('run').click();
  assert.equal('fundingStage' in bodies[0].posting, false);
  assert.equal(doc.els.get('fundingStage').value, 'listed');
  assert.equal(doc.els.get('fundingSource').textContent, 'model recall, unverified');
  assert.equal(doc.els.get('fundingStage').title, 'high confidence: recalled');
  await doc.els.get('run').click();
  assert.equal('fundingStage' in bodies[1].posting, false, 'a recalled value is not sent on the next run');
  doc.els.get('fundingStage').value = 'b';
  doc.els.get('fundingStage').handlers.input();
  assert.equal(doc.els.get('fundingSource').textContent, 'set by you');
  await doc.els.get('run').click();
  assert.equal(bodies[2].posting.fundingStage, 'b');
});
test('DOM: Try a sample cycles through 10 samples; Bluebird shows c from JD text and runs to Apply, the others are set by you', async () => {
  const doc = fakeDom();
  const samples = samplesJson();
  init(doc, { samples, defaults });
  for (let i = 0; i < 9; i++) {
    doc.els.get('try-sample').handlers.click();
    assert.equal(doc.els.get('fundingStage').value, samples.postings[i].fundingStage);
    assert.equal(doc.els.get('fundingSource').textContent, 'set by you');
  }
  doc.els.get('try-sample').handlers.click();
  assert.equal(doc.els.get('company').value, 'Bluebird Logistics');
  assert.equal(doc.els.get('fundingStage').value, 'c');
  assert.equal(doc.els.get('fundingSource').textContent, 'from JD text');
  await doc.els.get('run').click();
  assert.ok(doc.els.get('verdict').textContent.startsWith('Apply'));
  doc.els.get('try-sample').handlers.click();
  assert.equal(doc.els.get('company').value, samples.postings[0].company);
});
test('page markup: funding source label and the Wikidata privacy line sit beside the unchanged notice', () => {
  assert.match(html, /<span id="fundingSource" class="note">unknown<\/span>/);
  const priv = /<section id="privacy"[\s\S]*?<\/section>/.exec(html)[0];
  assert.ok(priv.indexOf('id="privacy-text"') < priv.indexOf('id="privacy-lookup"'));
  assert.ok(priv.includes('www.wikidata.org'));
});
test('messageFor maps every request field path to human text, never a raw path', async () => {
  const paths = ['(body)', 'posting', ...['text', 'company', 'title', 'url', 'location', 'payText', 'fundingStage'].map((k) => `posting.${k}`), 'resume', 'seen', 'criteria', ...Object.keys(DEFAULT_CRITERIA).map((k) => `criteria.${k}`), 'criteria.conflict.entities', 'criteria.conflict.phrases'];
  for (const p of paths) {
    assert.ok(FIELD_TEXT[p], `missing text for ${p}`);
    const msg = messageFor({ fields: [p] });
    assert.equal(msg.includes(p) && p.includes('.'), false, `raw path leaked for ${p}`);
  }
  assert.equal(messageFor({ fields: ['posting.text', 'resume'] }), 'Job description must be 80 to 20,000 characters. Resume must be 200 to 20,000 characters.');
  assert.match(messageFor({ fields: ['criteria.somethingNew'] }), /^Criteria are not valid/);
  // Real validator output is covered: every field it returns for bad input has text.
  const r = await screenInBrowser({ posting: { text: 'x', url: 'ftp://a', fundingStage: 'zz' }, resume: 'y', criteria: { ...defaults, skipAtYears: 2, stretchAtYears: 2, applyMinFit: 10, stretchMinFit: 20, payUnstated: 'no' }, seen: [] }, { mode: 'mock' });
  assert.equal(r.ok, false);
  for (const p of r.fields) assert.ok(FIELD_TEXT[p], `validator field without text: ${p}`);
});
test('DOM: stretch-at-years equal to or above skip-at-years shows a visible message and no result', async () => {
  for (const [stretch, skip] of [['4', '4'], ['7', '3']]) {
    const doc = fakeDom();
    let scrolled = 0;
    doc.els.get('banner').scrollIntoView = () => { scrolled += 1; };
    init(doc, { samples: samplesJson(), defaults });
    doc.els.get('try-sample').handlers.click();
    doc.els.get('c-stretchAtYears').value = stretch;
    doc.els.get('c-skipAtYears').value = skip;
    await doc.els.get('run').click();
    assert.equal(doc.els.get('banner').hidden, false, `${stretch}/${skip}`);
    assert.match(doc.els.get('banner').textContent, /Stretch must be below Skip/);
    assert.equal(doc.els.get('banner').textContent.includes('criteria.'), false);
    assert.equal(doc.els.get('verdict').textContent, '');
    assert.ok(scrolled >= 1, 'banner scrolled into view');
  }
});

test('title hint: shown when the JD has no detectable title, hidden once a title is present or typed', () => {
  assert.match(html, /id="title-hint"[^>]*hidden>Title not found in the text\. Add it for a more accurate screen\.</);
  const doc = fakeDom();
  init(doc, { samples: samplesJson(), defaults });
  const jd = doc.els.get('jd');
  jd.value = `About the job\nAbout the Role\nWe are building a team that works on many things for many people.\n${'More text for the posting. '.repeat(5)}`;
  jd.handlers.input();
  assert.equal(doc.els.get('title').value, '');
  assert.equal(doc.els.get('detected').hidden, false, 'the fields are reachable so the title can be typed');
  assert.equal(doc.els.get('title-hint').hidden, false);
  doc.els.get('title').value = 'Product Analyst';
  doc.els.get('title').handlers.input();
  assert.equal(doc.els.get('title-hint').hidden, true);
  jd.value = `Associate Product Manager\n${'More text for the posting. '.repeat(5)}`;
  doc.els.get('title').value = '';
  jd.handlers.input();
  assert.equal(doc.els.get('title').value, '', 'a title the visitor edited stays theirs');
});

// ---- resume file upload (client-side parse) ----
const fileOf = (name, content, extra = {}) => { const b = Buffer.from(content); return { name, size: b.length, arrayBuffer: async () => new Uint8Array(b).buffer, ...extra }; };
const pick = async (doc, file) => { const input = doc.els.get('resume-file'); input.files = [file]; await input.handlers.change(); };
const longResume = `${resumeText}`;
test('upload markup: label, accept list, exact note, polite status region, no inline handlers', () => {
  assert.match(html, /<label for="resume-file">Upload resume file \(\.docx, \.txt or \.md, up to 2 MB\)<\/label>/);
  const input = /<input type="file" id="resume-file"([^>]*)>/.exec(html);
  assert.ok(input);
  assert.ok(input[1].includes('accept=".docx,.txt,.md,text/plain,text/markdown,application/vnd.openxmlformats-officedocument.wordprocessingml.document"'));
  assert.ok(input[1].includes('aria-describedby="resume-file-note resume-file-status"'));
  assert.ok(html.includes('<p class="note" id="resume-file-note">Parsed in your browser. The file is not uploaded.</p>'));
  assert.match(html, /<p id="resume-file-status" class="note" role="status" aria-live="polite"><\/p>/);
  assert.equal(/\son[a-z]+=/i.test(html), false);
  assert.ok(html.indexOf('id="resume-file"') < html.indexOf('id="resume"'));
});
test('upload: a .txt file fills the resume box, reports the count and resets the input', async () => {
  const doc = fakeDom();
  init(doc, { samples: samplesJson(), defaults });
  doc.els.get('resume').value = 'old text';
  await pick(doc, fileOf('my resume.txt', longResume));
  assert.equal(doc.els.get('resume').value, longResume.trim());
  const status = doc.els.get('resume-file-status');
  assert.equal(status.textContent, `Loaded ${longResume.trim().length} characters from my resume.txt. This replaced the text in the box.`);
  assert.equal(status.classList.contains('error'), false);
  assert.equal(doc.els.get('resume-file').value, '');
});
test('upload: short text warns, long text reports truncation, control characters are stripped from the shown name', async () => {
  const doc = fakeDom();
  init(doc, { samples: samplesJson(), defaults });
  await pick(doc, fileOf('a\u0007b.txt', 'short resume'));
  assert.ok(doc.els.get('resume-file-status').textContent.includes('from ab.txt.'));
  assert.ok(doc.els.get('resume-file-status').textContent.endsWith('The text is under 200 characters, which is too short to screen.'));
  await pick(doc, fileOf('n'.repeat(100) + '.txt', 'x'.repeat(30000)));
  assert.equal(doc.els.get('resume').value.length, 20000);
  const s = doc.els.get('resume-file-status').textContent;
  assert.ok(s.includes('Only the first 20,000 characters were loaded.'));
  assert.ok(s.includes(`from ${'n'.repeat(80)}.`));
});
test('upload: remember ticked stores only the text; the file name is nowhere in storage; unticked stores nothing', async () => {
  const storage = memStorage();
  const doc = fakeDom();
  init(doc, { samples: samplesJson(), defaults, storage });
  await pick(doc, fileOf('private-name.txt', longResume));
  assert.equal(storage.m.size, 0, 'unticked: nothing stored');
  doc.els.get('remember').checked = true;
  doc.els.get('remember').handlers.change();
  await pick(doc, fileOf('private-name.txt', `${longResume}\nUpdated line`));
  const values = [...storage.m.values()];
  assert.deepEqual([...storage.m.keys()].sort(), ['ajs.remember.v1', 'ajs.resume.v1']);
  assert.ok(values.every((v) => v === '1' || v === doc.els.get('resume').value));
  assert.equal(storage.m.get('ajs.resume.v1'), doc.els.get('resume').value);
  assert.ok(storage.m.get('ajs.resume.v1').endsWith('Updated line'));
  assert.equal(values.some((v) => v.includes('private-name')), false);
});
test('upload: an unsupported file leaves the resume box unchanged and shows the message', async () => {
  const doc = fakeDom();
  init(doc, { samples: samplesJson(), defaults });
  doc.els.get('resume').value = 'keep me';
  await pick(doc, fileOf('cv.pdf', '%PDF-1.4 fake'));
  assert.equal(doc.els.get('resume').value, 'keep me');
  assert.equal(doc.els.get('resume-file-status').textContent, 'PDF files are not supported yet: export your resume as .docx or paste the text');
  assert.equal(doc.els.get('resume-file-status').classList.contains('error'), true);
  assert.equal(doc.els.get('resume-file').value, '');
  await pick(doc, fileOf('ok.txt', longResume));
  assert.equal(doc.els.get('resume-file-status').classList.contains('error'), false);
});
test('upload: a slower earlier parse cannot overwrite a newer one', async () => {
  const doc = fakeDom();
  init(doc, { samples: samplesJson(), defaults });
  let release;
  const gate = new Promise((r) => { release = r; });
  const slow = fileOf('slow.txt', 'SLOW '.repeat(60), { arrayBuffer: async () => { await gate; return new Uint8Array(Buffer.from('SLOW '.repeat(60))).buffer; } });
  const first = pick(doc, slow);
  await pick(doc, fileOf('fast.txt', 'FAST '.repeat(60)));
  release();
  await first;
  assert.ok(doc.els.get('resume').value.startsWith('FAST'));
  assert.ok(doc.els.get('resume-file-status').textContent.includes('fast.txt'));
});
test('upload: no network call is made, and the screening request body still has exactly posting, resume, criteria', async () => {
  const doc = fakeDom();
  doc.querySelector = () => ({ value: 'server' });
  const calls = [];
  const fetchImpl = async (u, init) => { calls.push({ u, body: init && init.body }); return { status: 200, json: async () => ({ error: 'x' }) }; };
  init(doc, { samples: samplesJson(), defaults, fetchImpl });
  await pick(doc, fileOf('r.txt', longResume));
  assert.equal(calls.length, 0, 'upload used no network');
  doc.els.get('jd').value = samplePostings[0].text;
  await doc.els.get('run').click();
  assert.equal(calls.length, 1);
  const body = JSON.parse(calls[0].body);
  assert.deepEqual(Object.keys(body).sort(), ['criteria', 'posting', 'resume']);
  assert.equal(calls[0].body.includes('r.txt'), false);
});