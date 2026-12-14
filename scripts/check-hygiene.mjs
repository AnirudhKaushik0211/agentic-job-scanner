#!/usr/bin/env node
// Public-repo hygiene scan. Exit 0 when clean, 1 when findings exist.
// Scans src/ api/ web/ docs/ samples/ config.example/ README.md. The vendored upstream copy and the generated
// web/public/core and web/public/vendor copies are skipped (they are byte copies of scanned or upstream files).
// Local-only extra: every term in the gitignored config/hygiene-denylist.txt (CI has no such file).
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, relative, resolve, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCAN_ROOTS = ['src', 'api', 'web', 'docs', 'samples', 'config.example', 'README.md'];
const SKIP_PREFIXES = ['src/vendor/', 'web/public/core/', 'web/public/vendor/'];
const TEXT_EXT = new Set(['.mjs', '.js', '.cjs', '.json', '.md', '.html', '.css', '.txt']);
const CODE_EXT = new Set(['.mjs', '.js', '.cjs']);
const WALK_SKIP_DIRS = new Set(['.git', 'node_modules', 'vendor', 'config', 'runs', 'out']);
// Files that may call a bare fetch(): the Gemini provider, the rate limiter (Upstash) and the page (static data).
const FETCH_ALLOWED = new Set(['src/core/llm/gemini.mjs', 'web/ratelimit.mjs', 'web/public/app.js']);

const RULES = [
  { id: 'drive-letter-path', re: /(?<![A-Za-z0-9])[A-Za-z]:(?:\\|\/(?!\/))/, msg: 'drive-letter absolute path' },
  { id: 'email', re: /[A-Za-z0-9._%+-]+@(?!example\.(?:com|org|net)\b)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/, msg: 'email address' },
  { id: 'google-key', re: /AIza[0-9A-Za-z_-]{35}/, msg: 'Google API key pattern' },
  { id: 'key-assignment', re: /GEMINI_API_KEY\s*=\s*\S/, msg: 'GEMINI_API_KEY assignment with a value' },
  { id: 'private-key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, msg: 'private key block' },
  { id: 'aws-key', re: /AKIA[0-9A-Z]{16}/, msg: 'cloud access key pattern' },
  { id: 'internal-host', re: /\b[a-z0-9.-]*(?:\.corp\.amazon\.com|\.a2z\.com|\.amazon\.dev)\b/i, msg: 'employer-internal hostname' },
  { id: 'html-sink', re: /\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b|document\.write\b|(?<![\w.])eval\s*\(|new\s+Function\s*\(/, msg: 'HTML or code injection sink', scope: ['web/', 'api/', 'src/'] },
  { id: 'console', re: /\bconsole\.\w+/, msg: 'console.* call', scope: ['api/', 'web/'], codeOnly: true },
  { id: 'child-process', re: /\bchild_process\b/, msg: 'child_process use', scope: ['src/', 'api/', 'web/'], codeOnly: true },
  { id: 'git-push', re: /\bgit\s+push\b/, msg: 'git push in code', scope: ['src/', 'api/', 'web/'], codeOnly: true },
];

const toPosix = (p) => p.split('\\').join('/');
function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return WALK_SKIP_DIRS.has(e.name) ? [] : walk(join(dir, e.name));
    return [join(dir, e.name)];
  });
}
function listFiles(root) {
  const out = [];
  for (const r of SCAN_ROOTS) {
    const p = join(root, r);
    if (!existsSync(p)) continue;
    if (statSync(p).isFile()) out.push(p);
    else out.push(...walk(p));
  }
  return out;
}

// Returns [{file, line, rule, msg}] relative to root.
export function scanRepo(root = ROOT) {
  const findings = [];
  const add = (file, line, rule, msg) => findings.push({ file, line, rule, msg });
  // .docx files outside samples/ (whole repo, minus ignored and vendored folders).
  for (const f of walk(root)) {
    const rel = toPosix(relative(root, f));
    if (extname(f).toLowerCase() === '.docx' && !rel.startsWith('samples/')) add(rel, 0, 'docx', '.docx file outside samples/');
  }
  const denyFile = join(root, 'config', 'hygiene-denylist.txt');
  const deny = existsSync(denyFile)
    ? readFileSync(denyFile, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#')).map((s) => s.toLowerCase())
    : [];
  for (const f of listFiles(root)) {
    const rel = toPosix(relative(root, f));
    if (SKIP_PREFIXES.some((p) => rel.startsWith(p))) continue;
    const ext = extname(f).toLowerCase();
    if (!TEXT_EXT.has(ext)) continue;
    const lines = readFileSync(f, 'utf8').split(/\r?\n/);
    lines.forEach((text, i) => {
      for (const rule of RULES) {
        if (rule.scope && !rule.scope.some((s) => rel.startsWith(s))) continue;
        if (rule.codeOnly && !CODE_EXT.has(ext)) continue;
        if (rule.id === 'html-sink' && !CODE_EXT.has(ext) && ext !== '.html') continue;
        if (rule.re.test(text)) add(rel, i + 1, rule.id, rule.msg);
      }
      if (CODE_EXT.has(ext) && /(?:^|[^\w.$])fetch\s*\(/.test(text) && !/\basync\s+fetch\s*\(/.test(text) && !FETCH_ALLOWED.has(rel) && /^(?:src|api|web)\//.test(rel)) {
        add(rel, i + 1, 'fetch', 'fetch() outside the allowed files');
      }
      const low = text.toLowerCase();
      for (const term of deny) if (low.includes(term)) add(rel, i + 1, 'denylist', 'local denylist term');
    });
  }
  return findings;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const findings = scanRepo();
  if (findings.length) {
    for (const f of findings) process.stderr.write(`${f.file}:${f.line} [${f.rule}] ${f.msg}\n`);
    process.stderr.write(`hygiene: ${findings.length} finding(s)\n`);
    process.exitCode = 1;
  } else process.stdout.write('hygiene: clean\n');
}
