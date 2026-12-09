/**
 * GET /api/events/activities walks every task's `_output/` for `result.json`
 * WITHOUT a synchronous filesystem call (docs/plans/2026-10-07-read-model.md,
 * phase 4): ~600 readdirSync/existsSync/readFileSync per poll, every 10 s per
 * client, were named by the stall watchdog under disk contention (2026-10-07).
 * The data is tiny (175 KB across 281 files live), so the fix is async I/O, not
 * a cache. These cases pin the walk's rules.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import eventsRouter from '../scripts/dashboard/server/routes/content/events.js';
import { createLedgerProjection } from '../scripts/core/ledger-projection.js';
import { ledgerPath } from '../scripts/core/cost-tracking.js';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'activities-'));
  const dirs = { memoryDir: path.join(root, 'MEMORY'), configDir: path.join(root, 'CONFIG'), tasksDir: path.join(root, 'TASKS') };
  for (const d of Object.values(dirs)) fs.mkdirSync(d);
  const put = (rel, body) => {
    const p = path.join(dirs.tasksDir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, typeof body === 'string' ? body : JSON.stringify(body));
  };
  put('alpha_output/result.json', { task: 'alpha.md', completedAt: '2026-10-07T10:00:00Z', status: 'Completed', durationMs: 5, summary: ['a', 'b', 'c'], metrics: { m: 1 }, metadata: { role: 'r' } });
  put('alpha_output/2026-10-06/result.json', { completedAt: '2026-10-06T10:00:00Z', status: 'Failed' }); // no task: named from the dir
  put('alpha_output/.hidden/result.json', { completedAt: '2026-10-08T00:00:00Z' }); // dot subdir: skipped
  put('Work/brief_output/2026-10-07/result.json', { task: 'Work/brief.md', completedAt: '2026-10-07T12:00:00Z', status: 'Completed' });
  put('Work/broken_output/result.json', '{ not json');
  put('.git/x_output/result.json', { completedAt: '2026-10-09T00:00:00Z' }); // dot dir: never walked
  return dirs;
}

async function getActivities(dirs, query = '') {
  const app = express();
  app.use('/api/events', eventsRouter(dirs.memoryDir, dirs.configDir, dirs.tasksDir, createLedgerProjection(ledgerPath(dirs.memoryDir))));
  const server = app.listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/events/activities${query}`);
    return { status: res.status, body: await res.json() };
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test('finds root and dated result.json files, newest first, skipping dot dirs and broken files', async () => {
  const { status, body } = await getActivities(fixture());
  assert.equal(status, 200);
  assert.deepEqual(body, [
    { taskName: 'Work/brief.md', timestamp: '2026-10-07T12:00:00Z', status: 'Completed', summary: [] },
    { taskName: 'alpha.md', timestamp: '2026-10-07T10:00:00Z', status: 'Completed', durationMs: 5, summary: ['a', 'b'], metrics: { m: 1 }, role: 'r' },
    // EXISTING BEHAVIOUR, preserved by the async rewrite and flagged: a DATED
    // result.json with no `task` field is named after its date folder, because
    // the name comes from basename(dirname(result.json)). Arguably a bug (the
    // task is `alpha.md`); left for the owner to rule on.
    { taskName: '2026-10-06', timestamp: '2026-10-06T10:00:00Z', status: 'Failed', summary: [] },
  ]);
});

test('limit applies after sorting', async () => {
  const { body } = await getActivities(fixture(), '?limit=1');
  assert.deepEqual(body.map((a) => a.timestamp), ['2026-10-07T12:00:00Z']);
});

test('no TASKS directory is an empty list', async () => {
  const dirs = fixture();
  fs.rmSync(dirs.tasksDir, { recursive: true });
  assert.deepEqual((await getActivities(dirs)).body, []);
});

test('the walk makes no synchronous filesystem call', async () => {
  const dirs = fixture();
  const names = ['readdirSync', 'existsSync', 'readFileSync', 'statSync'];
  const saved = Object.fromEntries(names.map((n) => [n, fs[n]]));
  const app = express();
  app.use('/api/events', eventsRouter(dirs.memoryDir, dirs.configDir, dirs.tasksDir, createLedgerProjection(ledgerPath(dirs.memoryDir))));
  const server = app.listen(0);
  try {
    for (const n of names) fs[n] = () => { throw new Error(`synchronous ${n} on the request path`); };
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/events/activities`);
    for (const n of names) fs[n] = saved[n];
    assert.equal(res.status, 200, 'a sync call would have failed the walk');
    assert.equal((await res.json()).length, 3);
  } finally {
    for (const n of names) fs[n] = saved[n];
    await new Promise((r) => server.close(r));
  }
});

test('ties and missing timestamps keep directory order, as the sequential walk did', async () => {
  const dirs = fixture();
  const put = (rel, body) => {
    const p = path.join(dirs.tasksDir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(body));
  };
  // Directory order a < b < c; c's file is written FIRST so a racing walk would see it first.
  put('c_output/result.json', { task: 'c.md' });
  put('b_output/result.json', { task: 'b.md' });
  put('a_output/result.json', { task: 'a.md' });
  const { body } = await getActivities(dirs, '?limit=100');
  const noTimestamp = body.filter((a) => a.timestamp === undefined).map((a) => a.taskName);
  assert.deepEqual(noTimestamp, ['a.md', 'b.md', 'c.md']);
});
