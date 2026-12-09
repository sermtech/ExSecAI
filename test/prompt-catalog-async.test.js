/**
 * GET /api/prompts used to run readPromptFiles on the main thread (2.6-2.8 s
 * stalls, 2026-10-08). The async reader must return EXACTLY what the sync one
 * does, and the route must answer with every synchronous fs call that touches
 * the prompts tree made to throw.
 */
import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { readPromptFiles, readPromptFilesAsync } from '../scripts/core/prompt-catalog.js';
import promptsRouter from '../scripts/dashboard/server/routes/content/prompts.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pcat-async-'));
const tasksDir = path.join(root, 'TASKS');
const promptsDir = path.join(tasksDir, 'PROMPTS');
let server;
let base;

const prompt = (id, extra = '') => [
  'Status: Pending', 'Type: prompt', `Prompt ID: ${id}`, 'Folder: Ops', 'Tags: a, b', extra, '', `# Title ${id}`, '', `Hello {{ who }} from ${id}`,
].join('\n');

before(() => {
  fs.mkdirSync(promptsDir, { recursive: true });
  fs.writeFileSync(path.join(promptsDir, 'one.md'), prompt('p1', 'Description: first'));
  fs.writeFileSync(path.join(promptsDir, 'two.md'), prompt('p2', 'Schedule: every 2h\nLast Run: 2026-10-01T00:00:00.000Z'));
  fs.writeFileSync(path.join(promptsDir, 'task-not-prompt.md'), 'Status: Pending\nType: task\n\n# T\n\nbody');
  fs.writeFileSync(path.join(promptsDir, 'no-id.md'), 'Type: prompt\n\n# no id\n\nbody');
  fs.writeFileSync(path.join(promptsDir, 'ignored.txt'), 'x');
  const app = express();
  app.use('/api/prompts', promptsRouter(tasksDir));
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/prompts`;
});
after(() => { server.close(); fs.rmSync(root, { recursive: true, force: true }); });

test('readPromptFilesAsync deep-equals readPromptFiles', async () => {
  const sync = readPromptFiles(tasksDir);
  assert.deepEqual(sync.map((p) => p.id), ['p1', 'p2']);
  assert.deepEqual(await readPromptFilesAsync(tasksDir), sync);
});

test('readPromptFilesAsync on a missing PROMPTS dir is [] like the sync reader', async () => {
  const empty = path.join(root, 'nowhere');
  assert.deepEqual(readPromptFiles(empty), []);
  assert.deepEqual(await readPromptFilesAsync(empty), []);
});

test('GET /api/prompts answers with every sync fs call under the tree throwing', async () => {
  const under = (p) => String(p).startsWith(root);
  const stubs = ['readdirSync', 'readFileSync', 'statSync', 'existsSync', 'lstatSync'].map((name) => {
    const real = fs[name];
    return mock.method(fs, name, function (p, ...rest) {
      if (under(p)) throw new Error(`sync ${name} on request path: ${p}`);
      return real.call(this, p, ...rest);
    });
  });
  try {
    const res = await fetch(base);
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).map((p) => p.id), ['p1', 'p2']);
  } finally {
    for (const s of stubs) s.mock.restore();
  }
});
