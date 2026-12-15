// Shared test helpers: sample data, a fixed clock and an env factory.
import { readFileSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CRITERIA, validate } from '../../src/core/criteria.mjs';
import { createEnv, CAPS } from '../../src/core/agent.mjs';
import { createMockProvider } from '../../src/core/llm/mock.mjs';
import { scoreFit, lib } from '../../src/adapters/fit-node.mjs';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const resumeText = readFileSync(join(ROOT, 'samples', 'resume.txt'), 'utf8');
export const samplePostings = JSON.parse(readFileSync(join(ROOT, 'samples', 'postings.json'), 'utf8'));
export const mock = createMockProvider({ lib });

export const fixedClock = (start = Date.UTC(2026, 0, 15, 10, 2, 11)) => {
  let t = start;
  return { now: () => (t += 7) };
};

export const criteriaWith = (over = {}) => {
  const r = validate({ ...over });
  if (r.errors.length) throw new Error(`bad test criteria: ${r.errors.join('; ')}`);
  return r.value;
};

export function makeEnv({ criteria = criteriaWith(), llm = mock, ports = {}, seenLines = [], companies = [], caps = CAPS.cli, allowLookup = false, mode = 'mock', resume = resumeText, deadlineMs = null, tailor = false } = {}) {
  return createEnv({
    criteria, resumeText: resume, seenLines, companies, caps, allowLookup, mode, model: llm === mock ? 'mock' : 'test-model', deadlineMs, tailor,
    ports: { llm, mock, scoreFit, lib, clock: fixedClock(), rand: () => 'abcd', ...ports },
  });
}

export const posting = (over = {}) => ({ ...samplePostings[0], ...over });

// Golden files: set UPDATE_GOLDEN=1 to (re)write them.
export function checkGolden(file, actual, assert) {
  const path = join(ROOT, file);
  const text = JSON.stringify(actual, null, 2) + '\n';
  if (process.env.UPDATE_GOLDEN || !existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return;
  }
  assert.equal(text, readFileSync(path, 'utf8').replace(/\r\n/g, '\n'));
}

export { DEFAULT_CRITERIA };
