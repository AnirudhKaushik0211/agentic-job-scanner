// Deterministic tools. Each run(env, state) mutates state and returns {ok, output}; output is whitelisted by trail.mjs.
import { defineTool } from './registry.mjs';
import { regexFacts, mergeFacts, matchConflict, resolveFunding } from '../policy.mjs';
import { dedupe } from '../dedupe.mjs';
import { normKey } from '../text.mjs';
import { detectFundingStage } from '../funding.mjs';

export function findCompany(companies, name) {
  const n = normKey(String(name || '').replace(/\(.*?\)/g, ''));
  return (companies || []).find((c) => [c.name, ...(c.aliases || [])].some((x) => normKey(String(x).replace(/\(.*?\)/g, '')) === n)) || null;
}

const sourceInfo = (state) => ({ company: state.posting.company, aliases: (state.entry && state.entry.aliases) || [] });

export const parseFactsRegex = defineTool({
  name: 'parse_facts_regex',
  effects: ['none'],
  inputSchema: { posting: 'object', criteria: 'object' },
  run(env, state) {
    state.entry = findCompany(env.companies, state.posting.company);
    state.rx = regexFacts(state.posting, env.criteria);
    const jd = detectFundingStage(state.posting.text);
    state.jdStage = jd && jd.stage ? jd : null;
    state.facts = mergeFacts(state.rx, null, state.posting, env.criteria);
    return { ok: true, output: { minYears: state.rx.years, pmYears: state.rx.pmYears, payStated: state.rx.pay.stated, requiresPmTitle: state.rx.requiresPmTitle } };
  },
});

export const checkDuplicates = defineTool({
  name: 'check_duplicates',
  effects: ['none'],
  inputSchema: { seenLines: 'array' },
  run(env, state) {
    const info = sourceInfo(state);
    state.dedupe = dedupe({ name: info.company, aliases: info.aliases }, { id: state.posting.id, title: state.posting.title }, env.seenLines);
    const l = state.dedupe.line;
    return { ok: true, output: { status: state.dedupe.status, line: l ? `${l.file}:${l.n}` : undefined } };
  },
});

export const checkConflict = defineTool({
  name: 'check_conflict',
  effects: ['none'],
  inputSchema: { criteria: 'object' },
  run(env, state) {
    const info = sourceInfo(state);
    state.conflict = matchConflict({ criteria: env.criteria, company: info.company, aliases: info.aliases, text: state.posting.text, signals: [], extra: state.posting.extraConflict || null });
    return { ok: true, output: { hit: Boolean(state.conflict) } };
  },
});

export const checkLevel = defineTool({
  name: 'check_level',
  effects: ['none'],
  inputSchema: {},
  run(env, state) {
    const y = state.facts.years;
    const c = env.criteria;
    const bucket = y >= c.skipAtYears ? 'skip' : y >= c.stretchAtYears ? 'stretch' : state.rx.yearsStated ? 'ok' : 'unknown';
    return { ok: true, output: { years: y, bucket } };
  },
});

export const checkPay = defineTool({
  name: 'check_pay',
  effects: ['none'],
  inputSchema: {},
  run(env, state) {
    const p = state.facts.pay;
    return { ok: true, output: { stated: p.stated, annualInr: p.stated ? p.annualInr : undefined, belowFloor: p.stated && p.annualInr < env.criteria.payFloorAnnualInr } };
  },
});

export const checkFunding = defineTool({
  name: 'check_funding',
  effects: ['local-read'],
  inputSchema: {},
  run(env, state) {
    state.funding = resolveFunding({ entry: state.entry, posting: state.posting, recall: state.recall || null, jdStage: state.jdStage, publicStage: state.publicStage });
    const f = state.funding;
    return { ok: true, output: { source: f.source, rank: f.rank, verified: f.verified, excluded: f.excluded } };
  },
});

export const classifyRole = defineTool({
  name: 'classify_role',
  effects: ['none'],
  inputSchema: {},
  run(_env, state) {
    return { ok: true, output: { family: state.facts.family, titlePass: state.facts.title.pass, titleMissing: Boolean(state.facts.titleMissing) } };
  },
});

export const PREFILTER = [checkDuplicates, checkConflict, checkLevel, checkPay, checkFunding, classifyRole];
