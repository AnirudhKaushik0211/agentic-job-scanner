#!/usr/bin/env node
// CLI entry. Flags: --dry-run --source file|scan --input <path> --out <dir> --max-postings <n> --tailor.
// Exit codes: 0 success, 1 source unavailable, 2 config/input error, 3 provider fatal.
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate } from '../core/criteria.mjs';
import { createEnv, runPosting, CAPS } from '../core/agent.mjs';
import { renderReport } from '../core/render.mjs';
import { createMockProvider } from '../core/llm/mock.mjs';
import { createGeminiProvider, DEFAULT_MODEL } from '../core/llm/gemini.mjs';
import { LlmError } from '../core/llm/provider.mjs';
import { scoreFit, lib } from '../adapters/fit-node.mjs';
import { loadResumeText, InputError } from '../adapters/resume-docx.mjs';
import { readSeenLines } from '../adapters/logs.mjs';
import { createJdWriter } from '../adapters/jd-writer.mjs';
import { createRunStore } from '../adapters/run-store.mjs';
import { createPublicLookup } from '../adapters/public-lookup.mjs';
import { loadFilePostings, SourceError } from '../adapters/file-source.mjs';
import { loadScanPostings, loadScanModules, makeRefetch, ScanUnavailable } from '../adapters/scan-source.mjs';
import { slugify } from '../core/text.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const USAGE = 'usage: node src/cli/main.mjs [--dry-run] [--source file|scan] [--input <path>] [--out <dir>] [--max-postings <1-200>] [--tailor]';
const CONFIG_KEYS = ['resume', 'logs', 'scanner', 'workspaceRoot', 'outputRoot', 'provider'];

export function parseArgs(argv) {
  const out = { dryRun: false, source: null, input: null, out: null, maxPostings: 15, tailor: false };
  const takes = { '--source': 'source', '--input': 'input', '--out': 'out', '--max-postings': 'maxPostings' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--tailor') out.tailor = true;
    else if (takes[a]) {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) return { error: `${a} needs a value` };
      out[takes[a]] = v;
    } else return { error: `unknown flag: ${String(a).slice(0, 40)}` };
  }
  if (out.source !== null && !['file', 'scan'].includes(out.source)) return { error: '--source must be file or scan' };
  const n = Number(out.maxPostings);
  if (!Number.isInteger(n) || n < 1 || n > 200) return { error: '--max-postings must be an integer from 1 to 200' };
  out.maxPostings = n;
  return { args: out };
}

const pad2 = (n) => String(n).padStart(2, '0');
const localDate = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };

function readJson(file, what) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new InputError(`${what} is not valid JSON`);
  }
}

// main(argv, {cwd, env, stdout, stderr, clock, fetchImpl, sleep}) -> exit code
export async function main(argv = process.argv.slice(2), io = {}) {
  const cwd = io.cwd || process.cwd();
  const envVars = io.env || process.env;
  const out = io.stdout || ((s) => process.stdout.write(s + '\n'));
  const err = io.stderr || ((s) => process.stderr.write(s + '\n'));
  const clock = io.clock || { now: () => Date.now() };
  const parsed = parseArgs(argv);
  if (parsed.error) {
    err(`${parsed.error}\n${USAGE}`);
    return 2;
  }
  const args = parsed.args;
  try {
    // ---- config
    const cfgPath = join(cwd, 'config', 'config.json');
    const config = existsSync(cfgPath) ? readJson(cfgPath, 'config/config.json') : null;
    if (config) {
      const unknown = Object.keys(config).filter((k) => !CONFIG_KEYS.includes(k));
      if (unknown.length) throw new InputError(`config/config.json: unknown keys: ${unknown.join(', ')}`);
    }
    const critPath = join(cwd, 'config', 'criteria.json');
    if (!args.dryRun && !existsSync(critPath)) throw new InputError('config/criteria.json is required for a live run (run init, then edit it)');
    const critRes = validate(existsSync(critPath) ? readJson(critPath, 'config/criteria.json') : {});
    if (critRes.errors.length) throw new InputError(`criteria invalid: ${critRes.errors.join('; ')}`);
    const criteria = critRes.value;
    const warnings = [];
    if (!existsSync(critPath)) warnings.push('config/criteria.json not found: using the built-in example criteria');

    // ---- resume
    let resumePath = config && config.resume && config.resume.path ? resolve(cwd, config.resume.path) : null;
    if (!resumePath) {
      if (!args.dryRun) throw new InputError('resume.path is required in config/config.json for a live run');
      resumePath = join(REPO, 'samples', 'resume.docx');
      warnings.push('resume.path not configured: using the fictional sample resume');
    }
    const resumeText = loadResumeText(resumePath);

    // ---- logs
    const seen = readSeenLines(((config && config.logs) || []).map((p) => resolve(cwd, p)));
    warnings.push(...seen.warnings);

    // ---- provider
    const mock = createMockProvider({ lib });
    let llm = mock;
    let mode = 'mock';
    let model = 'mock';
    if (!args.dryRun) {
      const p = (config && config.provider) || {};
      if (p.acknowledgeDataSharing !== true) throw new InputError('live mode sends posting and resume text to Google Gemini: set provider.acknowledgeDataSharing to true in config/config.json');
      const key = envVars.GEMINI_API_KEY;
      if (!key) {
        err('GEMINI_API_KEY is not set');
        return 3;
      }
      model = p.model || DEFAULT_MODEL;
      llm = createGeminiProvider({ apiKey: key, model, fetchImpl: io.fetchImpl, sleep: io.sleep });
      mode = 'live';
      err('live mode: posting and resume text are sent to generativelanguage.googleapis.com; the detected company name is sent to www.wikidata.org');
    }

    // ---- source
    const source = args.source || (args.dryRun ? 'file' : 'scan');
    let postings;
    let rejects = [];
    let companies = [];
    let manual = [];
    let notExamined = 0;
    let refetch;
    const runWarnings = [...warnings];
    if (source === 'file') {
      if (!args.input) throw new InputError('--input is required for --source file');
      const inputPath = resolve(cwd, args.input);
      const r = loadFilePostings(inputPath);
      rejects = r.rejects;
      runWarnings.push(...r.warnings);
      notExamined = Math.max(0, r.postings.length - args.maxPostings);
      postings = r.postings.slice(0, args.maxPostings);
      const cp = join(cwd, 'config', 'companies.json');
      if (existsSync(cp)) companies = readJson(cp, 'config/companies.json');
    } else {
      const dir = config && config.scanner && config.scanner.dir ? resolve(cwd, config.scanner.dir) : null;
      const scan = loadScanModules(dir);
      const cp = join(cwd, 'config', 'companies.json');
      const r = await loadScanPostings({ scannerDir: dir, companiesPath: cp, maxPostings: args.maxPostings, scan });
      postings = r.postings;
      companies = r.companies;
      manual = r.manual;
      notExamined = r.notExamined;
      runWarnings.push(...r.warnings);
      refetch = makeRefetch(scan);
    }

    // ---- outputs
    const date = localDate(clock.now());
    const store = createRunStore({ runsDir: join(cwd, 'runs'), date });
    const outDir = args.out
      ? resolve(cwd, args.out)
      : args.dryRun
        ? resolve(cwd, 'out', 'tasks')
        : resolve(config && config.workspaceRoot ? resolve(cwd, config.workspaceRoot) : cwd, (config && config.outputRoot) || join('out', 'tasks'));
    const jdWriter = createJdWriter({ root: outDir });
    const envObj = createEnv({
      criteria, resumeText, seenLines: seen.lines, companies,
      ports: { llm, mock, scoreFit, lib, clock, jdWriter, refetch, ...(mode === 'live' ? { publicLookup: createPublicLookup({ fetchImpl: io.fetchImpl || globalThis.fetch }) } : {}) },
      caps: CAPS.cli, allowLookup: mode === 'live', mode, model, tailor: args.tailor,
    });

    const results = [];
    for (const posting of postings) {
      const res = await runPosting({ posting, env: envObj });
      res.trailFile = store.writeTrail(posting, res.trail);
      results.push(res);
      out(`${res.trail.runId} ${slugify(posting.company)}-${slugify(posting.title)} ${res.verdict} [${res.trail.steps.map((s) => s.tool).join(' > ')}]`);
    }
    for (const [i, rj] of rejects.entries()) {
      writeFileSync(join(store.dir, `invalid-${i + 1}.trail.json`), JSON.stringify({ code: rj.code, ref: rj.ref, fields: rj.fields }, null, 2) + '\n');
      runWarnings.push(`input entry rejected (${rj.code}): ${rj.ref} (${rj.fields.join(', ') || 'format'})`);
    }
    const banners = [];
    if (results.some((r) => r.degraded)) banners.push('Some postings ran degraded (model unavailable, budget reached or verification failed); see each trail');
    if (mode === 'mock') banners.push('Dry run: deterministic mock provider, no model was called');
    const report = renderReport({
      date, mode, model: mode === 'live' ? model : null, source: source === 'file' ? 'file' : 'scan (read-only job-board APIs)',
      criteriaWarnings: critRes.warnings, warnings: runWarnings, results, examined: results.length, notExamined, manualCompanies: manual, banners,
    });
    const reportPath = store.writeReport(report);
    out(`report: ${reportPath}`);
    return 0;
  } catch (e) {
    if (e instanceof InputError || e instanceof SourceError) {
      err(e.message);
      return 2;
    }
    if (e instanceof ScanUnavailable) {
      err(e.message);
      return 1;
    }
    if (e instanceof LlmError && e.fatal) {
      err(`provider error: ${e.message}`);
      return 3;
    }
    err('unexpected error');
    return 2;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; });
}
