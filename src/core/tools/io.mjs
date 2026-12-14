// Tools that touch the outside world through ports: fetch_posting, write_jd, finish.
import { defineTool } from './registry.mjs';
import { renderJdMd } from '../render.mjs';

export const MIN_TEXT = 80;

export const fetchPosting = defineTool({
  name: 'fetch_posting',
  effects: ['local-read', 'network-read'],
  inputSchema: { posting: 'object' },
  async run(env, state) {
    let refetched = false;
    if (state.fetched && env.ports.refetch && !state.refetched) {
      // Re-fetch once when a scanned posting came back with almost no text (design decision 3).
      state.refetched = true;
      refetched = true;
      try {
        const text = await env.ports.refetch(state.posting);
        if (typeof text === 'string') state.posting.text = text;
      } catch {
        // keep the text we have
      }
    }
    state.fetched = true;
    const chars = String(state.posting.text || '').trim().length;
    if (chars < MIN_TEXT && (state.refetched || !env.ports.refetch)) state.textUnavailable = true;
    return { ok: true, output: { chars, refetched } };
  },
});

export const writeJd = defineTool({
  name: 'write_jd',
  effects: ['write-local'],
  inputSchema: { verdict: 'string' },
  async run(env, state, ctx) {
    state.jdMd = renderJdMd(ctx.result);
    if (!env.ports.jdWriter) {
      state.written = true;
      return { ok: true, output: { written: false, reason: 'no_writer' } };
    }
    try {
      const r = await env.ports.jdWriter({ posting: state.posting, verdict: state.decision.verdict, md: state.jdMd });
      state.written = true;
      state.jdPath = r.path || null;
      return { ok: r.reason !== 'error' && r.reason !== 'outside_root', output: { written: Boolean(r.written), reason: r.reason } };
    } catch {
      state.written = true;
      return { ok: false, error: 'WRITE', output: { written: false, reason: 'error' } };
    }
  },
});

export const finish = defineTool({
  name: 'finish',
  effects: ['none'],
  inputSchema: {},
  run(_env, state) {
    state.finished = true;
    return { ok: true, output: { verdict: state.decision.verdict } };
  },
});
