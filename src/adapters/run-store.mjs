// Writes runs/<date>/<slug>.trail.json and REPORT.md. Trail files hold whitelisted data only (see core/trail.mjs).
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { slugify } from '../core/text.mjs';

export function createRunStore({ runsDir, date }) {
  const dir = join(runsDir, date);
  mkdirSync(dir, { recursive: true });
  const used = new Set();
  return {
    dir,
    writeTrail(posting, trail) {
      const base = `${slugify(posting.company)}-${slugify(posting.title)}` || 'posting';
      let name = `${base}.trail.json`;
      for (let i = 2; used.has(name) || existsSync(join(dir, name)); i++) name = `${base}-${i}.trail.json`;
      used.add(name);
      writeFileSync(join(dir, name), JSON.stringify(trail, null, 2) + '\n');
      return name;
    },
    writeReport(md) {
      writeFileSync(join(dir, 'REPORT.md'), md);
      return join(dir, 'REPORT.md');
    },
  };
}
