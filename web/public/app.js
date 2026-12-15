// Browser entry. Modes: (a) own Gemini key in the browser, (b) owner key via /api/screen, (c) mock in the browser.
// All output is written with textContent; no markup is ever built from user or model text.
// The logic below the DOM section is exported so tests can run it under Node with fetch and the DOM stubbed.
import { validateScreenInput, screenPosting } from './core/screen.mjs';
import { makeScoreFit } from './core/fit.mjs';
import { createMockProvider } from './core/llm/mock.mjs';
import { createGeminiProvider } from './core/llm/gemini.mjs';
import { LlmError } from './core/llm/provider.mjs';
import { detectPosting } from './core/detect.mjs';
import { parseResumeFile, LIMITS } from './resume-file.js';
import { loadResume, saveResume, clearResume, mergeDetected } from './resume-store.js';
import * as lib from './vendor/fitchecker.bundle.mjs';
const scoreFit = makeScoreFit(lib);
const mock = createMockProvider({ lib });
// Mode (b) request. It is built only from the allow-listed fields below, so a key held in `form` can never reach it.
export function buildApiRequest(form) {
  const payload = { posting: form.posting, resume: form.resume, criteria: form.criteria };
  if (Array.isArray(form.seen) && form.seen.length) payload.seen = form.seen;
  return { url: '/api/screen', init: { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) } };
}
// Modes (a) and (c): run the shared core in this page. form: {posting, resume, criteria, seen}.
// Returns {ok:true, result, trail, meta} | {ok:false, fields} | {ok:false, code}.
export async function screenInBrowser(form, { mode = 'mock', apiKey = '', fetchImpl = globalThis.fetch, clock = { now: () => Date.now() }, rand } = {}) {
  const v = validateScreenInput({ posting: form.posting, resume: form.resume, criteria: form.criteria, seen: form.seen });
  if (!v.ok) return { ok: false, fields: v.fields };
  const base = { scoreFit, lib, mock, clock, rand };
  const input = { posting: v.value.posting, resume: v.value.resume, criteria: v.value.criteria, seen: v.value.seen };
  if (mode === 'byok') {
    if (!apiKey) return { ok: false, code: 'KEY_MISSING' };
    try {
      const llm = createGeminiProvider({ apiKey, fetchImpl, timeoutMs: 12000, maxOutputTokens: 1024 });
      const out = await screenPosting({ ...input, ports: { ...base, llm }, mode: 'live', model: llm.model, deadlineMs: clock.now() + 40000 });
      return { ok: true, result: out.result, trail: out.trail, meta: { mode: out.llmDisabled ? 'mock-fallback' : 'live', degraded: Boolean(out.result.degraded), remainingToday: null } };
    } catch (e) {
      if (e instanceof LlmError && e.fatal) return { ok: false, code: e.code === 'AUTH' ? 'KEY_REJECTED' : e.code };
      return { ok: false, code: 'PROVIDER_ERROR' };
    }
  }
  const out = await screenPosting({ ...input, ports: { ...base, llm: mock }, mode: 'mock', model: 'mock' });
  return { ok: true, result: out.result, trail: out.trail, meta: { mode: 'mock', degraded: Boolean(out.result.degraded), remainingToday: null } };
}
// Mode (b): POST to the same-origin function.
export async function screenOnServer(form, { fetchImpl = globalThis.fetch } = {}) {
  const req = buildApiRequest(form);
  let res;
  try {
    res = await fetchImpl(req.url, req.init);
  } catch {
    return { ok: false, code: 'NETWORK' };
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (res.status === 200 && data && data.result) return { ok: true, result: data.result, trail: data.trail, meta: data.meta };
  return { ok: false, status: res.status, code: (data && data.error) || 'ERROR', fields: (data && data.fields) || [] };
}
const DETECTED = ['company', 'title', 'url', 'location', 'payText', 'fundingStage'];
const FUNDING_LABELS = { user: 'set by you', 'jd-text': 'from JD text', public: 'public source: Wikidata', model: 'model recall, unverified', unknown: 'unknown' };
const lines = (s) => String(s || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
const list = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
// get(id) returns the field's string value (or boolean for checkboxes).
export function readCriteria(get) {
  const n = (id) => Number(get(id));
  return {
    minFundingStage: get('c-minFundingStage'),
    experienceYears: n('c-experienceYears'),
    hasPmTitle: Boolean(get('c-hasPmTitle')),
    pmYears: n('c-pmYears'),
    stretchAtYears: n('c-stretchAtYears'),
    skipAtYears: n('c-skipAtYears'),
    payFloorAnnualInr: n('c-payFloorAnnualInr'),
    payUnstated: get('c-payUnstated'),
    preferredRoleFamilies: list(get('c-preferredRoleFamilies')),
    stretchRoleFamilies: list(get('c-stretchRoleFamilies')),
    applyMinFit: n('c-applyMinFit'),
    stretchMinFit: n('c-stretchMinFit'),
    conflict: { entities: lines(get('c-conflictEntities')), phrases: lines(get('c-conflictPhrases')) },
  };
}
export function fillCriteria(set, c) {
  for (const k of ['minFundingStage', 'experienceYears', 'hasPmTitle', 'pmYears', 'stretchAtYears', 'skipAtYears', 'payFloorAnnualInr', 'payUnstated', 'applyMinFit', 'stretchMinFit']) set(`c-${k}`, c[k]);
  set('c-preferredRoleFamilies', c.preferredRoleFamilies.join(', '));
  set('c-stretchRoleFamilies', c.stretchRoleFamilies.join(', '));
  set('c-conflictEntities', c.conflict.entities.join('\n'));
  set('c-conflictPhrases', c.conflict.phrases.join('\n'));
}
const MESSAGES = {
  KEY_MISSING: 'Enter your Gemini API key for mode (a), or choose mode (c).',
  KEY_REJECTED: 'The provider rejected the key. Check it and try again.',
  MODEL_NOT_FOUND: 'The configured model was not found.',
  PROVIDER_ERROR: 'The model provider could not be reached. Try mode (c).',
  NETWORK: 'The server could not be reached.',
  RATE_LIMIT: 'The daily limit for this address is used up. Use mode (a) with your own key, or mode (c).',
  ORIGIN: 'The server rejected this page origin.',
  TOO_LARGE: 'The request is too large.',
  INPUT_INVALID: 'Some inputs are out of range.',
};
// Human text for every field path the request validation can report (src/core/screen.mjs, src/core/criteria.mjs web profile).
export const FIELD_TEXT = {
  '(body)': 'The request was not understood',
  posting: 'Job description is required',
  'posting.text': 'Job description must be 80 to 20,000 characters',
  'posting.company': 'Company must be 1 to 120 characters',
  'posting.title': 'Job title must be 1 to 200 characters',
  'posting.url': 'Link must start with http:// or https:// and be at most 500 characters',
  'posting.location': 'Location must be 1 to 120 characters',
  'posting.payText': 'Pay text must be 1 to 200 characters',
  'posting.fundingStage': 'Funding stage must be one of seed, a, b, c, d-plus, listed or established',
  resume: 'Resume must be 200 to 20,000 characters',
  seen: 'Seen list must have at most 50 lines of at most 200 characters',
  criteria: 'Criteria are not valid',
  'criteria.experienceYears': 'Your years of experience must be a number from 0 to 40',
  'criteria.hasPmTitle': 'PM title must be yes or no',
  'criteria.pmYears': 'Your PM years must be a number from 0 to 40',
  'criteria.skipAtYears': 'Skip at required years must be a whole number from 1 to 40. Stretch must be below Skip',
  'criteria.stretchAtYears': 'Stretch at required years must be a whole number from 1 to 40. Stretch must be below Skip',
  'criteria.skipOverBy': 'Skip over by must be a number from 0 to 10',
  'criteria.minFundingStage': 'Minimum funding stage is not a valid choice',
  'criteria.payFloorAnnualInr': 'Pay floor must be a number from 0 to 100,000,000',
  'criteria.payUnstated': 'When pay is unstated must be pass or stretch',
  'criteria.preferredRoleFamilies': 'Preferred role families must be a comma-separated list of known families',
  'criteria.stretchRoleFamilies': 'Stretch role families must be a comma-separated list of known families',
  'criteria.applyMinFit': 'Apply minimum fit must be a number from 0 to 100',
  'criteria.stretchMinFit': 'Stretch minimum fit must be a number from 0 to 100 and below Apply minimum fit',
  'criteria.conflict': 'Conflict list is not valid',
  'criteria.conflict.entities': 'Conflict entities must be at most 50 lines of at most 80 characters',
  'criteria.conflict.phrases': 'Conflict phrases must be at most 50 lines of at most 80 characters',
  'criteria.education': 'Education entries are not valid',
  'criteria.certifications': 'Certifications must be at most 50 items of at most 80 characters',
  'criteria.languages': 'Languages must be at most 50 items of at most 80 characters',
  'criteria.locationAliases': 'Location aliases must be at most 50 items of at most 80 characters',
  'criteria.locationLabel': 'Location label must be at most 80 characters',
  'criteria.fitRulesOverride': 'Advanced fit rules cannot be set on the web page',
};
export const messageFor = (r) => {
  if (!(r.fields && r.fields.length)) return MESSAGES[r.code] || 'The request failed.';
  const seen = new Set();
  const parts = [];
  for (const k of r.fields) {
    const text = FIELD_TEXT[k] || (/^criteria\./.test(k) ? 'Criteria are not valid' : `${k} is not valid`);
    if (!seen.has(text)) { seen.add(text); parts.push(text); }
  }
  return parts.join('. ') + '.';
};
// ---- DOM (textContent only) ----
function fill(doc, id, items) {
  const ul = doc.getElementById(id);
  ul.textContent = '';
  for (const t of items) {
    const li = doc.createElement('li');
    li.textContent = String(t);
    ul.appendChild(li);
  }
}
export function renderResult(doc, data) {
  const { result, trail, meta } = data;
  doc.getElementById('verdict').textContent = `${result.verdict}${result.fitPct === null || result.fitPct === undefined ? '' : ` (fit ${result.fitPct}%)`}`;
  doc.getElementById('meta').textContent = `Mode: ${meta.mode}${meta.degraded ? ', degraded run' : ''}${typeof meta.remainingToday === 'number' ? `, ${meta.remainingToday} screenings left today for this address` : ''}`;
  fill(doc, 'reasons', result.reasons);
  fill(doc, 'evidence', (result.evidence || []).map((e) => `${e.claim}: "${e.resume_quote}"`));
  fill(doc, 'gaps', result.gaps);
  doc.getElementById('rationale').textContent = result.rationale || '';
  fill(doc, 'trail', trail.steps.map((s) => `${s.tool} (${s.ok ? 'ok' : 'failed'}, ${s.ms} ms): ${s.why}`));
  renderTailoring(doc, result.tailoring);
  doc.getElementById('out').hidden = false;
}
export function renderTailoring(doc, t) {
  const sec = doc.getElementById('tailor-section');
  if (!t) { sec.hidden = true; return; }
  doc.getElementById('tailor-summary').textContent = t.summary ? `Suggested summary: ${t.summary}` : '';
  fill(doc, 'tailor-lines', (t.lines || []).map((l) => l.text));
  fill(doc, 'tailor-gaps', t.gaps || []);
  doc.getElementById('tailor-text').value = t.tailoredText || '';
  sec.hidden = false;
}
export function init(doc, { fetchImpl = globalThis.fetch, win = globalThis, samples = null, defaults = null, storage = null } = {}) {
  const $ = (id) => doc.getElementById(id);
  const get = (id) => (id === 'c-hasPmTitle' ? $(id).checked : $(id).value);
  const set = (id, v) => { if (id === 'c-hasPmTitle') $(id).checked = Boolean(v); else $(id).value = String(v); };
  let apiKey = '';
  let lastJd = '';
  const mode = () => (doc.querySelector ? (doc.querySelector('input[name="mode"]:checked') || { value: 'mock' }).value : 'mock');
  // Errors can come from the criteria section far below the banner, so bring the banner into view.
  const banner = (text) => {
    $('banner').textContent = text;
    $('banner').hidden = !text;
    if (text && typeof $('banner').scrollIntoView === 'function') $('banner').scrollIntoView({ block: 'center' });
  };
  const form = () => {
    const posting = { text: $('jd').value };
    for (const key of DETECTED) if ($(key).value.trim() && (key !== 'fundingStage' || touched.has(key))) posting[key] = $(key).value;
    return { posting, resume: $('resume').value, criteria: readCriteria(get), seen: lines($('seen').value) };
  };
  if (defaults) fillCriteria(set, defaults);
  const touched = new Set();
  const current = () => Object.fromEntries(DETECTED.map((k) => [k, $(k).value]));
  // The hint shows while a job description is present and the Title field is empty.
  const showTitleHint = () => { $('title-hint').hidden = Boolean($('title').value.trim()) || $('jd').value.trim().length < 80; };
  const showDetected = (vals) => {
    for (const k of DETECTED) $(k).value = vals[k];
    $('detected').hidden = !DETECTED.some((k) => String(vals[k] || '').trim()) && $('jd').value.trim().length < 80;
    showTitleHint();
  };
  const setFundingSource = (key) => { $('fundingSource').textContent = FUNDING_LABELS[key] || FUNDING_LABELS.unknown; };
  // A detected or recalled stage pre-fills the select but is never sent unless the visitor touched it.
  const applyFunding = (stage, source, basis) => {
    if (touched.has('fundingStage')) return;
    $('fundingStage').value = stage || '';
    $('fundingStage').title = basis || '';
    setFundingSource(stage ? source : 'unknown');
  };
  const applyDetected = (det, source, basis) => {
    applyFunding(det.fundingStage, source, basis);
    showDetected(mergeDetected(current(), det, touched));
  };
  for (const k of DETECTED) {
    $(k).addEventListener('input', () => {
      touched.add(k);
      if (k === 'title') showTitleHint();
      if (k === 'fundingStage') { setFundingSource('user'); $(k).title = ''; }
    });
  }
  $('jd').addEventListener('input', () => applyDetected(detectPosting($('jd').value), 'jd-text', ''));
  let sampleIdx = 0;
  $('try-sample').addEventListener('click', () => {
    if (!samples || !samples.postings.length) return;
    const p = samples.postings[sampleIdx % samples.postings.length];
    sampleIdx += 1;
    touched.clear();
    $('jd').value = p.text;
    $('resume').value = samples.resume;
    const stage = p.fundingStage || detectPosting(p.text).fundingStage || '';
    showDetected({ ...Object.fromEntries(DETECTED.map((k) => [k, p[k] || ''])), fundingStage: stage });
    $('fundingStage').title = '';
    if (p.fundingStage) { touched.add('fundingStage'); setFundingSource('user'); } else setFundingSource(stage ? 'jd-text' : 'unknown');
  });
  const store = storage;
  if (store) {
    const saved = loadResume(store);
    if (saved.remember) { $('resume').value = saved.text; $('remember').checked = true; }
  }
  const persist = () => { if (store) saveResume(store, $('resume').value, $('remember').checked); };
  $('resume').addEventListener('input', persist);
  $('remember').addEventListener('change', persist);
  // Resume file upload: parsed in this page and never sent. Only the extracted text goes into the textarea.
  let fileSeq = 0;
  $('resume-file').addEventListener('change', async () => {
    const input = $('resume-file');
    const file = input.files && input.files[0];
    if (!file) return;
    const seq = ++fileSeq;
    const status = $('resume-file-status');
    status.classList.remove('error');
    status.textContent = 'Reading file...';
    const r = await parseResumeFile(file);
    if (seq !== fileSeq) return;
    if (!r.ok) {
      status.classList.add('error');
      status.textContent = r.message;
    } else {
      const safeName = String(file.name || '').replace(/[\u0000-\u001F\u007F-\u009F]/g, '').slice(0, 80);
      $('resume').value = r.text;
      let msg = `Loaded ${r.text.length} characters from ${safeName}. This replaced the text in the box.`;
      if (r.truncated) msg += ` Only the first ${LIMITS.maxChars.toLocaleString('en-US')} characters were loaded.`;
      if (r.text.length < 200) msg += ' The text is under 200 characters, which is too short to screen.';
      status.textContent = msg;
      persist();
    }
    input.value = '';
  });
  $('clear-resume').addEventListener('click', () => {
    if (store) clearResume(store);
    $('resume').value = '';
    $('remember').checked = false;
  });
  $('tailor-copy').addEventListener('click', () => {
    const clip = win.navigator && win.navigator.clipboard;
    if (clip && typeof clip.writeText === 'function') clip.writeText($('tailor-text').value);
  });
  $('api-key').addEventListener('input', () => { apiKey = $('api-key').value; });
  for (const r of doc.querySelectorAll('input[name="mode"]')) {
    r.addEventListener('change', () => {
      apiKey = '';
      $('api-key').value = '';
      $('key-row').hidden = mode() !== 'byok';
      banner('');
    });
  }
  $('run').addEventListener('click', async () => {
    const m = mode();
    if ((m === 'byok' || m === 'server') && !$('ack').checked) { banner('Read the privacy notice and tick the box to use modes (a) and (b).'); return; }
    banner('Working...');
    const f = form();
    const r = m === 'server' ? await screenOnServer(f, { fetchImpl }) : await screenInBrowser(f, { mode: m, apiKey, fetchImpl });
    if (!r.ok) { banner(messageFor(r)); return; }
    banner(r.meta.mode === 'mock-fallback' ? 'Served by the mock provider (limit reached, key unavailable or provider error). Verdicts use the deterministic rules only.' : '');
    renderResult(doc, r);
    if (r.result.detected) applyDetected(r.result.detected, r.result.detected.fundingSource, r.result.detected.fundingBasis);
    lastJd = r.result.jdMd || '';
    $('download').hidden = !lastJd;
  });
  $('download').addEventListener('click', () => {
    if (!lastJd) return;
    const url = win.URL.createObjectURL(new win.Blob([lastJd], { type: 'text/markdown' }));
    const a = doc.createElement('a');
    a.href = url;
    a.download = 'jd.md';
    a.click();
    win.URL.revokeObjectURL(url);
  });
}
async function boot() {
  const [samples, defaults] = await Promise.all([fetch('samples.json').then((r) => r.json()), fetch('defaults.criteria.json').then((r) => r.json())]);
  let storage = null;
  try { storage = window.localStorage; } catch { storage = null; }
  init(document, { samples, defaults, storage });
}
if (typeof document !== 'undefined' && document.getElementById && document.getElementById('run')) boot();
