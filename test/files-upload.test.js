import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FileService, FileError } from '../scripts/dashboard/server/lib/file-service.js';

let root;
let svc;

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-upload-'));
  fs.mkdirSync(path.join(root, 'CONFIG'));
  svc = new FileService(root);
});

after(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

test('writeUpload writes a binary-safe file into a target dir', () => {
  const buf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x10]); // PNG-ish bytes incl. NUL
  const res = svc.writeUpload('CONFIG', 'logo.png', buf);
  assert.equal(res.ok, true);
  assert.equal(res.path, 'CONFIG/logo.png');
  assert.equal(res.name, 'logo.png');
  const onDisk = fs.readFileSync(path.join(root, 'CONFIG', 'logo.png'));
  assert.deepEqual([...onDisk], [...buf]); // exact bytes, no utf8 corruption
});

test('writeUpload auto-dedupes a colliding name', () => {
  svc.writeUpload('CONFIG', 'dup.txt', Buffer.from('a'));
  const second = svc.writeUpload('CONFIG', 'dup.txt', Buffer.from('b'));
  assert.equal(second.name, 'dup (1).txt');
  assert.equal(second.path, 'CONFIG/dup (1).txt');
  const third = svc.writeUpload('CONFIG', 'dup.txt', Buffer.from('c'));
  assert.equal(third.name, 'dup (2).txt');
});

test('writeUpload sanitizes reserved/separator characters in the name', () => {
  const res = svc.writeUpload('', 'we:ird/na*me?.txt', Buffer.from('x'));
  // path separators reduce to a basename; reserved chars become underscores
  assert.equal(res.name, 'na_me_.txt');
  assert.equal(res.path, 'na_me_.txt');
});

test('writeUpload writes to the project root when dir is empty', () => {
  const res = svc.writeUpload('', 'root-file.txt', Buffer.from('hi'));
  assert.equal(res.path, 'root-file.txt');
  assert.ok(fs.existsSync(path.join(root, 'root-file.txt')));
});

test('writeUpload rejects a traversal target directory', () => {
  assert.throws(() => svc.writeUpload('../escape', 'x.txt', Buffer.from('x')), FileError);
});

test('writeUpload rejects a missing target directory', () => {
  assert.throws(() => svc.writeUpload('does-not-exist', 'x.txt', Buffer.from('x')), FileError);
});

test('writeUpload rejects non-buffer data', () => {
  assert.throws(() => svc.writeUpload('CONFIG', 'x.txt', 'not-a-buffer'), FileError);
});

test('writeUpload rejects a name that sanitizes to nothing', () => {
  assert.throws(() => svc.writeUpload('CONFIG', '..', Buffer.from('x')), FileError);
});
