/**
 * The `workspace-activity` snapshot: which workspaces have something working.
 *
 * The clause that matters most is the UNION. Chat-agent turns and delegated
 * threads are tracked in different places (WorkspaceBusyRegistry vs
 * ThreadManager), because the registry was built to stop a squash-merge landing
 * on half-written files and only WorkspaceAgentManager feeds it. A snapshot that
 * asked only the registry would report a workspace running three worktree
 * threads as idle -- which is precisely the badge being wrong when it matters.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeWorkspaceActivity } from '../scripts/dashboard/server/lib/workspace-activity.js';

const wsManager = { list: () => [{ id: 'ws-a' }, { id: 'ws-b' }, { id: 'ws-c' }] };

function deps({ turns = [], merges = [], threads = {} } = {}) {
  return {
    wsManager,
    busyRegistry: {
      isTurnActive: (id) => turns.includes(id),
      isMerging: (id) => merges.includes(id),
    },
    threadManager: { workingThreadCounts: () => new Map(Object.entries(threads)) },
  };
}

test('a quiet system reports nothing at all', () => {
  assert.deepEqual(computeWorkspaceActivity(deps()), {});
});

test('a live chat turn marks only its own workspace', () => {
  assert.deepEqual(computeWorkspaceActivity(deps({ turns: ['ws-b'] })), {
    'ws-b': { agent: true, threads: 0, merging: false },
  });
});

test('working threads count even with no chat turn -- the union is the point', () => {
  // Ask only the busy registry and this workspace reads as idle.
  assert.deepEqual(computeWorkspaceActivity(deps({ threads: { 'ws-a': 3 } })), {
    'ws-a': { agent: false, threads: 3, merging: false },
  });
});

test('a merge marks the workspace busy too', () => {
  assert.deepEqual(computeWorkspaceActivity(deps({ merges: ['ws-c'] })), {
    'ws-c': { agent: false, threads: 0, merging: true },
  });
});

test('both signals on one workspace are reported together, not collapsed', () => {
  assert.deepEqual(computeWorkspaceActivity(deps({ turns: ['ws-a'], threads: { 'ws-a': 2 } })), {
    'ws-a': { agent: true, threads: 2, merging: false },
  });
});

test('several workspaces are reported at once (they run concurrently)', () => {
  const got = computeWorkspaceActivity(deps({ turns: ['ws-a'], threads: { 'ws-b': 1 } }));
  assert.deepEqual(Object.keys(got).sort(), ['ws-a', 'ws-b']);
});

test('an idle workspace is ABSENT, which is what clears its badge', () => {
  const got = computeWorkspaceActivity(deps({ turns: ['ws-a'] }));
  assert.equal('ws-b' in got, false);
  assert.equal('ws-c' in got, false);
});

test('activity for an unregistered workspace is not reported', () => {
  // The registry accumulates an entry for any id it has ever seen, including
  // deleted workspaces; the page only knows the ones wsManager lists.
  const got = computeWorkspaceActivity(deps({ turns: ['ws-deleted'] }));
  assert.deepEqual(got, {});
});

test('a missing threadManager degrades to chat-agent activity only', () => {
  const d = deps({ turns: ['ws-a'] });
  d.threadManager = null;
  assert.deepEqual(computeWorkspaceActivity(d), {
    'ws-a': { agent: true, threads: 0, merging: false },
  });
});
