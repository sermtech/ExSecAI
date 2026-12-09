import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ProcessManager } from '../scripts/dashboard/server/lib/process-registry.js';

describe('ProcessManager', () => {
  it('registers and retrieves a process', () => {
    const pm = new ProcessManager();
    const fakeChild = { pid: 123, kill: () => {}, on: () => {} };
    pm.register('Work/my-task.md', fakeChild);
    assert.ok(pm.has('Work/my-task.md'));
  });

  it('returns false for unregistered process', () => {
    const pm = new ProcessManager();
    assert.equal(pm.has('nonexistent'), false);
  });

  it('kills and removes a process', () => {
    const pm = new ProcessManager();
    let killed = false;
    const fakeChild = { pid: 456, kill: () => { killed = true; }, on: () => {} };
    pm.register('task', fakeChild);
    pm.kill('task');
    assert.equal(killed, true);
    assert.equal(pm.has('task'), false);
  });

  it('lists all registered process names', () => {
    const pm = new ProcessManager();
    pm.register('a', { pid: 1, kill() {}, on() {} });
    pm.register('b', { pid: 2, kill() {}, on() {} });
    assert.deepEqual(pm.getAllNames().sort(), ['a', 'b']);
  });

  it('isolates instances from each other', () => {
    const pm1 = new ProcessManager();
    const pm2 = new ProcessManager();
    pm1.register('task', { pid: 1, kill() {}, on() {} });
    assert.equal(pm2.has('task'), false);
  });
});
