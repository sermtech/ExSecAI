/**
 * A writer MemoryIndex must open its graph tables on a sync that finds changed
 * files, not only on a no-change sync. Otherwise graphSearch (which falls back
 * to sync()) queues behind the minutes-long debounced graph rebuild, or, when a
 * sync is already running, silently returns an empty graph.
 */
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { MemoryIndex } from '../scripts/core/memory-index.js';
import { terminateMemoryIndexWorker } from '../scripts/core/embed-worker-client.js';

after(async () => { try { await terminateMemoryIndexWorker(); } catch { /* */ } });

function makeMemoryDir(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-gopen-'));
  const memDir = path.join(root, 'MEMORY');
  fs.mkdirSync(memDir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(memDir, rel), content, 'utf8');
  }
  return memDir;
}

test('graphSearch returns entities while the graph rebuild of a changed-files first sync is pending', async () => {
  const memDir = makeMemoryDir({
    'team.md': '## Roster\n\nthe roster follows. Alice Johnson works with Bob Smith on the project.\n',
  });
  const seed = new MemoryIndex(memDir);
  await seed.sync();
  seed.close();

  // New writer (as after a memory-host start); change a file so the first sync has work.
  fs.writeFileSync(path.join(memDir, 'extra.md'), '## Extra\n\nCarol White joined the project later.\n', 'utf8');
  const idx = new MemoryIndex(memDir);
  let rebuildScheduled = 0;
  let releaseRebuild;
  const gate = new Promise((resolve) => { releaseRebuild = resolve; });
  idx._scheduleGraphRebuild = () => { rebuildScheduled++; };
  try {
    await idx.sync();
    assert.ok(rebuildScheduled > 0, 'the sync had changed files and scheduled a rebuild');
    // The debounced rebuild now holds the chain "for minutes" (queued from outside the sync's context).
    const rebuild = idx._enqueue('graph-rebuild', () => gate);
    rebuild.catch(() => {});
    const t0 = Date.now();
    let timer;
    const res = await Promise.race([
      idx.graphSearch('roster project alice bob', { mode: 'hybrid' }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('graphSearch blocked behind the graph rebuild')), 2000); }),
    ]).finally(() => clearTimeout(timer));
    assert.ok(Date.now() - t0 < 2000, 'graphSearch is prompt');
    assert.ok(res.entities.length > 0, 'graphSearch returns real entities');
  } finally {
    releaseRebuild();
    idx.close();
  }
});

test('graphSearch throws, not an empty graph, when a sync is running and the tables are not open', async () => {
  const memDir = makeMemoryDir({ 'a.md': 'Alice Johnson works with Bob Smith.\n' });
  const idx = new MemoryIndex(memDir);
  idx._syncing = true; // a sync is in flight: sync() returns at once
  try {
    await assert.rejects(() => idx.graphSearch('alice'), /graph tables not loaded yet: sync in progress/);
  } finally {
    idx._syncing = false;
    idx.close();
  }
});
