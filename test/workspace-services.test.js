import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspaceServices } from '../scripts/dashboard/server/lib/workspace-services.js';

describe('WorkspaceServices', () => {
  it('creates all services from a project root', () => {
    const svc = createWorkspaceServices('/fake/root');
    assert.ok(svc.ctx);
    assert.equal(svc.ctx.workspaceId, 'default');
    assert.ok(svc.processes);
    assert.equal(typeof svc.processes.register, 'function');
  });

  it('isolates services between workspaces', () => {
    const svc1 = createWorkspaceServices('/fake/root1');
    const svc2 = createWorkspaceServices('/fake/root2');
    svc1.processes.register('task', { pid: 1, kill() {}, on() {} });
    assert.equal(svc2.processes.has('task'), false);
  });

  it('freezes the container object', () => {
    const svc = createWorkspaceServices('/fake/root');
    assert.throws(() => { svc.ctx = null; }, TypeError);
  });
});
