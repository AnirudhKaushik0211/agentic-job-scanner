#!/usr/bin/env node
// init: copies config.example/* into config/ without overwriting anything that already exists.
import { existsSync, mkdirSync, copyFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FILES = [
  ['config.example.json', 'config.json'],
  ['criteria.example.json', 'criteria.json'],
  ['companies.example.json', 'companies.json'],
  ['seen.example.md', 'seen.md'],
];
// Returns {created[], skipped[]} (names relative to config/).
export function init({ cwd = process.cwd(), exampleDir = join(REPO, 'config.example') } = {}) {
  const dest = join(cwd, 'config');
  mkdirSync(dest, { recursive: true });
  const created = [];
  const skipped = [];
  for (const [from, to] of FILES) {
    const target = join(dest, to);
    if (existsSync(target)) {
      skipped.push(to);
      continue;
    }
    copyFileSync(join(exampleDir, from), target);
    created.push(to);
  }
  return { created, skipped };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = init();
  for (const f of r.created) process.stdout.write(`created config/${f}\n`);
  for (const f of r.skipped) process.stdout.write(`kept existing config/${f}\n`);
  process.stdout.write('Next: edit config/config.json (resume.path, scanner.dir) and config/criteria.json.\n');
}
