import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectFundingStage, UNKNOWN_COMPANY } from '../src/core/funding.mjs';
import { detectPosting } from '../src/core/detect.mjs';
const stage = (t) => { const d = detectFundingStage(t); return d ? d.stage : null; };
test('UNKNOWN_COMPANY is exported', () => {
  assert.equal(UNKNOWN_COMPANY, 'Unknown company');
});
test('positive phrases map to a stage', () => {
  const table = [
    ['Acme is a Series A company.', 'a'],
    ['Acme is a Series C funded company.', 'c'],
    ['We just closed our SERIES B round.', 'b'],
    ['A series-C startup.', 'c'],
    ['A Series D company.', 'd-plus'],
    ['A Series H company.', 'd-plus'],
    ['Seed stage startup.', 'seed'],
    ['We are a seed-funded team.', 'seed'],
    ['Pre-seed startup building tools.', 'seed'],
    ['We are pre-Series A.', 'seed'],
    ['Traded on NASDAQ.', 'listed'],
    ['Acme (NYSE: ACME) is hiring.', 'listed'],
    ['We are listed on NSE.', 'listed'],
    ['Shares are traded on the London Stock Exchange.', 'listed'],
    ['NSE: INFY', 'listed'],
    ['Acme is a publicly traded company.', 'listed'],
    ['We are a Fortune 500 company.', 'established'],
    ['Acme is a Fortune 100 employer.', 'established'],
    ['We are a unicorn startup.', 'd-plus'],
  ];
  for (const [t, s] of table) assert.equal(stage(t), s, t);
});
test('negative phrases give no stage', () => {
  const table = [
    'You will run a series of tasks each day.',
    'Run a series a of experiments.',
    'We covered Series 7 licensing.',
    'Experience at Series A startups is a plus.',
    'I worked at a Series B company before.',
    'See the benefits listed below.',
    'You will write React TSX files.',
    'Our clients are Fortune 500 clients.',
    'We serve a Fortune 500 company.',
    'We help Fortune 500 customers grow.',
    'You will seed the pipeline with leads.',
    'Plant a seed of trust.',
    '',
  ];
  for (const t of table) assert.equal(detectFundingStage(t), null, t);
});
test('the highest stage wins when several match', () => {
  assert.equal(stage('Seed stage startup. Later a Series B company. Now a Series C company.'), 'c');
  assert.equal(stage('A Series B company, traded on NASDAQ.'), 'listed');
  assert.equal(stage('Series A company and a Fortune 500 company'), 'established');
});
test('phrase is collapsed and at most 40 characters', () => {
  const d = detectFundingStage('We are   listed on the Imaginary Regional Stock Exchange today.');
  assert.equal(d.stage, 'listed');
  assert.ok(d.phrase.length <= 40);
  assert.equal(/\s{2}/.test(d.phrase), false);
  assert.equal(detectFundingStage('Series   C').phrase, 'Series C');
});
test('bootstrapped and YC-backed are hints only, with no stage', () => {
  assert.deepEqual(detectFundingStage('We are a bootstrapped company.'), { stage: null, phrase: 'bootstrapped', hint: 'bootstrapped' });
  assert.equal(detectFundingStage('A Y Combinator-backed startup.').stage, null);
  assert.equal(detectFundingStage('A YC-backed startup.').hint, 'yc-backed');
  assert.equal(detectFundingStage('Bootstrapped, then Series B.').stage, 'b');
});
test('non-string input returns null and detectPosting.fundingStage uses the detector', () => {
  assert.equal(detectFundingStage(null), null);
  assert.equal(detectFundingStage(42), null);
  assert.equal(detectPosting('Acme is a Series C funded company.').fundingStage, 'c');
  assert.equal(detectPosting('We are bootstrapped.').fundingStage, '');
});
