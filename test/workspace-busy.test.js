import { test } from 'node:test';
import assert from 'node:assert';
import { WorkspaceBusyRegistry } from '../scripts/dashboard/server/lib/workspace-busy.js';

test('fresh workspace is neither merging nor turn-active', () => {
  const reg = new WorkspaceBusyRegistry();
  assert.equal(reg.isMerging('ws1'), false);
  assert.equal(reg.isTurnActive('ws1'), false);
});

test('beginMerge/endMerge toggle merging and balance via a counter', () => {
  const reg = new WorkspaceBusyRegistry();
  reg.beginMerge('ws1');
  assert.equal(reg.isMerging('ws1'), true);
  reg.beginMerge('ws1'); // re-entrant
  reg.endMerge('ws1');
  assert.equal(reg.isMerging('ws1'), true, 'still merging until both end');
  reg.endMerge('ws1');
  assert.equal(reg.isMerging('ws1'), false);
});

test('endMerge below zero is a no-op (never goes negative)', () => {
  const reg = new WorkspaceBusyRegistry();
  reg.endMerge('ws1');
  assert.equal(reg.isMerging('ws1'), false);
});

test('beginTurn/endTurn toggle turn-active', () => {
  const reg = new WorkspaceBusyRegistry();
  reg.beginTurn('ws1');
  assert.equal(reg.isTurnActive('ws1'), true);
  reg.endTurn('ws1');
  assert.equal(reg.isTurnActive('ws1'), false);
});

test('onChange fires on merge + turn transitions with a snapshot, and unsubscribes', () => {
  const reg = new WorkspaceBusyRegistry();
  const seen = [];
  const unsub = reg.onChange((wsId, state) => seen.push({ wsId, ...state }));
  reg.beginMerge('ws1');
  reg.beginTurn('ws1');
  reg.endTurn('ws1');
  reg.endMerge('ws1');
  assert.deepEqual(seen[0], { wsId: 'ws1', merging: true, turnActive: false });
  assert.deepEqual(seen[seen.length - 1], { wsId: 'ws1', merging: false, turnActive: false });
  unsub();
  reg.beginMerge('ws1');
  assert.equal(seen.length, 4, 'no events after unsubscribe');
});

test('waitForAgentIdle resolves immediately when no turn is active', async () => {
  const reg = new WorkspaceBusyRegistry();
  const ok = await reg.waitForAgentIdle('ws1', 1000);
  assert.equal(ok, true);
});

test('waitForAgentIdle resolves true when the in-flight turn ends', async () => {
  const reg = new WorkspaceBusyRegistry();
  reg.beginTurn('ws1');
  const p = reg.waitForAgentIdle('ws1', 1000);
  setTimeout(() => reg.endTurn('ws1'), 10);
  const ok = await p;
  assert.equal(ok, true);
});

test('waitForAgentIdle resolves false on timeout when the turn never ends', async () => {
  const reg = new WorkspaceBusyRegistry();
  reg.beginTurn('ws1');
  const ok = await reg.waitForAgentIdle('ws1', 20);
  assert.equal(ok, false);
});

test('a listener that throws does not break coordination', () => {
  const reg = new WorkspaceBusyRegistry();
  reg.onChange(() => { throw new Error('boom'); });
  let second = false;
  reg.onChange(() => { second = true; });
  assert.doesNotThrow(() => reg.beginMerge('ws1'));
  assert.equal(second, true, 'a later listener still runs');
});

test('workspaces are independent', () => {
  const reg = new WorkspaceBusyRegistry();
  reg.beginMerge('ws1');
  assert.equal(reg.isMerging('ws1'), true);
  assert.equal(reg.isMerging('ws2'), false);
});
