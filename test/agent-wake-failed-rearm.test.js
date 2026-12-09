/**
 * A generated agent wake task that ended Failed re-arms on its next slot, on both paths:
 * the bare supervisor sweep (shouldRunRecurring + rearmRecurringContent) and the dashboard
 * scheduler's fire (canFireScheduled -> createScheduler fireScheduled, driven here through
 * the catch-up path with a fake supervisor spawn). A Last Run that is not a date counts as no
 * Last Run (due): it once threw, which stopped the whole sweep and left the task Failed forever.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { wakeTasksFor } from '../scripts/core/agent-wake.js';
import { shouldRunRecurring, rearmRecurringContent, canFireScheduled } from '../scripts/core/task-eligibility.js';
import { createScheduler } from '../scripts/dashboard/server/lib/scheduler.js';
import { parseTaskField, updateFieldInContent } from '../scripts/core/parse-task.js';

const NOW = new Date('2026-11-18T16:00:00Z');
const [{ fileName, text }] = wakeTasksFor('bud', { wake_schedule: 'daily 09:00' });
const failed = (lastRun) => {
  const out = updateFieldInContent(text, 'Status', 'Failed');
  return lastRun ? updateFieldInContent(out, 'Last Run', lastRun) : out;
};

test('bare sweep: a Failed wake task whose next slot has passed is re-armed to Pending', () => {
  const content = failed('2026-11-17T15:00:00.000Z');
  assert.deepEqual(shouldRunRecurring(content, NOW), { eligible: true, reason: 'OK' });
  const armed = rearmRecurringContent(content, NOW.toISOString());
  assert.equal(parseTaskField(armed, 'Status'), 'Pending');
  assert.equal(parseTaskField(armed, 'Last Run'), NOW.toISOString());
});

test('bare sweep: a Failed wake task whose slot already ran stays Failed until the next slot', () => {
  const r = shouldRunRecurring(failed('2026-11-18T15:00:00.000Z'), NOW);
  assert.equal(r.eligible, false);
  assert.match(r.reason, /^not due/);
});

test('scheduler: canFireScheduled lets a Failed wake task fire on its due slot', () => {
  const r = canFireScheduled({ taskContent: failed('2026-11-17T15:00:00.000Z'), schedule: 'daily 09:00', now: NOW });
  assert.deepEqual(r, { canFire: true, reason: 'OK' });
});

test('scheduler: fireScheduled flips a Failed wake task to Pending, stamps Last Run and spawns the supervisor', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-failed-'));
  const tasksDir = path.join(root, 'TASKS');
  const configDir = path.join(root, 'CONFIG');
  fs.mkdirSync(path.join(tasksDir, 'AGENTS'), { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, 'projects-config.json'), JSON.stringify({ General: { enabled: true, order: 0 }, AGENTS: { enabled: true, order: 1 } }));
  // The generated file says `Catch Up: no`; catch-up is the only way to reach fireScheduled without waiting for a cron tick.
  const file = path.join(tasksDir, 'AGENTS', fileName);
  fs.writeFileSync(file, failed('2020-01-01T09:00:00.000Z').replace('Catch Up: no', 'Catch Up: yes'));
  const spawns = [];
  const scheduler = createScheduler(root, tasksDir, configDir, {
    spawnSupervisor: (name) => {
      spawns.push(name);
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.pid = 0;
      setImmediate(() => child.emit('spawn'));
      return child;
    },
  });
  scheduler.start();
  try {
    assert.deepEqual(spawns, [`AGENTS/${fileName}`]);
    const after = fs.readFileSync(file, 'utf8');
    assert.equal(parseTaskField(after, 'Status'), 'Pending');
    assert.ok(Date.parse(parseTaskField(after, 'Last Run')) > Date.parse('2026-11-01'));
  } finally {
    scheduler.stop();
  }
});

// DEFECT demonstration (fails today): `Last Run: never` makes isScheduleDue throw "CronDate: Invalid date",
// so the sweep's getPendingTasks dies for EVERY task and the scheduler logs "Fire aborted" at every slot.
test('a Failed wake task with an unreadable Last Run is due, like one with no Last Run', () => {
  for (const bad of ['never', '2026-13-45', 'yesterday']) {
    const content = failed(bad);
    assert.deepEqual(shouldRunRecurring(content, NOW), shouldRunRecurring(failed(null), NOW), bad);
    assert.deepEqual(canFireScheduled({ taskContent: content, schedule: 'daily 09:00', now: NOW }),
      canFireScheduled({ taskContent: failed(null), schedule: 'daily 09:00', now: NOW }), bad);
  }
});
