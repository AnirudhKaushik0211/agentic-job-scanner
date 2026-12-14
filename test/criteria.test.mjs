import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validate, DEFAULT_CRITERIA } from '../src/core/criteria.mjs';

test('defaults validate and warn that the conflict guardrail is off', () => {
  const r = validate({});
  assert.deepEqual(r.errors, []);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /conflict guardrail is OFF/);
  assert.equal(r.value.applyMinFit, DEFAULT_CRITERIA.applyMinFit);
});

test('a non-empty conflict list removes the warning', () => {
  assert.deepEqual(validate({ conflict: { entities: ['Acme'], phrases: [] } }).warnings, []);
});

test('unknown keys are rejected', () => {
  const r = validate({ nope: 1 });
  assert.ok(r.errors.some((e) => /nope: unknown key/.test(e)));
});

test('ranges and types', () => {
  for (const bad of [{ experienceYears: -1 }, { experienceYears: 41 }, { skipAtYears: 0 }, { skipAtYears: 5.5 }, { skipOverBy: 11 }, { payFloorAnnualInr: 2e8 }, { applyMinFit: 101 }, { hasPmTitle: 'yes' }, { minFundingStage: 'z' }, { payUnstated: 'maybe' }, { preferredRoleFamilies: ['nope'] }, { locationLabel: 'x'.repeat(81) }]) {
    assert.ok(validate(bad).errors.length > 0, JSON.stringify(bad));
  }
});

test('ordering: skipAtYears > stretchAtYears and stretchMinFit < applyMinFit', () => {
  assert.ok(validate({ skipAtYears: 5, stretchAtYears: 5 }).errors.some((e) => /skipAtYears/.test(e)));
  assert.ok(validate({ applyMinFit: 30, stretchMinFit: 30 }).errors.some((e) => /stretchMinFit/.test(e)));
  assert.deepEqual(validate({ skipAtYears: 7, stretchAtYears: 6 }).errors, []);
});

test('conflict list limits', () => {
  assert.ok(validate({ conflict: { entities: Array(51).fill('a'), phrases: [] } }).errors.length);
  assert.ok(validate({ conflict: { entities: ['x'.repeat(81)], phrases: [] } }).errors.length);
  assert.ok(validate({ conflict: { entities: [], phrases: [], extra: 1 } }).errors.length);
});

test('education is a validated array of {degree, school, notes}', () => {
  assert.deepEqual(validate({ education: [{ degree: 'B.Tech', school: 'X', notes: '' }] }).errors, []);
  assert.ok(validate({ education: ['B.Tech'] }).errors.length);
  assert.ok(validate({ education: Array(11).fill({ degree: 'a' }) }).errors.length);
  assert.ok(validate({ education: [{ degree: 'a', gpa: 9 }] }).errors.length);
});

test('web profile rejects fitRulesOverride and large bodies', () => {
  assert.ok(validate({ fitRulesOverride: { a: 1 } }, { profile: 'web' }).errors.some((e) => /fitRulesOverride/.test(e)));
  assert.deepEqual(validate({ fitRulesOverride: {} }, { profile: 'cli' }).errors, []);
  assert.ok(validate({ conflict: { entities: Array(50).fill('x'.repeat(80)), phrases: [] } }, { profile: 'web' }).errors.some((e) => /4 KB/.test(e)));
});

test('validate does not mutate the shipped defaults', () => {
  const before = JSON.stringify(DEFAULT_CRITERIA);
  validate({ conflict: { entities: ['a'], phrases: [] } });
  assert.equal(JSON.stringify(DEFAULT_CRITERIA), before);
});
