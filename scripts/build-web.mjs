// Copies the shared core and the fit bundle into web/public/ and generates the data files. No logic lives here.
// Usage: node scripts/build-web.mjs [--check]   (--check fails when committed output is stale)
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CRITERIA } from '../src/core/criteria.mjs';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const walk = (dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)])) : []);
// Returns Map<relative path under web/public, Buffer>.
export function buildOutputs(root = ROOT) {
  const out = new Map();
  for (const f of walk(join(root, 'src', 'core'))) out.set(`core/${relative(join(root, 'src', 'core'), f).split('\\').join('/')}`, Buffer.from(readFileSync(f, 'utf8').replace(/\r\n/g, '\n'))); // LF, so a CRLF checkout does not look stale
  out.set('vendor/fitchecker.bundle.mjs', readFileSync(join(root, 'src', 'vendor', 'fitchecker.bundle.mjs')));
  const { fitRulesOverride, ...criteria } = DEFAULT_CRITERIA;
  out.set('defaults.criteria.json', Buffer.from(JSON.stringify(criteria, null, 2) + '\n'));
  const postings = JSON.parse(readFileSync(join(root, 'samples', 'postings.json'), 'utf8')).map(({ id, ...p }) => p);
  const resume = readFileSync(join(root, 'samples', 'resume.txt'), 'utf8').replace(/\r\n/g, '\n');
  out.set('samples.json', Buffer.from(JSON.stringify({ resume, postings }, null, 2) + '\n'));
  return out;
}
export function buildWeb({ root = ROOT, check = false } = {}) {
  const pub = join(root, 'web', 'public');
  const outputs = buildOutputs(root);
  const stale = [];
  for (const [rel, data] of outputs) {
    const p = join(pub, rel);
    if (!existsSync(p) || !readFileSync(p).equals(data)) stale.push(rel);
  }
  const extra = [...walk(join(pub, 'core')), ...walk(join(pub, 'vendor'))].map((f) => relative(pub, f).split('\\').join('/')).filter((r) => !outputs.has(r));
  if (check) return { stale: [...stale, ...extra] };
  for (const rel of extra) rmSync(join(pub, rel));
  for (const [rel, data] of outputs) {
    if (!stale.includes(rel)) continue;
    mkdirSync(dirname(join(pub, rel)), { recursive: true });
    writeFileSync(join(pub, rel), data);
  }
  return { stale: [], written: stale.length };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  const r = buildWeb({ check });
  if (check && r.stale.length) {
    process.stderr.write(`web/public is stale: ${r.stale.join(', ')}\n`);
    process.exitCode = 1;
  } else process.stdout.write(check ? 'web/public is up to date\n' : `web/public built (${r.written} files written)\n`);
}
