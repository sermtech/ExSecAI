/**
 * `scanTasksAsync` returns exactly what `scanTasks` returns -- same tasks, same
 * fields, same order -- without one synchronous filesystem call on the event
 * loop (docs/plans/2026-10-07-read-model.md, phase 3). The sync scan's
 * readdirSync/readFileSync/statSync were named by the stall watchdog again and
 * again under disk contention (2026-10-07). The two share one per-file builder;
 * this is the drift test for the traversal they cannot share.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanTasks, scanTasksAsync, scanEnabledTasks, scanEnabledTasksAsync, saveProjectsConfig } from '../scripts/core/task-scanner.js';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-async-'));
  const tasksDir = path.join(root, 'TASKS');
  const configDir = path.join(root, 'CONFIG');
  fs.mkdirSync(configDir);
  const put = (rel, body) => {
    const p = path.join(tasksDir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
  };
  put('alpha.md', '# Alpha\n\nStatus: Pending\nPriority: High\n');
  put('zeta.md', '# Zeta\n\nStatus: Completed\nSchedule: every 5h\n');
  put('notes.txt', 'not a task');
  put('alpha_output/result.json', '{"status":"done"}');
  put('Work/brief.md', '# Brief\n\nStatus: In Progress\n');
  put('Work/review.md', '---\nStatus: Failed\nType: prompt\n---\n# Review\n');
  put('Work/brief_output/2026-10-07/trace.jsonl', '{}\n');
  put('Unregistered/ghost.md', '# Ghost\n\nStatus: Pending\n'); // a folder not in the config is not a project
  put('.hidden/secret.md', '# Secret\n');
  saveProjectsConfig(configDir, { General: { enabled: true, order: 0 }, Work: { enabled: false, order: 1 } });
  return { tasksDir, configDir };
}

test('returns exactly what scanTasks returns, order included', async () => {
  const { tasksDir, configDir } = fixture();
  const sync = scanTasks(tasksDir, configDir);
  assert.ok(sync.length >= 4, `fixture must exercise both projects, got ${sync.length}`);
  assert.deepEqual(await scanTasksAsync(tasksDir, configDir), sync);
});

test('a missing TASKS directory is an empty list, as for scanTasks', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-async-empty-'));
  const tasksDir = path.join(root, 'TASKS');
  const configDir = path.join(root, 'CONFIG');
  assert.deepEqual(await scanTasksAsync(tasksDir, configDir), scanTasks(tasksDir, configDir));
  assert.deepEqual(await scanTasksAsync(tasksDir, configDir), []);
});

test('scanEnabledTasksAsync returns exactly what scanEnabledTasks returns, disabled projects left out', async () => {
  const { tasksDir, configDir } = fixture();
  const sync = scanEnabledTasks(tasksDir, configDir);
  assert.ok(sync.length > 0 && sync.every((t) => t.project !== 'Work'), 'the disabled Work project is excluded');
  assert.deepEqual(await scanEnabledTasksAsync(tasksDir, configDir), sync);
});
