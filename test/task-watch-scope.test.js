/**
 * Every watcher of TASKS/ skips each task's `_output/` -- the DIRECTORY, so
 * chokidar never descends into it.
 *
 * The `tasks` and `schedule` hub topics watched all of TASKS/ with no ignore
 * (2026-10-07): ~2,900 files, one OS handle each (2026-09-17 incident), and a
 * full `scanTasks` re-run for every line a running task appended to its
 * trace.jsonl -- though nothing either topic computes is read from `_output/`.
 * The ONE definition is `lib/task-watch.js#TASKS_WATCH_IGNORED`, used by the ONE
 * TASKS/ watcher (index.js); since phase 3 the `tasks` and `schedule` topics
 * subscribe to the task catalog that watcher invalidates, instead of watching.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TASKS_WATCH_IGNORED } from '../scripts/dashboard/server/lib/task-watch.js';
import { EventEmitter } from 'node:events';
import { StreamHub } from '../scripts/dashboard/server/lib/stream-hub.js';
import tasksRouter from '../scripts/dashboard/server/routes/task/tasks.js';

const ignores = (p) => TASKS_WATCH_IGNORED.some((re) => re.test(p));

test('skips _output directories and everything under them, at any depth', () => {
  assert.ok(ignores('E:\\Data\\TASKS\\Work\\triage_output'));
  assert.ok(ignores('E:\\Data\\TASKS\\Work\\triage_output\\2026-10-07\\trace.jsonl'));
  assert.ok(ignores('E:/Data/TASKS/triage_output_2/task.log'));
  assert.ok(ignores('E:/Data/TASKS/.hidden'));
});

test('keeps every task file, including one whose name merely contains _output', () => {
  assert.ok(!ignores('E:\\Data\\TASKS\\Work\\triage.md'));
  assert.ok(!ignores('E:/Data/TASKS/report_output.md'));
  assert.ok(!ignores('E:/Data/TASKS/Work'));
});

test('the tasks topic recomputes on the task catalog change events, not a directory watcher of its own', () => {
  // Since phase 3 the ONE TASKS/ watcher (index.js, using TASKS_WATCH_IGNORED)
  // invalidates the task catalog, whose `events` drive this topic. A second
  // watcher with a different settle time let the topic recompute from a cache
  // the first had not invalidated yet.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'task-watch-'));
  const tasksDir = path.join(root, 'TASKS');
  const configDir = path.join(root, 'CONFIG');
  fs.mkdirSync(tasksDir);
  fs.mkdirSync(configDir);
  try {
    const hub = new StreamHub();
    const taskChanges = new EventEmitter();
    tasksRouter(tasksDir, configDir, null, { hub, taskChanges });
    assert.equal(hub.optionsFor('tasks').watch, taskChanges);
    assert.throws(() => tasksRouter(tasksDir, configDir, null, { hub: new StreamHub() }), /taskChanges/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
