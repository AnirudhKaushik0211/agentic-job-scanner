// Client-side resume file reader: .docx, .txt and .md are parsed in this page. Nothing is uploaded, stored or sent.
// Pure module: no DOM, no network, no storage. Works on a File-like {name, size, arrayBuffer()} or on raw bytes.
// The .docx reader is our own small ZIP reader (the vendored Node one needs fs and zlib). It inflates with the
// platform DecompressionStream and stops reading as soon as the output passes the size cap (ZIP-bomb guard).
export const LIMITS = { maxFileBytes: 2 * 1024 * 1024, maxXmlBytes: 5 * 1024 * 1024, maxEntries: 1000, maxChars: 20000 };
export const MESSAGES = {
  TOO_LARGE: 'This file is larger than 2 MB. Use a smaller file or paste the text.',
  PDF: 'PDF files are not supported yet: export your resume as .docx or paste the text',
  RTF: 'RTF files are not supported yet: save as .docx or paste the text.',
  DOC: '.doc files are not supported yet: save as .docx',
  UNSUPPORTED: 'This file type is not supported. Use .docx, .txt or .md, or paste the text.',
  NOT_DOCX: 'This file is not a valid .docx Word document.',
  NOT_TEXT: 'This file does not look like plain text. Use .docx, .txt or .md, or paste the text.',
  ZIP64: 'ZIP64 Word files are not supported.',
  DAMAGED: 'This .docx file is damaged or too complex.',
  ENCRYPTED: 'Password-protected files are not supported. Remove the password or paste the text.',
  XML_TOO_LARGE: 'The text inside this .docx file is too large to read.',
  NO_STREAMS: 'This browser cannot read .docx files. Paste the text or use a .txt file.',
  UNREADABLE: 'This .docx file could not be read. Paste the text instead.',
  READ_FAILED: 'This file could not be read. Paste the text instead.',
  EMPTY: 'No readable text was found in this file. If it is a scan or an image, paste the text instead.',
};
const fail = (message) => ({ ok: false, message });
class Reject extends Error {
  constructor(message) { super(message); this.userMessage = message; }
}
const startsWith = (b, sig) => b.length >= sig.length && sig.every((v, i) => b[i] === v);
const SIG_PK = [0x50, 0x4b, 0x03, 0x04];
const SIG_OLE = [0xd0, 0xcf, 0x11, 0xe0];
const SIG_PDF = [0x25, 0x50, 0x44, 0x46, 0x2d];
const SIG_RTF = [0x7b, 0x5c, 0x72, 0x74, 0x66];
function hasPdfMagic(b) {
  const n = Math.min(b.length - SIG_PDF.length, 1024);
  for (let i = 0; i <= n; i++) if (SIG_PDF.every((v, k) => b[i + k] === v)) return true;
  return false;
}
// ---- text decoding and cleaning ----
const STRIP = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;
function clean(raw) {
  let t = String(raw).replace(/\r\n?/g, '\n').replace(/\u00A0/g, ' ').replace(STRIP, '');
  t = t.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  return t;
}
function finish(raw, kind) {
  let text = clean(raw);
  if (!text) return fail(MESSAGES.EMPTY);
  let truncated = false;
  if (text.length > LIMITS.maxChars) {
    text = text.slice(0, LIMITS.maxChars);
    const last = text.charCodeAt(text.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) text = text.slice(0, -1);
    text = text.replace(/[ \t]+$/gm, '').trimEnd();
    truncated = true;
  }
  return { ok: true, text, truncated, kind };
}
function decodePlain(bytes) {
  let start = 0;
  let enc = 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) { enc = 'utf-16le'; start = 2; }
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) { enc = 'utf-16be'; start = 2; }
  else if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
  return { enc, text: new TextDecoder(enc, { fatal: false }).decode(bytes.subarray(start)) };
}
function parsePlain(bytes) {
  const bom = (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff);
  if (!bom) {
    const n = Math.min(bytes.length, 8192);
    for (let i = 0; i < n; i++) if (bytes[i] === 0) return fail(MESSAGES.NOT_TEXT);
  }
  return finish(decodePlain(bytes).text, 'text');
}
// ---- .docx ----
function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-fA-F]{1,8}|#[0-9]{1,8}|amp|lt|gt|quot|apos);/g, (m, e) => {
    if (e === 'amp') return '&';
    if (e === 'lt') return '<';
    if (e === 'gt') return '>';
    if (e === 'quot') return '"';
    if (e === 'apos') return "'";
    const cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
  });
}
function xmlToLines(xml) {
  const re = /<w:t(?:\s[^>]*)?(?<!\/)>([^<]*)<\/w:t>|<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>|<w:cr\b[^>]*\/>/g;
  const lines = [];
  for (const chunk of xml.split('</w:p>')) {
    let out = '';
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(chunk))) {
      if (m[1] !== undefined) out += m[1];
      else if (m[0].startsWith('<w:tab')) out += '\t';
      else out += '\n';
    }
    out = decodeEntities(out);
    if (out.trim().length > 0) lines.push(out);
  }
  return lines.join('\n');
}
function findDocumentEntry(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const len = bytes.length;
  if (len < 22) throw new Reject(MESSAGES.DAMAGED);
  let eocd = -1;
  for (let i = len - 22; i >= Math.max(0, len - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Reject(MESSAGES.DAMAGED);
  if (eocd >= 20 && dv.getUint32(eocd - 20, true) === 0x07064b50) throw new Reject(MESSAGES.ZIP64);
  const count = dv.getUint16(eocd + 10, true);
  const cdSize = dv.getUint32(eocd + 12, true);
  const cdOffset = dv.getUint32(eocd + 16, true);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new Reject(MESSAGES.ZIP64);
  if (count > LIMITS.maxEntries) throw new Reject(MESSAGES.DAMAGED);
  if (cdOffset + cdSize > len) throw new Reject(MESSAGES.DAMAGED);
  const dec = new TextDecoder('utf-8');
  let off = cdOffset;
  let found = null;
  for (let i = 0; i < count; i++) {
    if (off + 46 > len || dv.getUint32(off, true) !== 0x02014b50) throw new Reject(MESSAGES.DAMAGED);
    const nameLen = dv.getUint16(off + 28, true);
    const extraLen = dv.getUint16(off + 30, true);
    const commentLen = dv.getUint16(off + 32, true);
    if (off + 46 + nameLen > len) throw new Reject(MESSAGES.DAMAGED);
    const name = dec.decode(bytes.subarray(off + 46, off + 46 + nameLen));
    if (name === 'word/document.xml') {
      if (found) throw new Reject(MESSAGES.DAMAGED);
      found = { flags: dv.getUint16(off + 8, true), method: dv.getUint16(off + 10, true), compSize: dv.getUint32(off + 20, true), size: dv.getUint32(off + 24, true), localOffset: dv.getUint32(off + 42, true) };
    }
    off += 46 + nameLen + extraLen + commentLen;
  }
  if (!found) throw new Reject(MESSAGES.NOT_DOCX);
  return { entry: found, dv };
}
async function inflate(data, declared) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  const cap = Math.min(LIMITS.maxXmlBytes, declared);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > cap) {
      try { await reader.cancel(); } catch { /* already closed */ }
      throw new Reject(total > LIMITS.maxXmlBytes || declared > LIMITS.maxXmlBytes ? MESSAGES.XML_TOO_LARGE : MESSAGES.DAMAGED);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let p = 0;
  for (const c of chunks) { out.set(c, p); p += c.length; }
  return out;
}
async function docxText(bytes) {
  if (typeof DecompressionStream !== 'function') throw new Reject(MESSAGES.NO_STREAMS);
  const { entry, dv } = findDocumentEntry(bytes);
  if (entry.flags & 1) throw new Reject(MESSAGES.ENCRYPTED);
  if (entry.method !== 0 && entry.method !== 8) throw new Reject(MESSAGES.UNREADABLE);
  if (entry.size > LIMITS.maxXmlBytes) throw new Reject(MESSAGES.XML_TOO_LARGE);
  const lo = entry.localOffset;
  if (lo + 30 > bytes.length || dv.getUint32(lo, true) !== 0x04034b50) throw new Reject(MESSAGES.DAMAGED);
  const start = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true);
  if (start + entry.compSize > bytes.length) throw new Reject(MESSAGES.DAMAGED);
  const data = bytes.subarray(start, start + entry.compSize);
  let xmlBytes;
  if (entry.method === 0) {
    if (entry.compSize !== entry.size) throw new Reject(MESSAGES.DAMAGED);
    xmlBytes = data;
  } else {
    xmlBytes = await inflate(data, entry.size);
  }
  return xmlToLines(new TextDecoder('utf-8').decode(xmlBytes));
}
// ---- entry points ----
export async function parseResumeBytes(name, bytes) {
  try {
    if (!(bytes instanceof Uint8Array)) return fail(MESSAGES.READ_FAILED);
    if (bytes.length > LIMITS.maxFileBytes) return fail(MESSAGES.TOO_LARGE);
    const ext = (/\.([^.\\/]*)$/.exec(String(name || '').toLowerCase()) || [])[1] || '';
    if (ext === 'pdf' || hasPdfMagic(bytes)) return fail(MESSAGES.PDF);
    if (ext === 'rtf' || startsWith(bytes, SIG_RTF)) return fail(MESSAGES.RTF);
    if (ext === 'doc' || startsWith(bytes, SIG_OLE)) return fail(MESSAGES.DOC);
    if (ext === 'docx') {
      if (!startsWith(bytes, SIG_PK)) return fail(MESSAGES.NOT_DOCX);
      return finish(await docxText(bytes), 'docx');
    }
    if (ext === 'txt' || ext === 'md') {
      if (startsWith(bytes, SIG_PK)) return fail(MESSAGES.UNSUPPORTED);
      return parsePlain(bytes);
    }
    return fail(MESSAGES.UNSUPPORTED);
  } catch (e) {
    return fail(e instanceof Reject ? e.userMessage : MESSAGES.UNREADABLE);
  }
}
export async function parseResumeFile(file) {
  try {
    if (!file) return fail(MESSAGES.READ_FAILED);
    if (Number(file.size) > LIMITS.maxFileBytes) return fail(MESSAGES.TOO_LARGE);
    const bytes = new Uint8Array(await file.arrayBuffer());
    return await parseResumeBytes(file.name, bytes);
  } catch {
    return fail(MESSAGES.READ_FAILED);
  }
}
