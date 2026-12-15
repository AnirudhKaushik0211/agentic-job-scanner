// lookup_public: asks the injected public-lookup port (Wikidata, see src/adapters/public-lookup.mjs) whether the company is
// listed or large. The port is Node-side; this tool only reads its result. A failure never throws and never changes a verdict by itself.
import { defineTool } from './registry.mjs';
import { resolveFunding } from '../policy.mjs';
export const lookupPublic = defineTool({
  name: 'lookup_public',
  effects: ['network-read'],
  inputSchema: { company: 'string' },
  async run(env, state) {
    let r;
    try {
      r = await env.ports.publicLookup(state.posting.company, { signal: env.signal });
    } catch {
      r = null;
    }
    if (!r || typeof r !== 'object') r = { outcome: 'error', stage: null, requests: 0, cached: false };
    state.publicStage = r.stage === 'listed' || r.stage === 'established' ? r.stage : null;
    state.funding = resolveFunding({ entry: state.entry, posting: state.posting, recall: state.recall || null, jdStage: state.jdStage, publicStage: state.publicStage });
    const output = { outcome: r.outcome, stage: state.publicStage || 'unknown', requests: Number(r.requests) || 0, cached: Boolean(r.cached) };
    return r.outcome === 'error' ? { ok: false, error: 'LOOKUP', output } : { ok: true, output };
  },
});