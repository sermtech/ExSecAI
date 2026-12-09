import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import { createWorkspaceContext } from '../scripts/dashboard/server/lib/workspace-context.js';

describe('WorkspaceContext', () => {
  // Use path.resolve to get platform-correct expected paths
  const root = path.resolve('/fake/root');

  it('resolves all standard directories from projectRoot', () => {
    const ctx = createWorkspaceContext('/fake/root');
    assert.equal(ctx.projectRoot, root);
    assert.equal(ctx.tasksDir, path.join(root, 'TASKS'));
    assert.equal(ctx.memoryDir, path.join(root, 'MEMORY'));
    assert.equal(ctx.agentsDir, path.join(root, 'AGENTS'));
    assert.equal(ctx.configDir, path.join(root, 'CONFIG'));
    assert.deepEqual(ctx.skillsDirs, [
      path.join(root, '.pi', 'skills'),
      path.join(root, '.claude', 'skills'),
    ]);
    assert.equal(ctx.workspaceId, 'default');
  });

  it('accepts custom workspaceId', () => {
    const ctx = createWorkspaceContext('/fake/root', { workspaceId: 'tenant-abc' });
    assert.equal(ctx.workspaceId, 'tenant-abc');
  });

  it('freezes the context object', () => {
    const ctx = createWorkspaceContext('/fake/root');
    assert.throws(() => { ctx.projectRoot = '/other'; }, TypeError);
  });
});

describe('DataContext (code/data split)', () => {
  it('context exposes every data dir and codeRoot', () => {
    const ctx = createWorkspaceContext('C:/data', { codeRoot: 'C:/code' });
    assert.equal(ctx.projectRoot, path.resolve('C:/data')); // legacy alias, kept
    assert.equal(ctx.dataRoot, path.resolve('C:/data'));
    assert.equal(ctx.codeRoot, path.resolve('C:/code'));
    for (const [k, dir] of Object.entries({
      tasksDir: 'TASKS', memoryDir: 'MEMORY', agentsDir: 'AGENTS', configDir: 'CONFIG',
      chatSessionsDir: 'CHAT-SESSIONS', liveAssistDir: 'LIVE-ASSIST-SESSIONS',
      ralphDir: 'RALPH', downloadsDir: 'DOWNLOADS', councilsDir: 'COUNCILS', roomsDir: 'ROOMS',
      uploadsDir: 'UPLOADS', workflowsDir: 'WORKFLOWS', workspacesDir: 'workspaces',
    })) {
      assert.equal(ctx[k], path.join(path.resolve('C:/data'), dir), k);
    }
    // templates ship with code, not data
    assert.equal(ctx.tasksExamplesDir, path.join(path.resolve('C:/code'), 'TASKS-EXAMPLES'));
    // skills are code, anchored on codeRoot
    assert.deepEqual(ctx.skillsDirs, [
      path.join(path.resolve('C:/code'), '.pi', 'skills'),
      path.join(path.resolve('C:/code'), '.claude', 'skills'),
    ]);
    assert.ok(Object.isFrozen(ctx));
  });

  it('codeRoot defaults to dataRoot (single-root legacy mode)', () => {
    const ctx = createWorkspaceContext('C:/both');
    assert.equal(ctx.codeRoot, path.resolve('C:/both'));
    assert.equal(ctx.dataRoot, path.resolve('C:/both'));
  });
});
