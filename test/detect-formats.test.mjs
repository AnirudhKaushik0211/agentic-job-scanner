import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectPosting } from '../src/core/detect.mjs';
import { validateScreenInput, screenPosting } from '../src/core/screen.mjs';
import { scoreFit, lib } from '../src/adapters/fit-node.mjs';
import { mock, resumeText, samplePostings } from './helpers/env.mjs';
import { constClock } from './helpers/web.mjs';
import { FORMATS, BODY } from './helpers/jd-formats.mjs';
const ports = { llm: mock, mock, scoreFit, lib, clock: constClock };
async function screen(posting) {
  const v = validateScreenInput({ posting, resume: resumeText, criteria: {} });
  assert.equal(v.ok, true, JSON.stringify(v.fields));
  return screenPosting({ ...v.value, ports });
}
const { id, ...bluebird } = samplePostings.find((p) => p.company === 'Bluebird Logistics');
test('real-world formats: company, title and the other fields are read', () => {
  for (const [name, f] of Object.entries(FORMATS)) {
    const d = detectPosting(f.text);
    for (const k of ['company', 'title', 'location', 'payText', 'fundingStage']) if (k in f) assert.equal(d[k], f[k], `${name}.${k}`);
  }
});
test('trailing notes, funding phrases and legal suffixes are removed from the company', () => {
  const c = (v) => detectPosting(`Company: ${v}\nAssociate Product Manager`).company;
  assert.equal(c('Bluebird Logistics (Series C funded)'), 'Bluebird Logistics');
  assert.equal(c('Acme Robotics [Hiring now]'), 'Acme Robotics');
  assert.equal(c('Acme Robotics - Series B'), 'Acme Robotics');
  assert.equal(c('Acme Robotics, Series B funded'), 'Acme Robotics');
  assert.equal(c('Acme Robotics Inc.'), 'Acme Robotics');
  assert.equal(c('Acme Robotics Pvt. Ltd. (Series A)'), 'Acme Robotics');
  assert.equal(c('Zed Labs, a Fabrikam Portfolio Company'), 'Zed Labs');
  assert.equal(c('Acme Robotics'), 'Acme Robotics');
});
test('company patterns: About X, About us + next line, About the company:, Join X, X is hiring, Why X, At X we, X Overview', () => {
  const d = (t) => detectPosting(`${t}\n\nWe offer a great place to work.`).company;
  assert.equal(d('About Initech:\nWe build things.'), 'Initech');
  assert.equal(d('About Us\nHooli is a software company in the city.'), 'Hooli');
  assert.equal(d('About the company: Piedpiper builds tools.'), 'Piedpiper');
  assert.equal(d('Hello\nJoin Globex and grow.'), 'Globex');
  assert.equal(d('Umbrella Health is hiring a Business Analyst.'), 'Umbrella Health');
  assert.equal(d('Why Vandelay\nBecause.'), 'Vandelay');
  assert.equal(d('At TELUS Digital, we care.'), 'TELUS Digital');
  assert.equal(d('Stark Overview\nWe make things.'), 'Stark');
  assert.equal(d('About TELUS\nAt TELUS Digital, we care.'), 'TELUS Digital', 'the more specific consistent name wins');
});
test('generic phrases are never returned as the company', () => {
  for (const h of ['About the role', 'The role', 'Overview', 'Job Description', 'About the job', 'About Us', 'About The Function', 'Role Overview', 'Company Overview', 'Why Join Us', 'Why You will love it']) {
    assert.equal(detectPosting(`${h}\nSome text about work here and there.\nMore text.`).company, '', h);
  }
});
test('section headers are never titles, and neither is a long first sentence', () => {
  for (const h of ['About the job', 'About the role', 'About us', 'Overview', 'Job Description', 'Responsibilities', 'Role Overview', 'Product Overview', 'About the Product Team', 'Key Responsibilities']) {
    assert.equal(detectPosting(`${h}\nCompany: Acme Works\nWe do many things for many people.`).title, '', h);
  }
  const long = 'We are a product team that manages the roadmap for our marketplace and hires analysts every year.';
  assert.equal(detectPosting(`${long}\nMore text follows here.`).title, '');
  assert.equal(detectPosting(`${'Senior Product Manager '.repeat(6)}\nMore text.`).title, '', 'over 90 characters');
  assert.equal(detectPosting('Join our team as a product manager.\nMore text.').title, '');
});
test('title labels in order: Title, Job Title, Position, Role, Role -, Job Role, Position Title', () => {
  for (const l of ['Title: ', 'Job Title: ', 'Position: ', 'Role: ', 'Role \u2013 ', 'Job Role: ', 'Position Title: ']) {
    assert.equal(detectPosting(`About the job\n${l}Category Manager\nSome text for the posting.`).title, 'Category Manager', l);
  }
  assert.equal(detectPosting('Product Analyst\nTitle: Category Manager\nSome text.').title, 'Category Manager', 'a label beats the first line');
});
test('title from a sentence: looking for a(n), hiring a(n), as a(n) ..., you will', () => {
  const t = (s) => detectPosting(`About the job\nAbout the Role\n${s}\nMore text for the posting.`).title;
  assert.equal(t('We are looking for an Associate Product Manager to join us.'), 'Associate Product Manager');
  assert.equal(t('Acme is hiring a Product Analyst for the city office.'), 'Product Analyst');
  assert.equal(t('As an Operations Strategist, you will plan the quarter.'), 'Operations Strategist');
  assert.equal(t('We want someone who likes puzzles.'), '');
});
test('screening the Bluebird header reads company and title and still gives Apply', async () => {
  const o = await screen({ text: FORMATS.bluebird.text.replace('\n\n' + BODY, '') + '\n\n' + bluebird.text });
  assert.equal(o.result.detected.company, 'Bluebird Logistics');
  assert.equal(o.result.detected.title, 'Associate Product Manager');
  assert.equal(o.result.detected.fundingStage, 'c');
  assert.equal(o.result.detected.fundingSource, 'jd-text');
  assert.equal(o.result.verdict, 'Apply');
});
test('the Bluebird sample with its title still gives Apply', async () => {
  const o = await screen(bluebird);
  assert.equal(o.result.verdict, 'Apply');
});
test('no title: the verdict is capped at Stretch with an explicit reason and note', async () => {
  const { title, ...noTitle } = bluebird;
  const o = await screen(noTitle);
  assert.equal(o.result.detected.title, '');
  assert.equal(o.result.verdict, 'Stretch');
  assert.ok(o.result.reasons.includes('title not detected'), o.result.reasons.join(';'));
  assert.ok(o.result.warnings.some((w) => /role-family checks used no title/.test(w)));
  assert.equal(o.trail.posting.title, '', 'no first-line fallback is used as a title');
});
test('a title typed by the user is used and lifts the cap', async () => {
  const { title, ...noTitle } = bluebird;
  const o = await screen({ ...noTitle, title: 'Associate Product Manager' });
  assert.equal(o.result.verdict, 'Apply');
  assert.equal(o.result.detected.title, 'Associate Product Manager');
  assert.equal(o.result.warnings.some((w) => /used no title/.test(w)), false);
  assert.equal(o.trail.posting.title, 'Associate Product Manager');
  const senior = await screen({ ...noTitle, title: 'Senior Product Manager' });
  assert.equal(senior.result.verdict, 'Skip', 'the typed title still goes through the title gate');
});
test('no title never raises a verdict: hard rules still skip', async () => {
  const { title, ...noTitle } = bluebird;
  const o = await screen({ ...noTitle, text: noTitle.text.replace('2+ years', '9+ years') });
  assert.equal(o.result.verdict, 'Skip');
});
test('the trail steps never contain company or title text', async () => {
  for (const p of [bluebird, (({ title, ...r }) => r)(bluebird)]) {
    const o = await screen(p);
    const steps = JSON.stringify(o.trail.steps);
    assert.equal(steps.includes('Bluebird'), false);
    assert.equal(/Associate Product Manager/i.test(steps), false);
  }
});
test('adversarial 20,000 character input is detected in well under a second', () => {
  const cases = [
    'A'.repeat(20000),
    'A '.repeat(10000),
    `About ${'Ab '.repeat(6600)}`,
    `Company: ${'(a '.repeat(6600)}`,
    `We are looking for a ${'Product '.repeat(2400)}`,
    `As a ${'Lead '.repeat(3900)}`,
    `At ${'X '.repeat(9900)}`,
    `${'Acme '.repeat(3900)} is hiring`,
    `${'Title: Role - '.repeat(1400)}`,
    `${'Product Manager\n'.repeat(1300)}`,
    `${'a\n'.repeat(10000)}`,
    `Series ${'B '.repeat(9900)}`,
    `Company: Acme ${'- Series '.repeat(2200)}`,
    `Company: ${'Acme, Inc. '.repeat(1800)}`,
    `${'INR 1 '.repeat(3300)}`,
  ];
  for (const text of cases) {
    const t0 = performance.now();
    detectPosting(text.slice(0, 20000));
    const ms = performance.now() - t0;
    assert.ok(ms < 1000, `${text.slice(0, 20)} took ${Math.round(ms)} ms`);
  }
});
