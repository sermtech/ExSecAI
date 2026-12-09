/**
 * The task catalog: the dashboard's polled task readers (`/api/status`,
 * `/api/projects`, `/api/schedule`) share ONE cached `scanTasksAsync` result,
 * dropped when the TASKS/ watcher reports a change or the projects config
 * changes (docs/plans/2026-10-07-read-model.md, phase 3). `invalidate()` bumps
 * the version BEFORE it emits `change`, so a listener that recomputes on the
 * event can never read the list the change made stale.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTaskCatalog } from '../scripts/dashboard/server/lib/task-catalog.js';
import { scanTasks, saveProjectsConfig } from '../scripts/core/task-scanner.js';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'task-catalog-'));
  const tasksDir = path.join(root, 'TASKS');
  const configDir = path.join(root, 'CONFIG');
  fs.mkdirSync(tasksDir);
  fs.mkdirSync(configDir);
  fs.writeFileSync(path.join(tasksDir, 'a.md'), '# A\n\nStatus: Pending\n');
  return { tasksDir, configDir };
}

test('repeated reads share one scan until something changes', async () => {
  const { tasksDir, configDir } = fixture();
  const catalog = createTaskCatalog({ tasksDir, configDir });
  const first = await catalog.list();
  assert.deepEqual(first, scanTasks(tasksDir, configDir));
  assert.equal(await catalog.list(), first, 'no change: the same answer, not a rescan');
  const [x, y] = await Promise.all([catalog.list(), catalog.list()]);
  assert.equal(x, y);
});

test('invalidate() drops the cache and emits change AFTER the version moved', async () => {
  const { tasksDir, configDir } = fixture();
  const catalog = createTaskCatalog({ tasksDir, configDir });
  const before = await catalog.list();
  fs.writeFileSync(path.join(tasksDir, 'b.md'), '# B\n\nStatus: Pending\n');
  let seenOnChange = null;
  catalog.events.on('change', () => { seenOnChange = catalog.list(); });
  catalog.invalidate();
  const onChange = await seenOnChange;
  assert.notEqual(onChange, before, 'a listener recomputing on the event sees a fresh scan');
  assert.deepEqual(onChange, scanTasks(tasksDir, configDir));
  assert.equal(onChange.length, 2);
});

test('a projects-config change is seen without an invalidate', async () => {
  const { tasksDir, configDir } = fixture();
  const catalog = createTaskCatalog({ tasksDir, configDir });
  const before = await catalog.list();
  assert.equal(before[0].projectEnabled, true);
  saveProjectsConfig(configDir, { General: { enabled: false, order: 0 } });
  const after = await catalog.list();
  assert.equal(after[0].projectEnabled, false);
});

test('a failed scan is reported, and not served again', async () => {
  const { tasksDir, configDir } = fixture();
  let calls = 0;
  const catalog = createTaskCatalog({
    tasksDir,
    configDir,
    scan: async () => { calls += 1; if (calls === 1) throw new Error('disk said no'); return ['ok']; },
  });
  await assert.rejects(catalog.list(), /disk said no/);
  assert.deepEqual(await catalog.list(), ['ok'], 'the failure was not cached');
  assert.equal(calls, 2);
});
