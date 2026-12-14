// jd.md writer. Never writes for a Skip, never outside the root, never overwrites (invariant I5).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve, relative, isAbsolute, sep } from 'node:path';
import { slugify } from '../core/text.mjs';

export const FOLDER_PREFIX = 'agent-'; // keeps agent folders apart from the scan script's scan-* folders

// root: absolute directory that receives one folder per posting.
export function createJdWriter({ root }) {
  const base = resolve(root);
  return async function writeJdFile({ posting, verdict, md }) {
    if (verdict !== 'Apply' && verdict !== 'Stretch') return { written: false, reason: 'error' };
    const dir = resolve(base, `${FOLDER_PREFIX}${slugify(posting.company)}-${slugify(posting.title)}`);
    const rel = relative(base, dir);
    if (!rel || rel.startsWith('..') || isAbsolute(rel) || rel.split(sep).includes('..')) return { written: false, reason: 'outside_root' };
    const file = join(dir, 'jd.md');
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, md, { encoding: 'utf8', flag: 'wx' });
      return { written: true, reason: 'ok', path: file };
    } catch (e) {
      if (e && e.code === 'EEXIST') return { written: false, reason: 'exists', path: file };
      return { written: false, reason: 'error' };
    }
  };
}
