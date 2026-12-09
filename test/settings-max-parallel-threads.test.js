/**
 * `max_parallel_threads` -- the GLOBAL cap on simultaneously-running worktree
 * threads (Workspaces Mission Control), consumed by `ThreadManager._maxParallel()`.
 *
 * It shipped in DEFAULT_SETTINGS and CONFIG/advanced-settings.json with no
 * validator entry and no control anywhere in the client, so the only way to
 * change it was hand-editing JSON -- and `validateSettings` iterates
 * FIELD_VALIDATORS rather than the body, so an unlisted key PERSISTS UNCHECKED.
 * That is not merely untidy: `_maxParallel()` feeds `worktreeRunning < cap`, and
 * a non-number cap makes that comparison false forever, so EVERY worktree thread
 * queues and none ever starts. Same silent-breakage shape the `chat_backend`
 * comment at the top of settings.js describes.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import settingsRouter, { validateSettings, DEFAULT_SETTINGS } from '../scripts/dashboard/server/routes/system/settings.js';

test('a sane cap is accepted', () => {
  assert.equal(validateSettings({ max_parallel_threads: 1 }), null);
  assert.equal(validateSettings({ max_parallel_threads: 5 }), null);
  assert.equal(validateSettings({ max_parallel_threads: 20 }), null);
});

test('a non-number is refused, not persisted', () => {
  // The comparison `worktreeRunning < '3'` happens to coerce, but
  // `worktreeRunning < 'banana'` is false forever and every thread queues.
  assert.match(validateSettings({ max_parallel_threads: '3' }) || '', /must be a number/);
  assert.match(validateSettings({ max_parallel_threads: 'banana' }) || '', /must be a number/);
  assert.match(validateSettings({ max_parallel_threads: null }) || '', /must be a number/);
});

test('zero and negatives are refused -- they stop all worktree threads', () => {
  assert.match(validateSettings({ max_parallel_threads: 0 }) || '', /at least 1/);
  assert.match(validateSettings({ max_parallel_threads: -1 }) || '', /at least 1/);
});

test('an absurd cap is refused -- each thread is an agent session AND a git worktree', () => {
  assert.match(validateSettings({ max_parallel_threads: 21 }) || '', /at most 20/);
});

test('omitting it changes nothing (the field is optional on a PUT)', () => {
  assert.equal(validateSettings({ daily_cost_budget_usd: 5 }), null);
});

test('the shipped default sits inside the accepted range', () => {
  assert.equal(validateSettings({ max_parallel_threads: DEFAULT_SETTINGS.max_parallel_threads }), null);
});

// --- Round-trip through the real router ---------------------------------
// A validator alone does not prove the control WORKS. The Settings page reads
// its form from GET and saves via PUT, so the value has to survive both -- the
// half that was missing here was never validation, it was reachability.

const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-mpt-'));
const app = express();
app.use(express.json());
app.use('/api/settings', settingsRouter(configDir));
let server;
let base;

before(() => {
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/settings`;
});

after(() => {
  server.close();
  try { fs.rmSync(configDir, { recursive: true }); } catch { /* ignore */ }
});

const put = (body) => fetch(base, {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

test('PUT persists a new cap and GET reads it back (the form hydrates from GET)', async () => {
  const res = await put({ max_parallel_threads: 7 });
  assert.equal(res.status, 200);
  const got = await (await fetch(base)).json();
  assert.equal(got.max_parallel_threads, 7);
});

test('PUT refuses an out-of-range cap with 400 and leaves the stored value alone', async () => {
  await put({ max_parallel_threads: 6 });
  const bad = await put({ max_parallel_threads: 0 });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /max_parallel_threads/);
  const got = await (await fetch(base)).json();
  assert.equal(got.max_parallel_threads, 6, 'the rejected write must not have landed');
});

test('a wholesale form save carrying the cap alongside other keys persists all of them', async () => {
  // How the Settings page actually saves: the general form PUTs its whole
  // snapshot, so the cap rides with unrelated fields rather than alone.
  const res = await put({ max_parallel_threads: 4, max_concurrent_tasks: 2, lock_ttl_seconds: 300 });
  assert.equal(res.status, 200);
  const got = await (await fetch(base)).json();
  assert.equal(got.max_parallel_threads, 4);
  assert.equal(got.max_concurrent_tasks, 2);
});
