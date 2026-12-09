import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { sniffKind, fileKindAt } from '../scripts/dashboard/server/lib/file-sniff.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-sniff-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const put = (name, data) => { const p = path.join(dir, name); fs.writeFileSync(p, data); return p; };

test('sniffKind: plain UTF-8 (incl. multibyte) and empty are text', () => {
  assert.equal(sniffKind(put('a.weird', 'hello\nworld')), 'text');
  assert.equal(sniffKind(put('b.weird', 'caf\u00e9 \u4e2d\u6587')), 'text');
  assert.equal(sniffKind(put('empty.weird', '')), 'text');
});

test('sniffKind: a NUL byte or invalid UTF-8 is binary', () => {
  assert.equal(sniffKind(put('nul.weird', Buffer.from([0x41, 0x00, 0x42]))), 'binary');
  assert.equal(sniffKind(put('bad.weird', Buffer.from([0x41, 0xff, 0xfe, 0x42]))), 'binary');
});

test('sniffKind: a multibyte char split at the 8 KB boundary is still text', () => {
  const buf = Buffer.concat([Buffer.alloc(8191, 0x61), Buffer.from('\u00e9'), Buffer.from('tail')]);
  assert.equal(buf.length > 8192, true);
  assert.equal(sniffKind(put('split.weird', buf)), 'text');
});

test('sniffKind: only the first 8 KB is read', () => {
  const buf = Buffer.concat([Buffer.alloc(9000, 0x61), Buffer.from([0])]);
  assert.equal(sniffKind(put('late-nul.weird', buf)), 'text');
});

test('fileKindAt: declared non-text kinds are trusted, text/unknown are sniffed', () => {
  assert.equal(fileKindAt(put('x.jpg', 'not really a jpg')), 'image');
  assert.equal(fileKindAt(put('x.docx', 'PK')), 'binary');
  assert.equal(fileKindAt(put('x.ts', 'const a = 1;')), 'text');
  assert.equal(fileKindAt(put('x.md', '# hi')), 'markdown');
  assert.equal(fileKindAt(put('x.txt', Buffer.from([1, 0, 2]))), 'binary', 'a text extension that sniffs binary is binary');
  assert.equal(fileKindAt(put('x.md2', Buffer.from([0]))), 'binary');
  assert.equal(fileKindAt(put('Makefile', 'all:\n')), 'text');
});
