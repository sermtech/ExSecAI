// tasks.js output routes must use the shared containment helper: a SIBLING
// directory that shares the output dir's name as a prefix (foo_output-evil next
// to foo_output) passed the old bare `startsWith` with no separator.
import { EventEmitter } from 'node:events';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import tasksRouter from '../scripts/dashboard/server/routes/task/tasks.js';

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'task-contain-'));
const tasksDir = path.join(dataRoot, 'TASKS');
fs.mkdirSync(path.join(tasksDir, 'foo_output'), { recursive: true });
fs.mkdirSync(path.join(tasksDir, 'foo_output-evil'), { recursive: true });
fs.writeFileSync(path.join(tasksDir, 'foo.md'), 'Status: Completed\n');
fs.writeFileSync(path.join(tasksDir, 'foo_output', 'report.md'), '# one\ntwo\nthree\n');
fs.writeFileSync(path.join(tasksDir, 'foo_output', 'pic.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 1, 2]));
fs.writeFileSync(path.join(tasksDir, 'foo_output-evil', 'secret.txt'), 'TOP SECRET');

const app = express();
app.use(express.json());
app.use('/api/tasks', tasksRouter(tasksDir, path.join(dataRoot, 'CONFIG'), null, { taskChanges: new EventEmitter() }));
const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}/api/tasks`;
after(() => { server.close(); fs.rmSync(dataRoot, { recursive: true, force: true }); });

const ESCAPE = '..%2Ffoo_output-evil%2Fsecret.txt';

for (const url of [
  `/by-name/foo/output-content/${ESCAPE}`,
  `/by-name/foo/outputs/${ESCAPE}`,
  `/foo/outputs/${ESCAPE}`,
]) {
  test(`sibling-prefix escape is refused: ${url}`, async () => {
    const res = await fetch(base() + url);
    const body = await res.text();
    assert.equal(res.status, 403, `${url} -> ${res.status} ${body}`);
    assert.doesNotMatch(body, /TOP SECRET/);
  });
}

test('PUT output-content refuses the sibling-prefix escape and leaves the sibling alone', async () => {
  const res = await fetch(`${base()}/by-name/foo/output-content/${ESCAPE}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: 'pwned' }),
  });
  assert.equal(res.status, 403);
  assert.equal(fs.readFileSync(path.join(tasksDir, 'foo_output-evil', 'secret.txt'), 'utf8'), 'TOP SECRET');
});

test('DELETE outputs/ and outputs-folder/ refuse the sibling-prefix escape', async () => {
  for (const url of [`/by-name/foo/outputs/${ESCAPE}`, '/by-name/foo/outputs-folder/..%2Ffoo_output-evil']) {
    const res = await fetch(base() + url, { method: 'DELETE' });
    assert.equal(res.status, 403, url);
  }
  assert.equal(fs.existsSync(path.join(tasksDir, 'foo_output-evil', 'secret.txt')), true);
});

test('PUT output-content over an image is 415 and the bytes survive; text still saves', async () => {
  const jpg = path.join(tasksDir, 'foo_output', 'pic.jpg');
  const before = fs.readFileSync(jpg);
  const res = await fetch(`${base()}/by-name/foo/output-content/pic.jpg`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: 'x' }),
  });
  assert.equal(res.status, 415);
  assert.deepEqual(fs.readFileSync(jpg), before);
  const ok = await fetch(`${base()}/by-name/foo/output-content/new.md`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: '# n' }),
  });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.path, 'new.md');
  assert.equal(body.size, 3);
});

test('output-content still reads a text file inside, with ?lines', async () => {
  const res = await fetch(`${base()}/by-name/foo/output-content/report.md?lines=2`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.fileType, 'markdown');
  assert.equal(body.content, '# one\ntwo');
  assert.equal(body.linesReturned, 2);
});

test('output-content on an image is metadata; raw=1 is the bytes', async () => {
  const meta = await (await fetch(`${base()}/by-name/foo/output-content/pic.jpg`)).json();
  assert.equal(meta.fileType, 'image');
  assert.equal(meta.binary, true);
  const raw = await fetch(`${base()}/by-name/foo/output-content/pic.jpg?raw=1`);
  assert.equal(raw.headers.get('content-type'), 'image/jpeg');
  assert.equal(raw.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await raw.arrayBuffer()), fs.readFileSync(path.join(tasksDir, 'foo_output', 'pic.jpg')));
});

test('outputs/* still downloads a file inside', async () => {
  const res = await fetch(`${base()}/by-name/foo/outputs/report.md`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition') || '', /attachment/);
});
