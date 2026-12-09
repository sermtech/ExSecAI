import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import promptsRouter from '../scripts/dashboard/server/routes/content/prompts.js';

// Temporary TASKS dir with one prompt file and a populated _output tree.
const tasksDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prun-'));
const promptsDir = path.join(tasksDir, 'PROMPTS');
fs.mkdirSync(promptsDir, { recursive: true });
fs.writeFileSync(
  path.join(promptsDir, 'prompt-demo.md'),
  '# Demo\n\nType: prompt\nPrompt ID: pid-1\n\nBody',
);
const outDir = path.join(promptsDir, 'prompt-demo_output');
for (const d of ['2026-06-01', '2026-06-15']) {
  fs.mkdirSync(path.join(outDir, d), { recursive: true });
  fs.writeFileSync(path.join(outDir, d, 'result.md'), `# run ${d}`);
}
fs.writeFileSync(path.join(outDir, '2026-06-15', 'session.jsonl'), '{"a":1}\n');

const app = express();
app.use(express.json());
app.use('/api/prompts', promptsRouter(tasksDir));

const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => {
  server.close();
  fs.rmSync(tasksDir, { recursive: true, force: true });
});

function get(p) {
  return fetch(`${base()}${p}`);
}

test('GET /:id/runs returns run list newest-first', async () => {
  const res = await get('/api/prompts/pid-1/runs');
  assert.equal(res.status, 200);
  const runs = await res.json();
  assert.equal(runs.length, 2);
  assert.equal(runs[0].date, '2026-06-15');
  const names = runs[0].files.map((f) => f.name).sort();
  assert.deepEqual(names, ['result.md', 'session.jsonl']);
});

test('GET /:id/runs for unknown prompt returns 404', async () => {
  const res = await get('/api/prompts/nope/runs');
  assert.equal(res.status, 404);
});

test('GET /:id/runs/:date/file returns text content', async () => {
  const res = await get('/api/prompts/pid-1/runs/2026-06-15/file?name=result.md');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /text\/plain/);
  const body = await res.text();
  assert.equal(body, '# run 2026-06-15');
});

test('GET /:id/runs/:date/file serves .jsonl as application/json', async () => {
  const res = await get('/api/prompts/pid-1/runs/2026-06-15/file?name=session.jsonl');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /application\/json/);
});

test('GET file with slash traversal in name returns 400', async () => {
  const res = await get('/api/prompts/pid-1/runs/2026-06-15/file?name=../../secret.md');
  assert.equal(res.status, 400);
});

test('GET file with encoded traversal in name returns 400', async () => {
  const res = await get('/api/prompts/pid-1/runs/2026-06-15/file?name=..%2Fsecret.md');
  assert.equal(res.status, 400);
});

test('GET file with backslash in name returns 400', async () => {
  const res = await get('/api/prompts/pid-1/runs/2026-06-15/file?name=..%5Csecret.md');
  assert.equal(res.status, 400);
});

test('GET file with absolute path in name returns 400', async () => {
  const abs = encodeURIComponent(path.join(os.tmpdir(), 'secret.md'));
  const res = await get(`/api/prompts/pid-1/runs/2026-06-15/file?name=${abs}`);
  assert.equal(res.status, 400);
});

test('GET file with bad date format returns 400', async () => {
  const res = await get('/api/prompts/pid-1/runs/not-a-date/file?name=result.md');
  assert.equal(res.status, 400);
});

test('GET file for unknown date returns 404', async () => {
  const res = await get('/api/prompts/pid-1/runs/2020-01-01/file?name=result.md');
  assert.equal(res.status, 404);
});

test('GET file for unknown prompt returns 404', async () => {
  const res = await get('/api/prompts/nope/runs/2026-06-15/file?name=result.md');
  assert.equal(res.status, 404);
});

test('run file over the 5MB preview cap returns 413', async () => {
  const bigDir = path.join(outDir, '2026-06-20');
  fs.mkdirSync(bigDir, { recursive: true });
  fs.writeFileSync(path.join(bigDir, 'huge.jsonl'), 'x'.repeat(5 * 1024 * 1024 + 1));
  const res = await get('/api/prompts/pid-1/runs/2026-06-20/file?name=huge.jsonl');
  assert.equal(res.status, 413);
  const body = await res.json();
  assert.match(body.error, /too large/);
});
