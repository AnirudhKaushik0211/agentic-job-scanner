// Regression guards for the browser bundle boundary: the vendored Node-only module store-io.cjs once leaked into the
// browser bundle and `Buffer.from(...)` ran at module top level, which killed the live page (ReferenceError: Buffer is not defined).
// Stubbed-DOM tests could not see that, so these tests (1) scan statically and (2) evaluate the bundle in a vm context with no Node globals.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import vm from 'node:vm';
import * as nodeBundle from '../src/vendor/fitchecker.bundle.mjs';
import { ROOT, samplePostings, resumeText } from './helpers/env.mjs';
import { classifyLevel } from '../src/core/gates.mjs';
import { DEFAULT_CRITERIA } from '../src/core/criteria.mjs';
const PUB = join(ROOT, 'web', 'public');
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
const NODE_MODS = '(?:node:)?(?:fs|path|crypto|zlib|os|child_process|buffer|process)';
// Hand-written and generated browser modules: no Node-only references at all.
export function scanBrowserModule(src) {
  const s = stripComments(src);
  const problems = [];
  const rules = [
    [/\bBuffer\b/, 'bare Buffer'],
    [/\bprocess\s*\./, 'process.'],
    [/\brequire\s*\(/, 'require('],
    [/__dirname|__filename/, '__dirname/__filename'],
    [new RegExp(`\\bimport\\s[^;]*?from\\s*['"]${NODE_MODS}['"]`), 'import of a Node module'],
    [new RegExp(`\\bimport\\s*\\(\\s*['"]${NODE_MODS}['"]`), 'dynamic import of a Node module'],
    [new RegExp(`\\bimport\\s*['"]${NODE_MODS}['"]`), 'side-effect import of a Node module'],
  ];
  for (const [re, name] of rules) if (re.test(s)) problems.push(name);
  return problems;
}
// The generated bundle wraps CJS sources. Outside the wrappers nothing may touch Node globals; inside a wrapper,
// no statement at column 0 (module top level) may use Buffer/process/__dirname, and require() may only name the stubbed or bundled modules.
const WRAPPER = /^ {2}"\.\/[\w-]+\.cjs": \([^)]*\) => \{\n([\s\S]*?)\n {2}\},$/gm;
export function scanBundle(src) {
  const problems = [];
  const bodies = [...src.matchAll(WRAPPER)].map((m) => ({ name: m[0].match(/"(\.\/[\w-]+\.cjs)"/)[1], body: m[1] }));
  const outside = stripComments(src.replace(WRAPPER, ''));
  if (/\bBuffer\b/.test(outside.replace(/__Buffer/g, ''))) problems.push('bare Buffer outside module wrappers');
  for (const [re, name] of [[/\bprocess\s*\./, 'process.'], [/__dirname|__filename/, '__dirname/__filename'], [new RegExp(`\\bimport\\s[^;]*?from\\s*['"]`), 'static import'], [/\brequire\s*\(\s*['"](?:node:)?(?:fs|path|crypto|zlib)/, 'require of a Node module outside wrappers']]) {
    if (re.test(outside)) problems.push(`${name} outside module wrappers`);
  }
  for (const { name, body } of bodies) {
    if (name === './store-io.cjs') problems.push('store-io.cjs source is bundled');
    const code = stripComments(body);
    for (const line of code.split('\n')) {
      if (/^(?:const|let|var)\b[^\n]*\b(?:Buffer|process|__dirname|__filename)\b/.test(line) || /^(?:Buffer|process)\s*\./.test(line)) problems.push(`${name}: top-level use of a Node global: ${line.trim()}`);
      if (/\bprocess\s*\./.test(line) || /__dirname|__filename/.test(line)) problems.push(`${name}: ${line.trim()}`);
      if (/\bzlib\b/.test(line) && /require\s*\(/.test(line)) problems.push(`${name}: require of zlib`);
    }
    for (const m of code.matchAll(/\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      if (!['fs', 'path', 'crypto'].includes(m[1]) && !m[1].startsWith('./')) problems.push(`${name}: require('${m[1]}')`);
    }
  }
  return problems;
}
test('guard scanner: flags the bug that broke the live site and accepts clean input', () => {
  const broken = `const __sources = {\n  "./store-io.cjs": (module, exports, require, Buffer) => {\nconst crypto = require('crypto');\nconst MAGIC = Buffer.from('JDFCENC1', 'utf8');\n  },\n};\n`;
  assert.ok(scanBundle(broken).some((p) => /store-io\.cjs source is bundled/.test(p)));
  assert.ok(scanBundle(broken).some((p) => /top-level use of a Node global/.test(p)));
  const topLevel = `const __Buffer = {};\nconst MAGIC = Buffer.from('x');\n`;
  assert.ok(scanBundle(topLevel).some((p) => /bare Buffer outside/.test(p)));
  assert.ok(scanBrowserModule("const b = Buffer.from('x');").includes('bare Buffer'));
  assert.ok(scanBrowserModule("import fs from 'node:fs';").includes('import of a Node module'));
  assert.ok(scanBrowserModule("import { x } from 'crypto';").includes('import of a Node module'));
  assert.ok(scanBrowserModule('const d = __dirname;').includes('__dirname/__filename'));
  assert.ok(scanBrowserModule('const x = process.env.X;').includes('process.'));
  assert.ok(scanBrowserModule("const r = require('fs');").includes('require('));
  assert.deepEqual(scanBrowserModule("// Buffer in a comment\nimport { a } from './a.mjs';\nconst s = 'ok';"), []);
});
test('web/public/**/*.mjs and app.js carry no Node-only references', () => {
  const files = walk(PUB).filter((f) => /\.m?js$/.test(f) && !f.includes(join('public', 'vendor')));
  assert.ok(files.length >= 20);
  for (const f of files) assert.deepEqual(scanBrowserModule(readFileSync(f, 'utf8')), [], relative(ROOT, f));
});
test('browser bundles under web/public/vendor/*.mjs pass the bundle scan', () => {
  const files = walk(join(PUB, 'vendor')).filter((f) => f.endsWith('.mjs'));
  assert.ok(files.length >= 1);
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    assert.deepEqual(scanBundle(src), [], relative(ROOT, f));
    assert.equal(src.includes('JDFCENC1'), false, 'store-io marker in bundle');
    assert.equal(/createCipheriv|createDecipheriv/.test(src), false, 'encryption code in bundle');
  }
});
// Evaluate the bundle (ESM `export const` rewritten to assignments) in a fresh context that has no Buffer, process or require.
function evalInCleanContext(path) {
  const code = readFileSync(path, 'utf8').replace(/^export const (\w+) =/gm, 'exports.$1 =');
  assert.equal(/^\s*(?:export|import)\s/m.test(code), false, 'unconverted export/import left');
  const noop = () => {};
  const fakeEl = () => ({ addEventListener: noop, style: {}, appendChild: noop });
  const sandbox = { exports: {}, TextDecoder, window: {}, document: { getElementById: () => null, createElement: fakeEl, querySelector: () => null } };
  sandbox.window.document = sandbox.document;
  const ctx = vm.createContext(sandbox);
  assert.equal(vm.runInContext('typeof Buffer + typeof process + typeof require + typeof module + typeof __dirname', ctx), 'undefinedundefinedundefinedundefinedundefined');
  vm.runInContext(code, ctx, { filename: relative(ROOT, path) });
  return { ctx, lib: sandbox.exports };
}
test('the browser bundle evaluates without Node globals and runs the pure fit functions on the samples', () => {
  const bundlePath = join(PUB, 'vendor', 'fitchecker.bundle.mjs');
  const { ctx, lib } = evalInCleanContext(bundlePath);
  for (const k of Object.keys(nodeBundle)) assert.ok(k in lib, `export ${k} present`);
  assert.deepEqual(Object.keys(lib).sort(), Object.keys(nodeBundle).sort(), 'export list matches the Node bundle');
  const p = samplePostings[0];
  const lv = classifyLevel(p.text, p.title, DEFAULT_CRITERIA);
  const level = { class: lv.class, minYears: lv.minYears, phrases: [], titleSeniorWord: null, why: lv.why };
  const profile = { totalYears: 3, hasPmTitle: false, education: [], certifications: [], tools: {}, domains: {}, evidence: [], forbiddenClaims: [], location: '', locationAliases: [], languages: [] };
  Object.assign(ctx, { INPUT: JSON.stringify({ posting: { text: p.text, company: p.company, title: p.title }, resume: resumeText, profile, level }), LIB: lib });
  const run = (L, input) => {
    const rules = JSON.parse(JSON.stringify(L.defaults.rules));
    const tax = JSON.parse(JSON.stringify(L.defaults.keywords)).keywords;
    L.compileTaxonomy(tax);
    const jd = L.parseJd(input.posting, rules);
    const recs = L.extractKeywords(jd, tax);
    const kws = recs.map((k) => ({ ...k, status: L.classifyKeyword(k, input.resume) }));
    const gates = L.evaluateGates(jd, input.profile, rules, input.level);
    const fit = L.computeFit({ gates, keywords: kws, direction: L.detectDirection(jd, rules), level: input.level, redFlags: L.detectRedFlags(jd, rules), profile: input.profile }, rules);
    return JSON.stringify({ keywordCount: recs.length, statuses: kws.map((k) => `${k.id}:${k.status}`), score: fit.score, breakdown: fit.breakdown });
  };
  const inVm = JSON.parse(vm.runInContext(`(${run.toString()})(LIB, JSON.parse(INPUT))`, ctx));
  assert.ok(inVm.keywordCount > 0 && Number.isFinite(inVm.score));
  assert.deepEqual(inVm, JSON.parse(run(nodeBundle, JSON.parse(ctx.INPUT))), 'same result as the Node-side bundle');
  assert.equal(vm.runInContext('typeof Buffer', ctx), 'undefined');
});
test('reintroducing a top-level Buffer use makes both guards fail', () => {
  const path = join(PUB, 'vendor', 'fitchecker.bundle.mjs');
  const real = readFileSync(path, 'utf8');
  const broken = real.replace('let __stubCalls = 0;', "let __stubCalls = 0;\nconst MAGIC = Buffer.from('JDFCENC1', 'utf8');");
  assert.notEqual(broken, real);
  assert.ok(scanBundle(broken).length > 0, 'static scan flags it');
  const code = broken.replace(/^export const (\w+) =/gm, 'exports.$1 =');
  assert.throws(() => vm.runInContext(code, vm.createContext({ exports: {}, TextDecoder })), /Buffer is not defined/);
});
