/**
 * Workflow context documents: upload / list / download / delete.
 *
 * The route under test used to do `path.join(targetDir, file.originalname)` with
 * a multer disk store and NO limits, so a filename of "../../../evil.js" escaped
 * the workflow directory. These tests pin the replacement: every byte goes
 * through a FileService rooted at the context directory, so traversal is
 * impossible and names are sanitized + collision-safe BY CONSTRUCTION.
 *
 * Deterministic regardless of EXSECAI_DATA_DIR: the router is constructed with
 * an explicit temp projectRoot/configDir, never the ambient data root.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import workflowsRouter from '../scripts/dashboard/server/routes/orchestration/workflows.js';

const FOLDER = 'demo-wf';

let root;
let workflowDir;
let server;

const base = () => `http://127.0.0.1:${server.address().port}`;
const ctxDir = (branch) =>
  branch ? path.join(workflowDir, 'branches', branch, 'context') : path.join(workflowDir, 'context');

function upload(entries, query = '') {
  const fd = new FormData();
  for (const [name, bytes] of entries) fd.append('files', new Blob([bytes]), name);
  return fetch(`${base()}/api/workflows/${FOLDER}/context/upload${query}`, { method: 'POST', body: fd });
}

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-context-'));
  fs.mkdirSync(path.join(root, 'CONFIG', 'ralph-loops'), { recursive: true });
  workflowDir = path.join(root, 'WORKFLOWS', FOLDER);
  fs.mkdirSync(path.join(workflowDir, 'branches', 'b2'), { recursive: true });
  fs.writeFileSync(
    path.join(workflowDir, 'workflow.json'),
    JSON.stringify({ id: 'wf_ctx_test', name: 'Demo', version: 1, phases: [] }, null, 2),
    'utf8'
  );

  const app = express();
  app.use(express.json());
  app.use('/api/workflows', workflowsRouter(path.join(root, 'CONFIG'), root));
  server = app.listen(0);
});

after(() => {
  server?.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
});

test('a normal upload lands in <workflow>/context and is listed', async () => {
  const res = await upload([['brief.txt', Buffer.from('hello context')]]);
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.uploaded.length, 1);
  assert.equal(body.uploaded[0].name, 'brief.txt');

  const onDisk = fs.readFileSync(path.join(ctxDir(), 'brief.txt'), 'utf8');
  assert.equal(onDisk, 'hello context');

  const listRes = await fetch(`${base()}/api/workflows/${FOLDER}/context`);
  assert.equal(listRes.status, 200);
  const files = await listRes.json();
  const entry = files.find((f) => f.name === 'brief.txt');
  assert.ok(entry, 'brief.txt is listed');
  assert.equal(entry.path, 'brief.txt');
  assert.equal(entry.size, 13);
});

test('a traversal filename is written INSIDE the context dir and escapes nothing', async () => {
  const res = await upload([['../../../evil.js', Buffer.from('pwned')]]);
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.uploaded[0].name, 'evil.js');

  // Filesystem is the assertion, not the response body.
  assert.ok(fs.existsSync(path.join(ctxDir(), 'evil.js')), 'written inside the context dir');
  for (const outside of [
    path.join(workflowDir, 'evil.js'),
    path.join(root, 'WORKFLOWS', 'evil.js'),
    path.join(root, 'evil.js'),
    path.join(path.dirname(root), 'evil.js'),
  ]) {
    assert.equal(fs.existsSync(outside), false, `nothing written at ${outside}`);
  }
});

test('a name collision produces "name (1).ext" without overwriting', async () => {
  await upload([['notes.txt', Buffer.from('first')]]);
  const res = await upload([['notes.txt', Buffer.from('second')]]);
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.uploaded[0].name, 'notes (1).txt');

  assert.equal(fs.readFileSync(path.join(ctxDir(), 'notes.txt'), 'utf8'), 'first');
  assert.equal(fs.readFileSync(path.join(ctxDir(), 'notes (1).txt'), 'utf8'), 'second');
});

test('an oversize file returns 413 and writes nothing', async () => {
  const tooBig = Buffer.alloc(50 * 1024 * 1024 + 1024, 0x41); // 50MB limit + 1KB
  const res = await upload([['huge.bin', tooBig]]);
  assert.equal(res.status, 413);
  assert.equal(fs.existsSync(path.join(ctxDir(), 'huge.bin')), false);
});

test('?branch=b2 targets <workflow>/branches/b2/context', async () => {
  const res = await upload([['branch-doc.txt', Buffer.from('b2 only')]], '?branch=b2');
  assert.equal(res.status, 201);
  assert.equal(fs.readFileSync(path.join(ctxDir('b2'), 'branch-doc.txt'), 'utf8'), 'b2 only');
  assert.equal(fs.existsSync(path.join(ctxDir(), 'branch-doc.txt')), false);

  const listRes = await fetch(`${base()}/api/workflows/${FOLDER}/context?branch=b2`);
  const files = await listRes.json();
  assert.deepEqual(files.map((f) => f.name), ['branch-doc.txt']);
});

test('a traversal branch id is refused with 400', async () => {
  const res = await upload([['x.txt', Buffer.from('x')]], '?branch=..%2F..');
  assert.equal(res.status, 400);
});

test('download returns the exact bytes', async () => {
  await upload([['dl.bin', Buffer.from([0x00, 0xff, 0x10, 0x41])]]);
  const res = await fetch(`${base()}/api/workflows/${FOLDER}/context/download?path=dl.bin`);
  assert.equal(res.status, 200);
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.deepEqual([...bytes], [0x00, 0xff, 0x10, 0x41]);
});

test('download refuses a traversal path', async () => {
  const res = await fetch(
    `${base()}/api/workflows/${FOLDER}/context/download?path=${encodeURIComponent('../../workflow.json')}`
  );
  assert.equal(res.status, 400);
  assert.ok(fs.existsSync(path.join(workflowDir, 'workflow.json')), 'workflow.json untouched');
});

test('delete removes one context file', async () => {
  await upload([['gone.txt', Buffer.from('bye')]]);
  assert.ok(fs.existsSync(path.join(ctxDir(), 'gone.txt')));

  const res = await fetch(`${base()}/api/workflows/${FOLDER}/context?path=gone.txt`, { method: 'DELETE' });
  assert.equal(res.status, 200);
  assert.equal(fs.existsSync(path.join(ctxDir(), 'gone.txt')), false);
});

test('delete refuses a traversal path and leaves the file in place', async () => {
  const res = await fetch(
    `${base()}/api/workflows/${FOLDER}/context?path=${encodeURIComponent('../../workflow.json')}`,
    { method: 'DELETE' }
  );
  assert.equal(res.status, 400);
  assert.ok(fs.existsSync(path.join(workflowDir, 'workflow.json')), 'workflow.json untouched');
});

test('delete without a path is a 400, not a silent root delete', async () => {
  const res = await fetch(`${base()}/api/workflows/${FOLDER}/context`, { method: 'DELETE' });
  assert.equal(res.status, 400);
  assert.ok(fs.existsSync(ctxDir()), 'context dir untouched');
});
