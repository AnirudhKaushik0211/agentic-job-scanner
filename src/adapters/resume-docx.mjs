// Reads the base resume (.docx, read-only) with the vendored docx reader, which needs zlib and fs.
import { createRequire } from 'node:module';
import { statSync } from 'node:fs';
import { extname } from 'node:path';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);

export class InputError extends Error {}

export const MAX_BYTES = 5 * 1024 * 1024;

export function loadResumeText(file) {
  let st;
  try {
    st = statSync(file);
  } catch {
    throw new InputError('resume file not found (check resume.path in config/config.json)');
  }
  if (st.size > MAX_BYTES) throw new InputError('resume file is larger than 5 MB');
  let text;
  if (extname(file).toLowerCase() === '.docx') {
    const { docxParagraphs } = require('../vendor/fitchecker/lib/docx.cjs');
    try {
      text = docxParagraphs(file).join('\n');
    } catch {
      throw new InputError('resume .docx could not be read');
    }
  } else {
    text = readFileSync(file, 'utf8');
  }
  if (text.length < 200 || text.length > 20000) throw new InputError('resume text must be 200 to 20,000 characters');
  return text;
}
