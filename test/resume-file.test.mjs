import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { deflateRawSync } from 'node:zlib';
import { LIMITS, MESSAGES, parseResumeBytes, parseResumeFile } from '../web/public/resume-file.js';
import { makeDocxBuffer } from './helpers/make-docx.mjs';
import { scanBrowserModule } from './browser-bundle.test.mjs';
import { ROOT } from './helpers/env.mjs';
const { docxParagraphsFromBuffer } = createRequire(import.meta.url)('../src/vendor/fitchecker/lib/docx.cjs');
const u8 = (x) => new Uint8Array(typeof x === 'string' ? Buffer.from(x, 'utf8') : x);
const parse = (name, x) => parseResumeBytes(name, u8(x));
const PDF_MSG = 'PDF files are not supported yet: export your resume as .docx or paste the text';
const paras = ['Sam Rivera', 'Product-minded analyst with 3 years of experience.', 'Built a workflow in Python and SQL.'];
const makeDocx = (opts) => Buffer.from(makeDocxBuffer(paras, opts));
// Locate a central-directory entry in a docx buffer so tests can patch its fields.
const centralOf = (buf, name) => {
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) !== 0x06054b50) continue;
    let off = buf.readUInt32LE(i + 16);
    for (let k = 0; k < buf.readUInt16LE(i + 10); k++) {
      const n = buf.readUInt16LE(off + 28);
      if (buf.toString('utf8', off + 46, off + 46 + n) === name) return off;
      off += 46 + n + buf.readUInt16LE(off + 30) + buf.readUInt16LE(off + 32);
    }
  }
  throw new Error('entry not found');
};
const eocdOf = (buf) => { for (let i = buf.length - 22; i >= 0; i--) if (buf.readUInt32LE(i) === 0x06054b50) return i; throw new Error('no eocd'); };

test('constants and the exact PDF message', () => {
  assert.deepEqual(LIMITS, { maxFileBytes: 2 * 1024 * 1024, maxXmlBytes: 5 * 1024 * 1024, maxEntries: 1000, maxChars: 20000 });
  assert.equal(MESSAGES.PDF, PDF_MSG);
});
test('txt and md decode as UTF-8, BOM stripped', async () => {
  const a = await parse('resume.txt', 'Sam Rivera\nAnalyst');
  assert.deepEqual([a.ok, a.text, a.kind, a.truncated], [true, 'Sam Rivera\nAnalyst', 'text', false]);
  const b = await parse('RESUME.MD', '\uFEFF# Sam\n- item caf\u00e9');
  assert.equal(b.text, '# Sam\n- item caf\u00e9');
  const c = await parse('r.txt', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('Hi there')]));
  assert.equal(c.text, 'Hi there');
});
test('UTF-16 LE and BE with BOM are decoded', async () => {
  const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Sam Rivera\nAnalyst', 'utf16le')]);
  assert.equal((await parse('r.txt', le)).text, 'Sam Rivera\nAnalyst');
  const be = Buffer.from(le.subarray(2)); be.swap16();
  assert.equal((await parse('r.txt', Buffer.concat([Buffer.from([0xfe, 0xff]), be]))).text, 'Sam Rivera\nAnalyst');
});
test('line endings, control and bidi characters, tabs and spacing are cleaned', async () => {
  const r = await parse('r.txt', 'a\r\nb\rc\u0007\u200B\u202E\u2066\uFEFFd\ne\u00A0f   \ng\th\n\n\n\n\nz\u0085');
  assert.equal(r.ok, true);
  assert.equal(r.text, 'a\nb\ncd\ne f\ng\th\n\nz');
});
test('NUL in the first 8 KB without a BOM is rejected as not text; a NUL later is stripped', async () => {
  assert.equal((await parse('r.txt', Buffer.from([0x61, 0, 0x62]))).message, MESSAGES.NOT_TEXT);
  const late = Buffer.concat([Buffer.alloc(8192, 0x61), Buffer.from([0]), Buffer.from('tail')]);
  const r = await parse('r.txt', late);
  assert.equal(r.ok, true);
  assert.ok(r.text.endsWith('tail'));
});
test('over 20,000 characters is cut and flagged; exactly 20,000 is not', async () => {
  const over = await parse('r.txt', 'x'.repeat(20001));
  assert.deepEqual([over.ok, over.text.length, over.truncated], [true, 20000, true]);
  const exact = await parse('r.txt', 'x'.repeat(20000));
  assert.deepEqual([exact.text.length, exact.truncated], [20000, false]);
});
test('empty and whitespace-only files return the no-text message', async () => {
  for (const body of ['', '   \n\t \n', '\u200B\uFEFF']) assert.equal((await parse('r.txt', body)).message, MESSAGES.EMPTY);
  assert.equal((await parse('r.docx', makeDocx({ bodyXml: '<w:p><w:r><w:t> </w:t></w:r></w:p>' }))).message, MESSAGES.EMPTY);
});
test('stored and deflated docx round trip', async () => {
  for (const deflate of [false, true]) {
    const r = await parse('resume.docx', makeDocx({ deflate }));
    assert.deepEqual([r.ok, r.kind, r.text, r.truncated], [true, 'docx', paras.join('\n'), false]);
  }
});
test('parity with the vendored docxParagraphs on samples/resume.docx', async () => {
  const buf = readFileSync(join(ROOT, 'samples', 'resume.docx'));
  const r = await parse('resume.docx', buf);
  assert.equal(r.ok, true);
  assert.equal(r.text, docxParagraphsFromBuffer(buf).join('\n'));
});
test('parity on a deflated fixture with table, bullets, tab, line break and entities', async () => {
  const w = (t) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
  const bodyXml = [
    `<w:p>${w('Skills &amp; tools')}</w:p>`,
    `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>${w('Wrote PRDs')}</w:p>`,
    `<w:p>${w('Python')}<w:r><w:tab/></w:r>${w('SQL')}</w:p>`,
    `<w:p>${w('Line one')}<w:r><w:br/></w:r>${w('line two')}</w:p>`,
    `<w:p>${w('a &lt; b caf&#233; &#x2014; dash')}</w:p>`,
    '<w:tbl><w:tr><w:tc><w:p>' + w('Cell A') + '</w:p></w:tc><w:tc><w:p>' + w('Cell B') + '</w:p></w:tc></w:tr></w:tbl>',
    '<w:p><w:r><w:t> </w:t></w:r></w:p>',
  ].join('');
  const buf = makeDocx({ deflate: true, bodyXml });
  const r = await parse('r.docx', buf);
  assert.equal(r.ok, true);
  const expected = docxParagraphsFromBuffer(buf);
  assert.equal(r.text, expected.join('\n'));
  assert.ok(r.text.includes('Skills & tools') && r.text.includes('a < b caf\u00e9 \u2014 dash') && r.text.includes('Python\tSQL') && r.text.includes('Line one\nline two') && r.text.includes('Cell A\nCell B'));
});
test('w:br and w:cr with attributes are newlines; invalid numeric references stay as-is', async () => {
  const bodyXml = '<w:p><w:r><w:t>a</w:t><w:br w:type="page"/><w:t>b</w:t><w:cr/><w:t>c &#1114112; &#0;x</w:t></w:r></w:p>';
  const r = await parse('r.docx', makeDocx({ bodyXml }));
  assert.equal(r.text, 'a\nb\nc &#1114112; x');
});
test('files over 2 MB are refused before arrayBuffer() is read; exactly 2 MB passes the gate', async () => {
  const throwing = { name: 'big.txt', size: LIMITS.maxFileBytes + 1, arrayBuffer() { throw new Error('must not be called'); } };
  assert.equal((await parseResumeFile(throwing)).message, MESSAGES.TOO_LARGE);
  let called = 0;
  const exact = { name: 'ok.txt', size: LIMITS.maxFileBytes, arrayBuffer: async () => { called++; return new Uint8Array(LIMITS.maxFileBytes).fill(0x61).buffer; } };
  const r = await parseResumeFile(exact);
  assert.equal(called, 1);
  assert.deepEqual([r.ok, r.truncated, r.text.length], [true, true, 20000]);
  assert.equal((await parseResumeBytes('x.txt', new Uint8Array(LIMITS.maxFileBytes + 1))).message, MESSAGES.TOO_LARGE);
  assert.equal((await parseResumeFile({ name: 'a.txt', size: 3, arrayBuffer: async () => { throw new Error('boom'); } })).ok, false);
  assert.equal((await parseResumeFile(null)).ok, false);
});
test('type routing by extension and magic bytes', async () => {
  assert.equal((await parse('r.docx', 'not a zip at all')).message, MESSAGES.NOT_DOCX);
  assert.equal((await parse('r.txt', Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.from('data')]))).message, MESSAGES.UNSUPPORTED);
  assert.equal((await parse('r.pdf', 'hello')).message, PDF_MSG);
  assert.equal((await parse('r.pdf', '%PDF-1.4 x')).message, PDF_MSG);
  assert.equal((await parse('r.txt', '%PDF-1.7\n1 0 obj')).message, PDF_MSG, 'PDF renamed .txt');
  assert.equal((await parse('r.docx', '%PDF-1.7\n1 0 obj')).message, PDF_MSG, 'PDF renamed .docx');
  assert.equal((await parse('r.rtf', '{\\rtf1 hi}')).message, MESSAGES.RTF);
  assert.equal((await parse('r.txt', '{\\rtf1 hi}')).message, MESSAGES.RTF);
  assert.equal((await parse('r.doc', 'x')).message, MESSAGES.DOC);
  assert.equal((await parse('r.docx', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 1, 2]))).message, MESSAGES.DOC, 'OLE container renamed .docx');
  assert.equal((await parse('r.odt', 'x')).message, MESSAGES.UNSUPPORTED);
  assert.equal((await parse('noextension', 'x')).message, MESSAGES.UNSUPPORTED);
});
test('encrypted flag, ZIP64, too many entries, missing document.xml and unsupported method are refused', async () => {
  const enc = makeDocx();
  enc.writeUInt16LE(enc.readUInt16LE(centralOf(enc, 'word/document.xml') + 8) | 1, centralOf(enc, 'word/document.xml') + 8);
  assert.equal((await parse('r.docx', enc)).message, MESSAGES.ENCRYPTED);
  const z64 = makeDocx();
  z64.writeUInt16LE(0xffff, eocdOf(z64) + 10);
  assert.equal((await parse('r.docx', z64)).message, MESSAGES.ZIP64);
  const z64b = makeDocx();
  z64b.writeUInt32LE(0xffffffff, eocdOf(z64b) + 16);
  assert.equal((await parse('r.docx', z64b)).message, MESSAGES.ZIP64);
  const loc = makeDocx();
  const e = eocdOf(loc);
  const withLocator = Buffer.concat([loc.subarray(0, e), Buffer.alloc(20), loc.subarray(e)]);
  withLocator.writeUInt32LE(0x07064b50, e);
  assert.equal((await parse('r.docx', withLocator)).message, MESSAGES.ZIP64);
  const many = makeDocx();
  many.writeUInt16LE(LIMITS.maxEntries + 1, eocdOf(many) + 10);
  assert.equal((await parse('r.docx', many)).message, MESSAGES.DAMAGED);
  const missing = makeDocx();
  missing.write('word/documenx.xml', centralOf(missing, 'word/document.xml') + 46);
  assert.equal((await parse('r.docx', missing)).message, MESSAGES.NOT_DOCX);
  const m9 = makeDocx();
  m9.writeUInt16LE(9, centralOf(m9, 'word/document.xml') + 10);
  assert.equal((await parse('r.docx', m9)).message, MESSAGES.UNREADABLE);
});
test('duplicate word/document.xml entry message', async () => {
  const dup = makeDocx();
  const cd = centralOf(dup, 'word/document.xml');
  const eocd = eocdOf(dup);
  const entry = dup.subarray(cd, eocd);
  const doubled = Buffer.concat([dup.subarray(0, eocd), entry, dup.subarray(eocd)]);
  const ne = eocdOf(doubled);
  doubled.writeUInt16LE(3, ne + 8); doubled.writeUInt16LE(3, ne + 10);
  doubled.writeUInt32LE(doubled.readUInt32LE(ne + 12) + entry.length, ne + 12);
  assert.equal((await parse('r.docx', doubled)).message, MESSAGES.DAMAGED);
});
test('truncated, declared 6 MB, and compSize beyond the buffer are refused', async () => {
  const good = makeDocx({ deflate: true });
  assert.equal((await parse('r.docx', good.subarray(0, good.length - 30))).ok, false);
  assert.equal((await parse('r.docx', good.subarray(0, 40))).ok, false);
  assert.equal((await parse('r.docx', Buffer.from([0x50, 0x4b, 0x03, 0x04]))).ok, false);
  const big = makeDocx();
  big.writeUInt32LE(6 * 1024 * 1024, centralOf(big, 'word/document.xml') + 24);
  assert.equal((await parse('r.docx', big)).message, MESSAGES.XML_TOO_LARGE);
  const beyond = makeDocx();
  beyond.writeUInt32LE(beyond.length + 1000, centralOf(beyond, 'word/document.xml') + 20);
  assert.equal((await parse('r.docx', beyond)).message, MESSAGES.DAMAGED);
  const mismatch = makeDocx();
  mismatch.writeUInt32LE(5, centralOf(mismatch, 'word/document.xml') + 24);
  assert.equal((await parse('r.docx', mismatch)).message, MESSAGES.DAMAGED, 'stored size mismatch');
});
test('zip bomb: 6 MB of spaces with a lying small declared size aborts fast', async () => {
  const xmlHead = '<w:document><w:body><w:p><w:r><w:t>';
  const bomb = Buffer.concat([Buffer.from(xmlHead), Buffer.alloc(6 * 1024 * 1024, 0x20), Buffer.from('</w:t></w:r></w:p></w:body></w:document>')]);
  const comp = deflateRawSync(bomb);
  assert.ok(comp.length < LIMITS.maxFileBytes);
  const base = makeDocx({ deflate: true });
  const cd = centralOf(base, 'word/document.xml');
  const lo = base.readUInt32LE(cd + 42);
  const nameLen = base.readUInt16LE(lo + 26);
  const dataStart = lo + 30 + nameLen;
  const oldComp = base.readUInt32LE(cd + 20);
  const cdStart = base.readUInt32LE(eocdOf(base) + 16);
  const rebuilt = Buffer.concat([base.subarray(0, dataStart), comp, base.subarray(dataStart + oldComp)]);
  rebuilt.writeUInt32LE(cdStart + comp.length - oldComp, eocdOf(rebuilt) + 16);
  const ncd = centralOf(rebuilt, 'word/document.xml');
  rebuilt.writeUInt32LE(comp.length, ncd + 20);
  rebuilt.writeUInt32LE(100, ncd + 24); // lie: declare 100 bytes
  rebuilt.writeUInt32LE(comp.length, lo + 18);
  const t0 = Date.now();
  const r = await parse('r.docx', rebuilt);
  assert.equal(r.ok, false);
  assert.ok(Date.now() - t0 < 2000, 'aborted quickly');
  // Declared honestly at 6 MB is refused before inflating.
  rebuilt.writeUInt32LE(6 * 1024 * 1024, ncd + 24);
  assert.equal((await parse('r.docx', rebuilt)).message, MESSAGES.XML_TOO_LARGE);
  // Declared at the cap but really larger: the streaming guard stops it.
  rebuilt.writeUInt32LE(LIMITS.maxXmlBytes, ncd + 24);
  const r3 = await parse('r.docx', rebuilt);
  assert.equal(r3.ok, false);
});
test('without DecompressionStream a docx gets the browser message and txt still works', async () => {
  const saved = globalThis.DecompressionStream;
  try {
    delete globalThis.DecompressionStream;
    assert.equal((await parse('r.docx', makeDocx({ deflate: true }))).message, MESSAGES.NO_STREAMS);
    assert.equal((await parse('r.txt', 'plain text')).ok, true);
  } finally {
    globalThis.DecompressionStream = saved;
  }
});
test('no exception escapes for random bytes with any extension', async () => {
  let seed = 12345;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed; };
  for (const ext of ['docx', 'txt', 'md', 'pdf', 'rtf', 'doc', 'bin']) {
    for (let i = 0; i < 200; i++) {
      const bytes = new Uint8Array(rnd() % 300);
      for (let k = 0; k < bytes.length; k++) bytes[k] = rnd() & 0xff;
      if (i % 3 === 0 && bytes.length > 4) bytes.set([0x50, 0x4b, 0x03, 0x04]);
      const r = await parseResumeBytes(`r.${ext}`, bytes);
      assert.equal(typeof r.ok, 'boolean');
      assert.equal(r.ok ? typeof r.text : typeof r.message, 'string');
    }
  }
  // Mutated real docx: every single-byte corruption yields a result, never a throw.
  const good = makeDocx({ deflate: true });
  for (let i = 0; i < good.length; i += 7) {
    const b = new Uint8Array(good); b[i] ^= 0xff;
    assert.equal(typeof (await parseResumeBytes('r.docx', b)).ok, 'boolean');
  }
});
test('Uint8Array views (non-zero byteOffset) work', async () => {
  const good = makeDocx({ deflate: true });
  const padded = new Uint8Array(good.length + 10);
  padded.set(good, 10);
  assert.equal((await parseResumeBytes('r.docx', padded.subarray(10))).text, paras.join('\n'));
});
test('resume-file.js source: no network, storage, DOM or Node API, and passes the browser-module scan', () => {
  const src = readFileSync(join(ROOT, 'web', 'public', 'resume-file.js'), 'utf8');
  assert.deepEqual(scanBrowserModule(src), []);
  assert.equal(/\bdocument\.(get|query|create|write|body|cookie|location)/.test(src), false, 'document.');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
  for (const bad of ['fetch(', 'XMLHttpRequest', 'sendBeacon', 'WebSocket', 'Worker', 'import(', 'localStorage', 'sessionStorage', 'innerHTML', 'eval(', 'new Function', 'cookie']) {
    assert.equal(code.includes(bad), false, bad);
  }
});
