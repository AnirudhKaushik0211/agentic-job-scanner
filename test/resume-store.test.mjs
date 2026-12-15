import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadResume, saveResume, clearResume, mergeDetected, RESUME_KEY, REMEMBER_KEY, RESUME_MAX } from '../web/public/resume-store.js';
const mem = () => {
  const m = new Map();
  return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } };
};
const boom = { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); }, removeItem() { throw new Error('x'); } };
test('saving requires opt-in', () => {
  const s = mem();
  assert.deepEqual(saveResume(s, 'my resume', false), { saved: false });
  assert.deepEqual(saveResume(s, 'my resume', undefined), { saved: false });
  assert.equal(s.m.size, 0);
  assert.deepEqual(saveResume(s, 'my resume', true), { saved: true });
  assert.deepEqual(loadResume(s), { text: 'my resume', remember: true });
});
test('unchecking removes the stored resume', () => {
  const s = mem();
  saveResume(s, 'my resume', true);
  saveResume(s, 'my resume', false);
  assert.equal(s.m.size, 0);
  assert.deepEqual(loadResume(s), { text: '', remember: false });
});
test('clearResume removes both keys', () => {
  const s = mem();
  saveResume(s, 'my resume', true);
  assert.ok(s.m.has(RESUME_KEY) && s.m.has(REMEMBER_KEY));
  clearResume(s);
  assert.equal(s.m.size, 0);
});
test('empty and oversize text is not saved', () => {
  const s = mem();
  assert.equal(saveResume(s, '   ', true).saved, false);
  assert.equal(saveResume(s, 'x'.repeat(RESUME_MAX + 1), true).saved, false);
  assert.equal(saveResume(s, 'x'.repeat(RESUME_MAX), true).saved, true);
});
test('a throwing or missing storage never throws', () => {
  assert.deepEqual(saveResume(boom, 'abc', true), { saved: false });
  assert.deepEqual(saveResume(boom, 'abc', false), { saved: false });
  assert.deepEqual(loadResume(boom), { text: '', remember: false });
  assert.doesNotThrow(() => clearResume(boom));
  assert.deepEqual(loadResume(null), { text: '', remember: false });
});
test('mergeDetected fills only fields the visitor has not edited', () => {
  const cur = { company: 'Mine', title: '', url: '', location: '', payText: '', fundingStage: '' };
  const det = { company: 'Detected Co', title: 'PM', location: 'Remote', url: '', payText: '', fundingStage: '' };
  const out = mergeDetected(cur, det, new Set(['company']));
  assert.equal(out.company, 'Mine');
  assert.equal(out.title, 'PM');
  assert.equal(out.location, 'Remote');
  assert.equal(mergeDetected(cur, { company: '' }, {}).company, 'Mine');
  assert.equal(mergeDetected(cur, det, { title: true }).title, '');
});