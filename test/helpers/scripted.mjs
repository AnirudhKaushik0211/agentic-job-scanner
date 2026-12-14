// A scripted LLM provider for planner and agent tests. handlers[task] is a value, a function, or an array of those (one per call).
import { LlmError } from '../../src/core/llm/provider.mjs';

export function scripted(handlers) {
  const calls = [];
  const counts = {};
  return {
    name: 'scripted',
    model: 'scripted',
    calls,
    async generate({ task, input }) {
      calls.push({ task, input });
      counts[task] = (counts[task] || 0) + 1;
      let h = handlers[task];
      if (Array.isArray(h)) h = h[Math.min(counts[task] - 1, h.length - 1)];
      if (typeof h === 'function') h = h({ task, input, n: counts[task] });
      if (h instanceof Error) throw h;
      if (h === undefined) throw new LlmError('PROVIDER', `no handler for ${task}`);
      return { json: h, usage: { in: 10, out: 5 } };
    },
  };
}

export const extraction = (over = {}) => ({
  company: 'Northwind Labs', title: 'Associate Product Manager', min_years_experience: null, years_quote: '', min_pm_years: null,
  requires_pm_title: false, pay: null, role_family: 'product', seller_entity_signals: [], injection_suspected: false, ...over,
});

export const rateLimit = () => new LlmError('RATE_LIMIT', 'quota');
