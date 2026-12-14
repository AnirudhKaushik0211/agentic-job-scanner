// Seen-before logs, opened read-only. Each non-empty line becomes {file, n, text}.
import { readFileSync, existsSync } from 'node:fs';
import { basename } from 'node:path';

export function readSeenLines(paths) {
  const lines = [];
  const warnings = [];
  for (const p of paths || []) {
    if (!existsSync(p)) {
      warnings.push(`log file missing: ${basename(p)}`);
      continue;
    }
    const name = basename(p);
    readFileSync(p, 'utf8').split(/\r?\n/).forEach((text, i) => {
      if (text.trim()) lines.push({ file: name, n: i + 1, text });
    });
  }
  return { lines, warnings };
}
