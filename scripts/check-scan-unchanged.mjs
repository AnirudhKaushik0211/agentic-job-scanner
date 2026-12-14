#!/usr/bin/env node
// Owner-local regression check for the importability edit to the private scan.cjs (design D5). Never run in CI.
// Usage: node scripts/check-scan-unchanged.mjs --dir <scanner dir> [--companies <json file>]
//   <scanner dir> holds scan.cjs (edited), scan.cjs.orig (saved copy), lib.cjs, companies.json and cache/.
// Everything runs in two throw-away sandboxes, so the owner's results, reports and task folders are not touched.
// Flow: sandbox A runs scan.cjs.orig twice (the first run warms the cache, the second is the baseline); sandbox B gets
// A's warmed cache and runs scan.cjs once. stdout and every file the run produced (cache/ excluded: it holds
// fetch timestamps) must be byte-identical, and the diff must only replace the final main() call and append exports.
// Exit codes: 0 identical, 1 difference found, 2 usage or setup error.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : null;
}
const fail = (msg, code = 2) => {
  process.stderr.write(msg + '\n');
  process.exit(code);
};
const dir = arg('--dir') ? resolve(arg('--dir')) : null;
if (!dir) fail('usage: node scripts/check-scan-unchanged.mjs --dir <scanner dir> [--companies <json file>]');
for (const f of ['scan.cjs', 'scan.cjs.orig', 'lib.cjs']) if (!existsSync(join(dir, f))) fail(`missing ${f} in the scanner dir`);
const companiesOverride = arg('--companies') ? resolve(arg('--companies')) : null;

const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));

// Sandbox layout mirrors the owner's: <root>/<scanner folder>/, <root>/Resume/ (logs), <root>/.agents/tasks (output).
function makeSandbox(scriptSource) {
  const root = mkdtempSync(join(tmpdir(), 'scan-regress-'));
  const sd = join(root, 'scanner');
  mkdirSync(sd, { recursive: true });
  cpSync(join(dir, 'lib.cjs'), join(sd, 'lib.cjs'));
  writeFileSync(join(sd, 'scan.cjs'), readFileSync(join(dir, scriptSource)));
  const comp = companiesOverride || join(dir, 'companies.json');
  if (existsSync(comp)) cpSync(comp, join(sd, 'companies.json'));
  if (existsSync(join(dir, 'cache'))) cpSync(join(dir, 'cache'), join(sd, 'cache'), { recursive: true });
  const logs = join(dir, '..', 'Resume');
  mkdirSync(join(root, 'Resume'), { recursive: true });
  for (const f of ['JD-Screening-Checklist.md', 'Application-Tracker.md']) if (existsSync(join(logs, f))) cpSync(join(logs, f), join(root, 'Resume', f));
  return { root, sd };
}
const run = (sb) => {
  const r = spawnSync(process.execPath, [join(sb.sd, 'scan.cjs')], { cwd: sb.sd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) fail(`scan run failed with exit ${r.status}`);
  return r.stdout;
};
const snapshot = (root) => {
  const m = new Map();
  for (const f of walk(root)) {
    const rel = relative(root, f).split('\\').join('/');
    if (rel.startsWith('scanner/cache/') || rel === 'scanner/scan.cjs') continue;
    m.set(rel, readFileSync(f));
  }
  return m;
};

const a = makeSandbox('scan.cjs.orig');
const b = makeSandbox('scan.cjs');
let code = 0;
try {
  run(a); // warms the cache
  const baselineOut = run(a);
  const baseline = snapshot(a.root);
  cpSync(join(a.sd, 'cache'), join(b.sd, 'cache'), { recursive: true, force: true });
  const editedOut = run(b);
  const edited = snapshot(b.root);
  const diffs = [];
  if (baselineOut !== editedOut) diffs.push('stdout differs');
  for (const k of new Set([...baseline.keys(), ...edited.keys()])) {
    if (!baseline.has(k)) diffs.push(`only after the edit: ${k}`);
    else if (!edited.has(k)) diffs.push(`only in the baseline: ${k}`);
    else if (!baseline.get(k).equals(edited.get(k))) diffs.push(`content differs: ${k}`);
  }
  // Diff shape: one removed line (the final main() call) and added lines for the guard and the exports.
  const d = spawnSync('git', ['diff', '--no-index', '-U0', join(dir, 'scan.cjs.orig'), join(dir, 'scan.cjs')], { encoding: 'utf8' });
  const lines = d.stdout.split(/\r?\n/);
  const removed = lines.filter((l) => l.startsWith('-') && !l.startsWith('---'));
  const added = lines.filter((l) => l.startsWith('+') && !l.startsWith('+++'));
  const hunks = lines.filter((l) => l.startsWith('@@')).length;
  if (removed.length !== 1 || !/main\(\)\.catch/.test(removed[0])) diffs.push(`diff removes ${removed.length} line(s); expected only the final main() call`);
  if (added.length !== 2 || !/require\.main === module/.test(added[0]) || !/module\.exports/.test(added[1])) diffs.push(`diff adds ${added.length} line(s); expected the require.main guard and module.exports`);
  if (diffs.length) {
    code = 1;
    process.stderr.write(`scan regression: ${diffs.length} difference(s)\n${diffs.map((x) => '  ' + x).join('\n')}\n`);
  } else process.stdout.write(`scan regression: identical (${baseline.size} files compared, ${hunks} diff hunk(s); adjacent edits form one hunk)\n`);
} finally {
  rmSync(a.root, { recursive: true, force: true });
  rmSync(b.root, { recursive: true, force: true });
}
process.exitCode = code;
