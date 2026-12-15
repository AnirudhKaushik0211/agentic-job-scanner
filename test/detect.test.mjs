import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectPosting } from '../src/core/detect.mjs';
import { LIMITS, validateScreenInput, screenPosting } from '../src/core/screen.mjs';
import { validateExtraction } from '../src/core/schemas.mjs';
import { scoreFit, lib } from '../src/adapters/fit-node.mjs';
import { mock, resumeText, samplePostings } from './helpers/env.mjs';
import { makeHandler, req, goodBody, webPosting, constClock } from './helpers/web.mjs';
import { extraction } from './helpers/scripted.mjs';
const EMPTY = { company: '', title: '', location: '', payText: '', url: '', fundingStage: '' };
test('detects the company on every sample posting from the text alone', () => {
  for (const p of samplePostings) {
    const d = detectPosting(p.text);
    assert.equal(d.company, p.company, p.company);
    assert.equal(d.title, '', `${p.company}: the first line is a header, not a title`);
  }
});
test('Company:, Title:, Location:, pay, url and funding labels are read', () => {
  const d = detectPosting('Company: Globex\nJob Title: Data Analyst\nLocation: Pune, India\nCompensation: INR 25-30 LPA\nApply at https://globex.example.com/jobs/7.\nGlobex is a Series B company.');
  assert.deepEqual(d, { company: 'Globex', title: 'Data Analyst', location: 'Pune, India', payText: 'INR 25-30 LPA', url: 'https://globex.example.com/jobs/7', fundingStage: 'b' });
});
test('About X, X is hiring, Join X and first-line forms give the company and title', () => {
  assert.equal(detectPosting('About Initech\nWe build things.').company, 'Initech');
  assert.equal(detectPosting('Our story\nHooli is hiring a Business Analyst.').company, 'Hooli');
  assert.equal(detectPosting('Hello there\nJoin Piedpiper and grow.').company, 'Piedpiper');
  const d = detectPosting('Senior Product Manager at Acme Robotics\nBuild the roadmap for our robots every day.');
  assert.equal(d.title, 'Senior Product Manager');
  assert.equal(d.company, 'Acme Robotics');
  assert.equal(detectPosting('Product Analyst - Globex\nWork on data.').company, 'Globex');
  assert.equal(detectPosting('Product Analyst - Remote\nWork on data.').company, '');
});
test('About the role, About us and About you are not companies', () => {
  for (const h of ['About the role', 'About us', 'About you', 'About this job']) assert.equal(detectPosting(`${h}\nJoin us today and do work.`).company, '', h);
});
test('pay, funding stage and remote work are mapped', () => {
  assert.equal(detectPosting('Salary: $90,000 - $110,000 per year').payText, '$90,000 - $110,000 per year');
  assert.equal(detectPosting('We offer 18 LPA for this role.').payText, '18 LPA');
  assert.equal(detectPosting('We raised $50M in our latest funding round.').payText, '');
  assert.equal(detectPosting('A Series D company.').fundingStage, 'd-plus');
  assert.equal(detectPosting('Seed stage startup.').fundingStage, 'seed');
  assert.equal(detectPosting('Traded on NASDAQ.').fundingStage, 'listed');
  assert.equal(detectPosting('This is a remote role.').location, 'Remote');
  assert.equal(detectPosting('This is not remote work.').location, '');
});
test('empty and garbage input gives empty strings and never throws', () => {
  for (const x of ['', '   ', null, undefined, 42, {}, '\u0000\u0001 ### ??? ']) assert.deepEqual(detectPosting(x), EMPTY);
});
test('values are capped to the screen limits', () => {
  const d = detectPosting(`Company: ${'A'.repeat(500)}\nTitle: ${'B'.repeat(500)}`);
  assert.equal(d.company.length, LIMITS.companyMax);
  assert.equal(d.title.length, LIMITS.titleMax);
});
test('validateScreenInput accepts a posting without company and title', () => {
  const v = validateScreenInput({ posting: { text: samplePostings[0].text }, resume: resumeText });
  assert.equal(v.ok, true);
  assert.equal(validateScreenInput({ posting: { company: '', text: samplePostings[0].text }, resume: resumeText }).ok, false, 'an empty string is still invalid');
});
test('extraction accepts location and optional company and title', () => {
  const { company, title, ...rest } = extraction({ location: 'Springfield' });
  const r = validateExtraction(rest);
  assert.equal(r.ok, true, r.errors && r.errors.join('; '));
  assert.equal(r.value.location, 'Springfield');
  assert.equal(r.value.company, '');
  assert.equal(validateExtraction({ ...extraction(), location: 5 }).ok, false);
});
const ports = { llm: mock, mock, scoreFit, lib, clock: constClock };
const body = (over = {}) => ({ posting: { text: samplePostings[0].text, ...over }, resume: resumeText, criteria: {} });
async function screen(over) {
  const v = validateScreenInput(body(over));
  assert.equal(v.ok, true, JSON.stringify(v.fields));
  return screenPosting({ ...v.value, ports });
}
test('result.detected is filled from the text and a user value wins', async () => {
  const a = await screen();
  assert.equal(a.result.detected.company, 'Northwind Labs');
  assert.equal(a.result.detected.title, '', 'a fallback title is never reported as detected');
  assert.equal(a.trail.posting.company, 'Northwind Labs');
  const b = await screen({ company: 'Override Co', title: 'Associate Product Manager', location: 'Berlin' });
  assert.equal(b.result.detected.company, 'Override Co');
  assert.equal(b.result.detected.title, 'Associate Product Manager');
  assert.equal(b.result.detected.location, 'Berlin');
});
test('a posting with no detectable company still runs, with a fallback that is not reported', async () => {
  const text = 'Product work\n- Own the product roadmap and backlog for vendor onboarding.\n- Run A/B testing on listing flows and track KPIs.\n- Use SQL and Python for data analysis.\n- 2+ years of experience in analytics.\n';
  const o = await screen({ text });
  assert.ok(['Apply', 'Stretch', 'Skip'].includes(o.result.verdict));
  assert.equal(o.result.detected.company, '');
  assert.equal(o.trail.posting.company, 'Unknown company');
  assert.equal(o.trail.posting.title, 'Product work');
  assert.equal(o.result.detected.title, 'Product work', 'regex first-line title, not the fallback');
});
test('handler: company and title are optional, and the rate limiter sees the same calls', async () => {
  const full = makeHandler();
  const withNames = await full.handle(req(goodBody()));
  const { company, title, ...rest } = webPosting(0);
  const logs = [];
  const bare2 = makeHandler({ log: (l) => logs.push(l) });
  const withoutNames = await bare2.handle(req(goodBody({ posting: rest })));
  assert.equal(withNames.status, 200);
  assert.equal(withoutNames.status, 200);
  assert.equal(full.kv.calls, bare2.kv.calls);
  const out = JSON.parse(withoutNames.body);
  assert.equal(out.result.detected.company, 'Northwind Labs');
  for (const l of logs) assert.deepEqual(Object.keys(l).filter((k) => !['mode', 'verdict', 'status', 'ms', 'code'].includes(k)), []);
  assert.ok(!JSON.stringify(logs).includes(samplePostings[0].text.slice(20, 60)));
  const noIp = await makeHandler().handle(req(goodBody({ posting: rest }), { headers: { 'x-real-ip': '' } }));
  assert.equal(noIp.status, 200, 'no client address: the limiter denies live mode and the mock answers');
});
