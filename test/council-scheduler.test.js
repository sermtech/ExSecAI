import { test } from 'node:test';
import assert from 'node:assert';
import { createCouncilScheduler } from '../scripts/dashboard/server/lib/council/council-scheduler.js';

function fakeSvc(councils) {
  const calls = { started: [], exported: [] };
  return {
    calls,
    list: () => councils,
    get: (id) => councils.find((c) => c.id === id),
    isRunning: () => false,
    exportVerdict: (id) => { calls.exported.push(id); return { file: 'x' }; },
    start: async (id) => { calls.started.push(id); },
  };
}

test('refresh registers one job per scheduled council and skips unscheduled', () => {
  const made = [];
  const svc = fakeSvc([
    { id: 'a', name: 'A', schedule: 'daily 9:00 AM', verdict: null },
    { id: 'b', name: 'B', schedule: null },
  ]);
  const sched = createCouncilScheduler(svc, {
    cronFactory: (expr, fn) => { made.push({ expr, fn }); return { stop() {} }; },
  });
  sched.refresh();
  assert.equal(made.length, 1);
});

test('firing a job exports the prior verdict then starts the council', async () => {
  const made = [];
  const svc = fakeSvc([{ id: 'a', name: 'A', schedule: 'daily 9:00 AM', verdict: { markdown: 'v' } }]);
  const sched = createCouncilScheduler(svc, {
    cronFactory: (expr, fn) => { made.push({ expr, fn }); return { stop() {} }; },
  });
  sched.refresh();
  await made[0].fn();
  assert.deepEqual(svc.calls.exported, ['a']);
  assert.deepEqual(svc.calls.started, ['a']);
});

test('firing skips a council that is already running', async () => {
  const made = [];
  const svc = fakeSvc([{ id: 'a', name: 'A', schedule: 'daily 9:00 AM', verdict: null }]);
  svc.isRunning = () => true;
  const sched = createCouncilScheduler(svc, {
    cronFactory: (expr, fn) => { made.push({ expr, fn }); return { stop() {} }; },
  });
  sched.refresh();
  await made[0].fn();
  assert.deepEqual(svc.calls.started, []);
});

test('refresh stops and replaces previous jobs', () => {
  let stops = 0;
  const svc = fakeSvc([{ id: 'a', name: 'A', schedule: 'daily 9:00 AM', verdict: null }]);
  const sched = createCouncilScheduler(svc, {
    cronFactory: () => ({ stop() { stops++; } }),
  });
  sched.refresh();
  sched.refresh();
  assert.equal(stops, 1);
});
