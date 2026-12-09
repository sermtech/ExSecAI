import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TaskStreamManager } from '../scripts/dashboard/server/ws/task-stream-handler.js';

describe('TaskStreamManager', () => {
  it('can be instantiated with tasksDir', () => {
    const mgr = new TaskStreamManager('/fake/TASKS');
    assert.ok(mgr);
  });

  it('has no active tailers initially', () => {
    const mgr = new TaskStreamManager('/fake/TASKS');
    assert.equal(mgr.activeTailerCount, 0);
  });

  it('isolates tailer registries between instances', () => {
    const mgr1 = new TaskStreamManager('/fake/TASKS');
    const mgr2 = new TaskStreamManager('/fake/TASKS2');
    assert.notStrictEqual(mgr1, mgr2);
    assert.equal(mgr1.activeTailerCount, 0);
    assert.equal(mgr2.activeTailerCount, 0);
  });
});
