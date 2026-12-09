/**
 * POST /api/reveal-outputs opens a native Explorer window on the host from an
 * HTTP call, so the guards matter more than the feature. The trust rule under
 * test: the client sends a KIND and an IDENTIFIER, never a path, and the server
 * derives the directory itself.
 */
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import revealRouter from '../scripts/dashboard/server/routes/system/reveal.js';

const tasksDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reveal-'));

// A task with an output dir, and one without.
fs.writeFileSync(path.join(tasksDir, 'daily.md'), 'Status: Pending\n\n# Daily\n');
fs.mkdirSync(path.join(tasksDir, 'daily_output', '2026-08-31'), { recursive: true });
fs.writeFileSync(path.join(tasksDir, 'never-ran.md'), 'Status: Pending\n\n# Never\n');

// A prompt, addressed by its Prompt ID, with an output dir.
fs.mkdirSync(path.join(tasksDir, 'PROMPTS'), { recursive: true });
fs.writeFileSync(
  path.join(tasksDir, 'PROMPTS', 'prompt-digest.md'),
  'Status: Pending\nType: prompt\nPrompt ID: pid-1\n\n# Digest\n\nbody\n',
);
fs.mkdirSync(path.join(tasksDir, 'PROMPTS', 'prompt-digest_output'), { recursive: true });

// A directory OUTSIDE tasksDir, the thing traversal would try to reach.
const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reveal-outside-'));
fs.mkdirSync(path.join(outsideDir, 'ssl'), { recursive: true });

const spawned = [];
const app = express();
app.use(express.json());
app.use('/api/reveal-outputs', revealRouter(tasksDir, { spawnReveal: (args) => spawned.push(args) }));
const server = app.listen(0);
after(() => { server.close(); });

function post(body) {
  spawned.length = 0;
  return fetch(`http://127.0.0.1:${server.address().port}/api/reveal-outputs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('a task output dir is revealed, and the resolved path is server-derived', async () => {
  const res = await post({ kind: 'task', name: 'daily.md' });
  assert.equal(res.status, 200);
  assert.equal(spawned.length, 1);
  assert.deepEqual(spawned[0], [path.resolve(tasksDir, 'daily_output')]);
});

test('a prompt is addressed by Prompt ID, never by filename or path', async () => {
  const res = await post({ kind: 'prompt', name: 'pid-1' });
  assert.equal(res.status, 200);
  assert.deepEqual(spawned[0], [path.resolve(tasksDir, 'PROMPTS', 'prompt-digest_output')]);
});

/**
 * The invariant, not the status code. Measured 2026-08-31: `..` names THROW out
 * of resolveTaskPath (-> 400), but an ABSOLUTE name is neutralised instead --
 * path.join does not honour an absolute second argument, so
 * "C:\evil\x.md" resolves to "<tasksDir>\C:\evil\x_output", which is nonsense,
 * inside TASKS/, and therefore a 404. Both are safe by different routes, so
 * asserting one shared status here would encode a coincidence. What must always
 * hold is that no request reaches outside TASKS/ and none of them spawn.
 */
test('no hostile name ever spawns, whichever guard catches it', async () => {
  const hostile = [
    '../../ssl/foo.md',
    '..',
    '../outside.md',
    'a/../../../etc/passwd.md',
    '..\\..\\ssl\\foo.md',
    path.join(outsideDir, 'ssl', 'x.md'),
    'C:\\Windows\\System32\\x.md',
    '/etc/passwd.md',
  ];
  for (const name of hostile) {
    const res = await post({ kind: 'task', name });
    assert.notEqual(res.status, 200, `must not succeed for ${name}`);
    assert.equal(spawned.length, 0, `nothing may be spawned for ${name}`);
  }
});

// Containment is NOT this route's job any more. It resolves an identifier to a
// directory and hands the relative path to FileService.revealPath, which is the
// single implementation shared by the workspace, Ralph, workflow and files
// scopes -- and which IS covered, including a mutation check, in
// test/file-service-reveal.test.js. This file only pins what is local to the
// route: identifier validation and the resolve-then-refuse behaviour above.

test('a task that has never produced anything is 404, not an empty window', async () => {
  const res = await post({ kind: 'task', name: 'never-ran.md' });
  assert.equal(res.status, 404);
  assert.match((await res.json()).error, /not found/i);
  assert.equal(spawned.length, 0);
});

test('an unknown prompt id is 404', async () => {
  const res = await post({ kind: 'prompt', name: 'no-such-id' });
  assert.equal(res.status, 404);
  assert.equal(spawned.length, 0);
});

test('an unknown kind is refused -- the switch must not fall through to task', async () => {
  for (const kind of ['file', '', undefined, 'TASK']) {
    const res = await post({ kind, name: 'daily.md' });
    assert.equal(res.status, 400, `expected 400 for kind=${String(kind)}`);
    assert.equal(spawned.length, 0);
  }
});

test('a missing or non-string name is refused', async () => {
  for (const name of [undefined, '', 42, { evil: true }]) {
    const res = await post({ kind: 'task', name });
    assert.equal(res.status, 400, `expected 400 for name=${JSON.stringify(name)}`);
    assert.equal(spawned.length, 0);
  }
});
