import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TaskService } from '../scripts/dashboard/server/lib/task-service.js';

/**
 * A FILTER THAT IS ACCEPTED AND IGNORED IS WORSE THAN ONE THAT IS MISSING.
 *
 * `GET /api/tasks?project=X` filters. `?status=Pending` did not -- it returned
 * the whole list, all 60,986 bytes of it, with a 200. Nothing said no. A
 * caller asking for pending tasks got every task and no reason to doubt it,
 * which is exactly how an agent ends up reporting 57 pending when there are 14.
 *
 * The prompt-template rule is the other half of the same question. `type:
 * 'prompt'` files are saved prompts, not work: `/api/status` and
 * `/api/projects` both exclude them (a deliberate decision, commit d1ee0ad3),
 * the client re-derives the same filter in three more places, and only this
 * endpoint hands them out mixed in. Both filters live here now so callers stop
 * re-implementing them.
 */

function makeTasksDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasklist-'));
  const proj = path.join(dir, 'TASKS', 'GENERAL');
  fs.mkdirSync(proj, { recursive: true });
  const cfg = path.join(dir, 'CONFIG');
  fs.mkdirSync(cfg, { recursive: true });
  // task-scanner only descends into directories named in projects-config.json
  fs.writeFileSync(
    path.join(cfg, 'projects-config.json'),
    JSON.stringify({ GENERAL: { enabled: true, order: 0 } }),
  );
  const write = (name, body) => fs.writeFileSync(path.join(proj, name), body);
  write('alpha.md', '# Task: Alpha\nStatus: Pending\nPriority: High\n');
  write('beta.md', '# Task: Beta\nStatus: Completed\nPriority: Low\n');
  write('gamma.md', '# Task: Gamma\nStatus: Pending\nPriority: Low\n');
  write('saved-prompt.md', '# Task: Saved\nStatus: Pending\nType: prompt\n');
  return { root: dir, tasksDir: path.join(dir, 'TASKS'), configDir: cfg };
}

test('?status= actually filters instead of being ignored', async () => {
  const { tasksDir, configDir } = makeTasksDir();
  const svc = new TaskService(tasksDir, configDir);

  const pending = await svc.listTasksAsync(undefined, { status: 'Pending' });
  const names = pending.map((t) => t.name).sort();
  assert.deepStrictEqual(
    names,
    ['GENERAL/alpha.md', 'GENERAL/gamma.md', 'GENERAL/saved-prompt.md'],
    'only Pending tasks come back',
  );
});

test('status matching is case-insensitive, because it arrives from a URL', async () => {
  const { tasksDir, configDir } = makeTasksDir();
  const svc = new TaskService(tasksDir, configDir);
  const lower = await svc.listTasksAsync(undefined, { status: 'pending' });
  assert.strictEqual(lower.length, 3);
});

test('an unknown status returns NOTHING, not everything', async () => {
  // The failure mode that matters: a typo must not silently widen the result
  // set back to the full list.
  const { tasksDir, configDir } = makeTasksDir();
  const svc = new TaskService(tasksDir, configDir);
  const none = await svc.listTasksAsync(undefined, { status: 'Pendign' });
  assert.deepStrictEqual(none, []);
});

test('prompt templates can be excluded, matching /api/status and /api/projects', async () => {
  const { tasksDir, configDir } = makeTasksDir();
  const svc = new TaskService(tasksDir, configDir);

  const all = await svc.listTasksAsync();
  assert.strictEqual(all.length, 4, 'unfiltered still returns everything');

  const real = await svc.listTasksAsync(undefined, { includePrompts: false });
  assert.deepStrictEqual(
    real.map((t) => t.name).sort(),
    ['GENERAL/alpha.md', 'GENERAL/beta.md', 'GENERAL/gamma.md'],
  );
});

test('the two filters compose', async () => {
  const { tasksDir, configDir } = makeTasksDir();
  const svc = new TaskService(tasksDir, configDir);
  const pendingReal = await svc.listTasksAsync(undefined, {
    status: 'Pending',
    includePrompts: false,
  });
  assert.deepStrictEqual(
    pendingReal.map((t) => t.name).sort(),
    ['GENERAL/alpha.md', 'GENERAL/gamma.md'],
  );
});
