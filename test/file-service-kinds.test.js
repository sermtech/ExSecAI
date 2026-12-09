// FileService.readFile / writeFile against the one-file-system contract
// (docs/plans/2026-10-01-one-file-system.md): never decode a binary as text,
// never write text over a non-text file.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { FileService, FileError } from '../scripts/dashboard/server/lib/file-service.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-kinds-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const svc = new FileService(root);
const put = (name, data) => fs.writeFileSync(path.join(root, name), data);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
const DOCX = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00, 0x08, 0x00, 0x00, 0x00, 0xff]);

test('text and markdown come back as JSON with content and mime', () => {
  put('a.ts', 'const a = 1;');
  put('n.md', '# hi');
  const t = svc.readFile('a.ts');
  assert.equal(t.fileType, 'text');
  assert.equal(t.content, 'const a = 1;');
  assert.equal(t.path, 'a.ts');
  assert.equal(typeof t.modified, 'string');
  assert.equal(t.binary, undefined);
  const m = svc.readFile('n.md');
  assert.equal(m.fileType, 'markdown');
  assert.equal(m.mime, 'text/markdown');
});

test('every non-text kind is metadata only: binary:true, no content, no absolute path', () => {
  put('p.jpg', JPG);
  put('d.docx', DOCX);
  put('v.mp4', Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]));
  for (const [name, kind, mime] of [
    ['p.jpg', 'image', 'image/jpeg'],
    ['d.docx', 'binary', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['v.mp4', 'video', 'video/mp4'],
  ]) {
    const r = svc.readFile(name);
    assert.deepEqual(Object.keys(r).sort(), ['binary', 'fileType', 'mime', 'modified', 'path', 'size'], name);
    assert.equal(r.fileType, kind, name);
    assert.equal(r.binary, true, name);
    assert.equal(r.mime, mime, name);
  }
});

test('an unknown extension is sniffed: text reads as text, binary is metadata', () => {
  put('notes.weird', 'plain words');
  put('blob.weird', Buffer.from([1, 2, 0, 3]));
  assert.equal(svc.readFile('notes.weird').content, 'plain words');
  const b = svc.readFile('blob.weird');
  assert.equal(b.fileType, 'binary');
  assert.equal(b.content, undefined);
});

test('a text extension whose bytes are binary is binary, never decoded', () => {
  put('fake.txt', Buffer.from([0x41, 0x00, 0xff]));
  const r = svc.readFile('fake.txt');
  assert.equal(r.fileType, 'binary');
  assert.equal(r.content, undefined);
});

test('text over 5 MB is 413', () => {
  put('big.txt', Buffer.alloc(5 * 1024 * 1024 + 1, 0x61));
  assert.throws(() => svc.readFile('big.txt'), (e) => e instanceof FileError && e.status === 413);
});

test('?lines partial read returns the first N lines without the 5 MB cap', () => {
  put('big.log', Buffer.concat([Buffer.from('one\ntwo\nthree\n'), Buffer.alloc(5 * 1024 * 1024, 0x61)]));
  const r = svc.readFile('big.log', { lines: 2 });
  assert.equal(r.content, 'one\ntwo');
  assert.equal(r.truncated, true);
  assert.equal(r.linesReturned, 2);
});

test('writeFile refuses 415 over an existing non-text file and leaves its bytes alone', () => {
  put('keep.docx', DOCX);
  put('keep.jpg', JPG);
  put('keep.txt', Buffer.from([0x41, 0x00]));
  for (const name of ['keep.docx', 'keep.jpg', 'keep.txt']) {
    const before = fs.readFileSync(path.join(root, name));
    assert.throws(() => svc.writeFile(name, 'garbage'), (e) => e instanceof FileError && e.status === 415, name);
    assert.deepEqual(fs.readFileSync(path.join(root, name)), before, name);
  }
});

test('writeFile still writes text, markdown, unknown-text and new files', () => {
  put('w.md', '# a');
  put('w.weird', 'abc');
  assert.equal(svc.writeFile('w.md', '# b').ok, true);
  assert.equal(svc.writeFile('w.weird', 'xyz').ok, true);
  assert.equal(svc.writeFile('sub/new.txt', 'fresh').ok, true);
  assert.equal(fs.readFileSync(path.join(root, 'w.weird'), 'utf8'), 'xyz');
});
