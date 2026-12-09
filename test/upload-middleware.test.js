import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import {
  makeUploadMiddleware,
  makeDiskUploadMiddleware,
  FILE_UPLOAD_LIMITS,
  LARGE_FILE_UPLOAD_LIMITS,
} from '../scripts/dashboard/server/lib/upload-middleware.js';

// Small limits so the over-limit branches are cheap to exercise.
const MAX_BYTES = 1024;
const MAX_FILES = 2;

const app = express();
app.post(
  '/upload',
  makeUploadMiddleware({ maxBytes: MAX_BYTES, maxFiles: MAX_FILES }),
  (req, res) => {
    const files = req.files || [];
    res.status(201).json({
      count: files.length,
      names: files.map((f) => f.originalname),
      sizes: files.map((f) => f.buffer.length),
      buffered: files.every((f) => Buffer.isBuffer(f.buffer)),
    });
  }
);

const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

function postFiles(entries) {
  const fd = new FormData();
  for (const [name, bytes] of entries) {
    fd.append('files', new Blob([bytes]), name);
  }
  return fetch(`${base()}/upload`, { method: 'POST', body: fd });
}

test('accepts a normal multipart upload and buffers it in memory', async () => {
  const res = await postFiles([
    ['a.txt', Buffer.from('hello')],
    ['b.bin', Buffer.from([0x00, 0xff, 0x10])],
  ]);
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.count, 2);
  assert.deepEqual(body.names, ['a.txt', 'b.bin']);
  assert.deepEqual(body.sizes, [5, 3]);
  assert.equal(body.buffered, true);
});

test('a single file over maxBytes returns 413 with the multer message', async () => {
  const res = await postFiles([['big.bin', Buffer.alloc(MAX_BYTES * 2, 0x41)]]);
  assert.equal(res.status, 413);
  const body = await res.json();
  assert.match(body.error, /file too large/i);
});

test('more files than maxFiles returns 400 with the multer message', async () => {
  const res = await postFiles([
    ['a.txt', Buffer.from('1')],
    ['b.txt', Buffer.from('2')],
    ['c.txt', Buffer.from('3')],
  ]);
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /too many files/i);
});

test('construction fails fast without explicit limits', () => {
  assert.throws(() => makeUploadMiddleware({ maxFiles: 1 }), /maxBytes/);
  assert.throws(() => makeUploadMiddleware({ maxBytes: 1 }), /maxFiles/);
});

// --- Disk-backed variant, added 2026-08-21 for the DOWNLOADS portal. The
// memory variant cannot carry its 500MB ceiling: half a gigabyte per file in
// RSS takes the server out with a handful of concurrent uploads. ---

const diskTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-disk-'));
const diskApp = express();
diskApp.post(
  '/upload',
  makeDiskUploadMiddleware({ maxBytes: MAX_BYTES, maxFiles: MAX_FILES, tmpDir: diskTmp }),
  (req, res) => {
    const files = req.files || [];
    res.status(201).json({
      count: files.length,
      names: files.map((f) => f.originalname),
      // The point of the disk variant: bytes are on disk at a path, NOT in RSS.
      staged: files.every((f) => !f.buffer && fs.existsSync(f.path)),
      sizes: files.map((f) => fs.statSync(f.path).size),
    });
  }
);
const diskServer = diskApp.listen(0);
const diskBase = () => `http://127.0.0.1:${diskServer.address().port}`;
after(() => {
  diskServer.close();
  fs.rmSync(diskTmp, { recursive: true, force: true });
});

function postDiskFiles(entries) {
  const fd = new FormData();
  for (const [name, bytes] of entries) fd.append('files', new Blob([bytes]), name);
  return fetch(`${diskBase()}/upload`, { method: 'POST', body: fd });
}

test('disk upload streams parts to tmpDir instead of buffering them', async () => {
  const res = await postDiskFiles([['a.txt', Buffer.from('hello')]]);
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.count, 1);
  assert.deepEqual(body.names, ['a.txt']);
  assert.equal(body.staged, true, 'part is on disk, not in a memory buffer');
  assert.deepEqual(body.sizes, [5]);
});

// The failure this guards: a rejected 500MB upload that leaves its partial file
// in the staging dir forever. Nothing else ever looks in there.
test('disk upload over maxBytes returns 413 and leaves nothing staged', async () => {
  const before = fs.readdirSync(diskTmp).length;
  const res = await postDiskFiles([['big.bin', Buffer.alloc(MAX_BYTES * 2, 0x41)]]);
  assert.equal(res.status, 413);
  assert.match((await res.json()).error, /file too large/i);
  assert.equal(fs.readdirSync(diskTmp).length, before, 'no partial file left behind');
});

test('disk upload construction fails fast without limits or a tmpDir', () => {
  assert.throws(() => makeDiskUploadMiddleware({ maxFiles: 1, tmpDir: diskTmp }), /maxBytes/);
  assert.throws(() => makeDiskUploadMiddleware({ maxBytes: 1, tmpDir: diskTmp }), /maxFiles/);
  assert.throws(() => makeDiskUploadMiddleware({ maxBytes: 1, maxFiles: 1 }), /tmpDir/);
});

// Pinned because it is the owner's stated requirement (2026-08-21: "close to
// 500mb"), not an incidental default.
test('the portal upload ceiling is 500MB per file', () => {
  assert.equal(LARGE_FILE_UPLOAD_LIMITS.maxBytes, 500 * 1024 * 1024);
  assert.equal(LARGE_FILE_UPLOAD_LIMITS.maxFiles, 20);
  assert.equal(FILE_UPLOAD_LIMITS.maxBytes, 50 * 1024 * 1024, 'the shared 50MB ceiling is unchanged');
});
