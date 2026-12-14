// Provider port and the single choke point that validates every model output (invariant I3).
import { VALIDATORS } from '../schemas.mjs';

export class LlmError extends Error {
  // code: RATE_LIMIT | AUTH | MODEL_NOT_FOUND | NETWORK | TIMEOUT | BAD_JSON | SCHEMA | PROVIDER
  constructor(code, message, { fatal = false } = {}) {
    super(message);
    this.name = 'LlmError';
    this.code = code;
    this.fatal = fatal;
  }
}

// llm.generate({task, input, signal}) -> {json, usage: {in, out}}
// Returns {value, attempts, usage}. With repair=true, one re-invocation carries the validator messages.
export async function generateValidated(llm, { task, input, signal, repair = false }) {
  const validate = VALIDATORS[task];
  if (!validate) throw new LlmError('SCHEMA', `no validator for task ${task}`);
  const maxAttempts = repair ? 2 : 1;
  const usage = { in: 0, out: 0 };
  let problems = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let res;
    try {
      res = await llm.generate({ task, input: attempt > 1 ? { ...input, repair: problems } : input, signal });
    } catch (e) {
      if (e instanceof LlmError && e.code === 'BAD_JSON') {
        problems = ['reply was not valid JSON'];
        continue;
      }
      throw e;
    }
    usage.in += (res.usage && res.usage.in) || 0;
    usage.out += (res.usage && res.usage.out) || 0;
    const v = validate(res.json);
    if (v.ok) return { value: v.value, attempts: attempt, usage };
    problems = v.errors;
  }
  throw new LlmError('SCHEMA', `model output failed validation for ${task}`);
}
