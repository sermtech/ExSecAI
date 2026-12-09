/**
 * ONE LIVE RUNTIME PER CHAT (plan 2026-09-27-project-chat-panel.md, Task 1.1).
 *
 * The manager used to key its live entry by workspace, so opening, resetting
 * or switching the backend of one chat disposed the other -- killing a turn
 * that was still running. These pin the per-chat keying: several chats of ONE
 * workspace run side by side, each with its own backend, turn bit, queue and
 * subscribers.
 *
 * The backend here is makeFakeBackend with a script that emits NOTHING, so a
 * turn stays open until the test finishes it through `finish(text)` -- the
 * "still streaming" state that the old keying destroyed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { makeFakeBackend } from '../scripts/core/agent-backend.js';
import { WorkspaceAgentManager } from '../scripts/dashboard/server/lib/workspace-agent-manager.js';
import { readAgentEvents } from '../scripts/dashboard/server/lib/agent-store.js';

/**
 * Deps whose backends never end a turn by themselves. Each built backend is
 * recorded with the chat it serves, whether dispose/abort were called, and a
 * `finish(text)` that emits turn_end then agent_end, as both real backends do.
 */
function makeDeps() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-agent-par-'));
  const built = [];
  const backendFactory = (workspace, chat) => {
    const fake = makeFakeBackend({ script: () => [] });
    const handlers = new Set();
    const rec = { chatId: chat.id, fake, disposed: false, abortCalls: 0 };
    const origSubscribe = fake.subscribe.bind(fake);
    fake.subscribe = (h) => { handlers.add(h); const off = origSubscribe(h); return () => { handlers.delete(h); off(); }; };
    const origDispose = fake.dispose.bind(fake);
    fake.dispose = async () => { rec.disposed = true; return origDispose(); };
    const origAbort = fake.abort.bind(fake);
    fake.abort = () => { rec.abortCalls++; return origAbort(); };
    rec.emit = (event) => { for (const h of handlers) h(event); };
    rec.finish = (text) => { rec.emit({ type: 'turn_end', text }); rec.emit({ type: 'agent_end' }); };
    built.push(rec);
    return fake;
  };
  return {
    dir,
    built,
    deps: {
      backendFactory,
      wsManager: { get(id) { return { id, directory: dir }; } },
      projectRoot: dir, // the ledger lands in a temp root, never the repo
      threadManager: { async delegate() { return { id: 'th-x' }; } },
      memorySearch: async () => [],
      computeChanges: () => ({ base: null, files: [] }),
    },
  };
}

/** Create two chats in workspace ws1 and build both entries. */
async function twoChats(mgr) {
  const a = await mgr.createChat('ws1', { backend: 'pi' });
  const b = await mgr.createChat('ws1', { backend: 'pi' });
  await mgr.getOrCreateAgent('ws1', a.id);
  await mgr.getOrCreateAgent('ws1', b.id);
  return { A: a.id, B: b.id };
}

const recOf = (built, chatId) => built.filter((r) => r.chatId === chatId).at(-1);

/** Wait for a turn started off the queue: it reads MEMORY.md from disk before the backend. */
async function until(done, ms = 2000) {
  const end = Date.now() + ms;
  while (!done() && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
}

test('two chats in one workspace both receive their prompt and neither is disposed', async () => {
  const { deps, built } = makeDeps();
  const mgr = new WorkspaceAgentManager(deps);
  const { A, B } = await twoChats(mgr);

  await mgr.prompt('ws1', A, { text: 'to A' });
  await mgr.prompt('ws1', B, { text: 'to B' });

  const a = recOf(built, A);
  const b = recOf(built, B);
  assert.notEqual(a, b, 'each chat has its own backend');
  assert.deepEqual(a.fake.prompts.map((p) => p.text.endsWith('to A')), [true]);
  assert.deepEqual(b.fake.prompts.map((p) => p.text.endsWith('to B')), [true]);
  assert.equal(a.disposed, false);
  assert.equal(b.disposed, false);
  assert.equal(mgr.live.size, 2, 'both entries live at once');
});

test('openChat(B) while A streams leaves A running, and A\'s turn_end persists to A', async () => {
  const { deps, built, dir } = makeDeps();
  const mgr = new WorkspaceAgentManager(deps);
  const a = await mgr.createChat('ws1', { backend: 'pi' });
  const b = await mgr.createChat('ws1', { backend: 'pi' });
  await mgr.prompt('ws1', a.id, { text: 'long one' });
  assert.equal(mgr.isTurnActive('ws1', a.id), true, 'A is mid-turn');

  await mgr.openChat('ws1', b.id);

  const recA = recOf(built, a.id);
  assert.equal(recA.abortCalls, 0, 'opening B must not abort A');
  assert.equal(recA.disposed, false, 'opening B must not dispose A');
  recA.finish('A done');
  const aEvents = readAgentEvents(dir, a.id);
  assert.ok(aEvents.some((e) => e.type === 'assistant_message' && e.text === 'A done'),
    'A\'s answer is persisted to A\'s events.jsonl');
  assert.ok(!readAgentEvents(dir, b.id).some((e) => e.type === 'assistant_message'),
    'and not to B');
  assert.equal(mgr.isTurnActive('ws1', a.id), false, 'A\'s turn released by its own turn_end');
});

test('a chat subscriber sees only its chat; a * subscriber sees both, tagged with chatId', async () => {
  const { deps, built } = makeDeps();
  const mgr = new WorkspaceAgentManager(deps);
  const { A, B } = await twoChats(mgr);
  const onlyA = [];
  const all = [];
  mgr.subscribe('ws1', A, (e) => onlyA.push(e));
  mgr.subscribe('ws1', '*', (e) => all.push(e));

  await mgr.prompt('ws1', A, { text: 'a' });
  await mgr.prompt('ws1', B, { text: 'b' });
  recOf(built, A).emit({ type: 'text_delta', delta: 'from-A' });
  recOf(built, B).emit({ type: 'text_delta', delta: 'from-B' });

  assert.deepEqual(onlyA.filter((e) => e.type === 'text_delta').map((e) => e.delta), ['from-A']);
  assert.ok(onlyA.every((e) => e.chatId === A), 'every event to an A subscriber is A\'s');
  const deltas = all.filter((e) => e.type === 'text_delta').map((e) => [e.delta, e.chatId]);
  assert.deepEqual(deltas, [['from-A', A], ['from-B', B]]);
});

test('the chatId stamp is a copy: the backend\'s own event object is not mutated', async () => {
  const { deps, built } = makeDeps();
  const mgr = new WorkspaceAgentManager(deps);
  const { A } = await twoChats(mgr);
  const seen = [];
  mgr.subscribe('ws1', A, (e) => seen.push(e));
  const original = { type: 'text_delta', delta: 'x' };
  recOf(built, A).emit(original);
  assert.equal(seen[0].chatId, A);
  assert.equal('chatId' in original, false);
});

test('a subscriber survives a rebuild of its own chat (rewind)', async () => {
  const { deps, built } = makeDeps();
  const mgr = new WorkspaceAgentManager(deps);
  const a = await mgr.createChat('ws1', { backend: 'pi' });
  const seen = [];
  mgr.subscribe('ws1', a.id, (e) => seen.push(e.type));
  await mgr.prompt('ws1', a.id, { text: 'one', messageId: 'am-1' });
  recOf(built, a.id).finish('re:one');
  await mgr.rewind('ws1', a.id, 'am-1');
  seen.length = 0;
  await mgr.prompt('ws1', a.id, { text: 'again' });
  recOf(built, a.id).finish('re:again');
  assert.ok(seen.includes('turn_end'), 'events from the rebuilt entry reach the original subscriber');
});

test('deleteChat(A) disposes A only; B\'s entry is untouched', async () => {
  const { deps, built } = makeDeps();
  const mgr = new WorkspaceAgentManager(deps);
  const { A, B } = await twoChats(mgr);
  const entryB = mgr.live.get(`ws1/${B}`);

  const res = await mgr.deleteChat('ws1', A);

  assert.equal(res.removed, true);
  assert.equal(recOf(built, A).disposed, true, 'A disposed');
  assert.equal(recOf(built, B).disposed, false, 'B not disposed');
  assert.equal(mgr.live.get(`ws1/${B}`), entryB, 'B\'s entry is the same object');
  assert.equal(mgr.live.has(`ws1/${A}`), false);
});

test('deleteChat of a chat mid-turn releases that chat\'s turn bit', async () => {
  const { deps } = makeDeps();
  const mgr = new WorkspaceAgentManager(deps);
  const { A } = await twoChats(mgr);
  await mgr.prompt('ws1', A, { text: 'running' });
  assert.equal(mgr.isTurnActive('ws1', A), true);
  await mgr.deleteChat('ws1', A);
  assert.equal(mgr.isTurnActive('ws1'), false, 'a deleted chat cannot leave the workspace reading busy');
});

test('isTurnActive(ws) is true while ANY chat runs; isTurnActive(ws, B) false while only A runs', async () => {
  const { deps, built } = makeDeps();
  const mgr = new WorkspaceAgentManager(deps);
  const { A, B } = await twoChats(mgr);
  assert.equal(mgr.isTurnActive('ws1'), false, 'idle before any prompt');

  await mgr.prompt('ws1', A, { text: 'a' });

  assert.equal(mgr.isTurnActive('ws1'), true, 'the workspace is busy while A runs');
  assert.equal(mgr.isTurnActive('ws1', A), true);
  assert.equal(mgr.isTurnActive('ws1', B), false, 'B is idle while only A runs');
  assert.equal(mgr.isTurnActive('ws2'), false, 'another workspace is unaffected');

  recOf(built, A).finish('done');
  assert.equal(mgr.isTurnActive('ws1'), false, 'idle again once A ends');
});

test('abort(ws, A) releases A\'s turn bit even with no terminal event, and leaves B running', async () => {
  const { deps, built } = makeDeps();
  const mgr = new WorkspaceAgentManager(deps);
  const { A, B } = await twoChats(mgr);
  await mgr.prompt('ws1', A, { text: 'a' });
  await mgr.prompt('ws1', B, { text: 'b' });

  mgr.abort('ws1', A);

  assert.equal(recOf(built, A).abortCalls, 1);
  assert.equal(recOf(built, B).abortCalls, 0, 'aborting A must not abort B');
  assert.equal(mgr.isTurnActive('ws1', A), false, 'abort releases A');
  assert.equal(mgr.isTurnActive('ws1', B), true, 'B still running');
  assert.equal(mgr.isTurnActive('ws1'), true);
});

test('createChat builds nothing and disposes nothing', async () => {
  const { deps, built } = makeDeps();
  const mgr = new WorkspaceAgentManager(deps);
  const { A } = await twoChats(mgr);
  const before = built.length;
  const c = await mgr.createChat('ws1', { backend: 'claude-code' });
  assert.equal(c.backend, 'claude-code');
  assert.equal(built.length, before, 'no backend built for the new chat');
  assert.equal(recOf(built, A).disposed, false);
  await assert.rejects(() => mgr.createChat('ws1', { backend: 'bogus' }), /Invalid backend/);
});

test('fork keeps the source chat live and running', async () => {
  const { deps, built } = makeDeps();
  const mgr = new WorkspaceAgentManager(deps);
  const a = await mgr.createChat('ws1', { backend: 'pi' });
  await mgr.prompt('ws1', a.id, { text: 'one', messageId: 'am-1' });
  recOf(built, a.id).finish('re:one');
  await mgr.prompt('ws1', a.id, { text: 'two' });   // left running

  const { forkChatId } = await mgr.fork('ws1', a.id, 'am-1');

  assert.notEqual(forkChatId, a.id);
  assert.equal(recOf(built, a.id).disposed, false, 'the source is not disposed');
  assert.equal(recOf(built, a.id).abortCalls, 0, 'nor aborted');
  assert.equal(mgr.isTurnActive('ws1', a.id), true, 'its turn is still running');
  assert.ok(mgr.live.has(`ws1/${forkChatId}`), 'the fork has its own live entry');
});

test('the merge queue holds each chat\'s prompt and drains every chat when the merge clears', async () => {
  const { WorkspaceBusyRegistry } = await import('../scripts/dashboard/server/lib/workspace-busy.js');
  const { deps, built } = makeDeps();
  const busyRegistry = new WorkspaceBusyRegistry();
  const mgr = new WorkspaceAgentManager({ ...deps, busyRegistry });
  const { A, B } = await twoChats(mgr);

  busyRegistry.beginMerge('ws1');
  await mgr.prompt('ws1', A, { text: 'held A' });
  await mgr.prompt('ws1', B, { text: 'held B' });
  assert.equal(recOf(built, A).fake.prompts.length, 0);
  assert.equal(recOf(built, B).fake.prompts.length, 0);

  busyRegistry.endMerge('ws1');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(recOf(built, A).fake.prompts.length, 1, 'A drained');
  assert.equal(recOf(built, B).fake.prompts.length, 1, 'B drained');
  assert.equal(busyRegistry.isTurnActive('ws1'), true, 'the registry counts both turns');
  recOf(built, A).finish('a');
  assert.equal(busyRegistry.isTurnActive('ws1'), true, 'still busy while B runs');
  recOf(built, B).finish('b');
  assert.equal(busyRegistry.isTurnActive('ws1'), false);
});

test('workspace_busy reaches chat and * subscribers alike', async () => {
  const { WorkspaceBusyRegistry } = await import('../scripts/dashboard/server/lib/workspace-busy.js');
  const { deps } = makeDeps();
  const busyRegistry = new WorkspaceBusyRegistry();
  const mgr = new WorkspaceAgentManager({ ...deps, busyRegistry });
  const { A } = await twoChats(mgr);
  const chatSeen = [];
  const allSeen = [];
  mgr.subscribe('ws1', A, (e) => { if (e.type === 'workspace_busy') chatSeen.push(e.merging); });
  mgr.subscribe('ws1', '*', (e) => { if (e.type === 'workspace_busy') allSeen.push(e.merging); });
  busyRegistry.beginMerge('ws1');
  busyRegistry.endMerge('ws1');
  assert.deepEqual(chatSeen, [true, false]);
  assert.deepEqual(allSeen, [true, false]);
});

// --- Task 1.2: the parallel-chat cap and idle eviction ----------------------
// `max_parallel_chats` counts RUNNING turns across EVERY workspace and is read
// per call (like max_parallel_threads), so the tests hand in a mutable settings
// object through the readSettings seam.

function capManager(settings) {
  const { deps, built, dir } = makeDeps();
  const mgr = new WorkspaceAgentManager({ ...deps, readSettings: () => settings });
  return { mgr, built, dir };
}

test('cap 1: a second chat\'s prompt is QUEUED and runs after the first turn_end', async () => {
  const { mgr, built } = capManager({ max_parallel_chats: 1 });
  const { A, B } = await twoChats(mgr);
  await mgr.prompt('ws1', A, { text: 'a' });
  await mgr.prompt('ws1', B, { text: 'b' });

  assert.equal(recOf(built, B).fake.prompts.length, 0, 'B is held by the cap');
  assert.equal(mgr.isTurnActive('ws1', B), false, 'a queued chat is not running');
  assert.equal(mgr.getActivity('ws1', B).state, 'queued');

  recOf(built, A).finish('a done');
  await until(() => recOf(built, B).fake.prompts.length === 1);
  assert.equal(recOf(built, B).fake.prompts.length, 1, 'B ran once A ended');
  assert.equal(mgr.isTurnActive('ws1', B), true);
});

test('the cap is re-read on every call (no restart)', async () => {
  const settings = { max_parallel_chats: 1 };
  const { mgr, built } = capManager(settings);
  const { A, B } = await twoChats(mgr);
  await mgr.prompt('ws1', A, { text: 'a' });
  await mgr.prompt('ws1', B, { text: 'b' });
  assert.equal(recOf(built, B).fake.prompts.length, 0, 'queued at cap 1');

  settings.max_parallel_chats = 3;
  const c = await mgr.createChat('ws1', { backend: 'pi' });
  await mgr.prompt('ws1', c.id, { text: 'c' });
  assert.equal(mgr.isTurnActive('ws1', c.id), true, 'the raised cap applies to the very next prompt');
});

test('the cap counts turns across ALL workspaces, and the OLDEST queued chat anywhere drains first', async () => {
  const { mgr, built } = capManager({ max_parallel_chats: 1 });
  const a = await mgr.createChat('ws1', { backend: 'pi' });
  const b = await mgr.createChat('ws2', { backend: 'pi' });
  const c = await mgr.createChat('ws1', { backend: 'pi' });
  await mgr.prompt('ws1', a.id, { text: 'a' });
  await mgr.prompt('ws2', b.id, { text: 'b' });   // queued first, other workspace
  await mgr.prompt('ws1', c.id, { text: 'c' });   // queued second
  assert.equal(mgr.isTurnActive('ws2'), false, 'ws2 is held by a turn in ws1');

  recOf(built, a.id).finish('done');
  await new Promise((r) => setImmediate(r));
  assert.equal(mgr.isTurnActive('ws2', b.id), true, 'the oldest queued chat started');
  assert.equal(mgr.isTurnActive('ws1', c.id), false, 'the younger one still waits');
  assert.equal(mgr.getActivity('ws1', c.id).state, 'queued');
});

test('eviction disposes idle entries LRU and never a running or queued one', async () => {
  const { mgr, built } = capManager({ max_parallel_chats: 1 }); // evict above 2 live entries
  const { A, B } = await twoChats(mgr);
  await mgr.prompt('ws1', A, { text: 'a' });   // running
  await mgr.prompt('ws1', B, { text: 'b' });   // queued, entry live
  const c = await mgr.createChat('ws1', { backend: 'pi' });
  const d = await mgr.createChat('ws1', { backend: 'pi' });
  await mgr.openChat('ws1', c.id);
  await mgr.openChat('ws1', d.id);

  assert.equal(recOf(built, A).disposed, false, 'running entry kept');
  assert.equal(recOf(built, B).disposed, false, 'queued entry kept');
  assert.equal(mgr.live.has(`ws1/${A}`), true);
  assert.equal(mgr.live.has(`ws1/${B}`), true);
  assert.equal(recOf(built, c.id).disposed, true, 'the least recently used idle entry went');
  assert.equal(mgr.live.has(`ws1/${d.id}`), true, 'the entry just opened is never the victim');
});

test('eviction picks the LEAST recently used idle entry', async () => {
  const { mgr, built } = capManager({ max_parallel_chats: 1 });
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push((await mgr.createChat('ws1', { backend: 'pi' })).id);
  const [c, d, e] = ids;
  await mgr.openChat('ws1', c);
  await new Promise((r) => setTimeout(r, 5));
  await mgr.openChat('ws1', d);
  await new Promise((r) => setTimeout(r, 5));
  await mgr.openChat('ws1', c);              // touch c: d is now the oldest
  await new Promise((r) => setTimeout(r, 5));
  await mgr.openChat('ws1', e);              // 3 live > 2
  assert.equal(recOf(built, d).disposed, true, 'd was least recently used');
  assert.equal(recOf(built, c).disposed, false, 'c was touched');
  assert.equal(mgr.live.size, 2);
});

test('an evicted chat re-seeds from disk on the next open', async () => {
  const { mgr, built } = capManager({ max_parallel_chats: 1 });
  const c = await mgr.createChat('ws1', { backend: 'pi' });
  await mgr.prompt('ws1', c.id, { text: 'remember me' });
  recOf(built, c.id).finish('ok');
  for (let i = 0; i < 3; i++) {
    const x = await mgr.createChat('ws1', { backend: 'pi' });
    await new Promise((r) => setTimeout(r, 2));
    await mgr.openChat('ws1', x.id);
  }
  assert.equal(mgr.live.has(`ws1/${c.id}`), false, 'c was evicted');
  const entry = await mgr.openChat('ws1', c.id);
  assert.deepEqual(entry.backend.getMessageHistory().map((m) => m.content), ['remember me', 'ok']);
});

// --- The in-flight turn's streamed text survives a socket (re)attaching ---------
// The chat panel mounts ONLY the active tab's view, so switching back to a chat
// whose turn is still running opens a fresh socket. Text deltas are ephemeral;
// without this the returning view rendered nothing until the NEXT delta, and a
// long answer's first half was simply gone from the screen.

test('getStreamText holds the current turn\'s deltas per chat and resets on turn_end', async () => {
  const { deps, built } = makeDeps();
  const mgr = new WorkspaceAgentManager(deps);
  const { A, B } = await twoChats(mgr);
  await mgr.prompt('ws1', A, { text: 'to A' });
  await mgr.prompt('ws1', B, { text: 'to B' });
  recOf(built, A).emit({ type: 'text_delta', delta: 'Hel' });
  recOf(built, A).emit({ type: 'text_delta', delta: 'lo' });
  recOf(built, B).emit({ type: 'text_delta', delta: 'other' });

  assert.equal(mgr.getStreamText('ws1', A), 'Hello');
  assert.equal(mgr.getStreamText('ws1', B), 'other', 'kept per chat, not per workspace');

  recOf(built, A).finish('Hello');
  assert.equal(mgr.getStreamText('ws1', A), '', 'a finished turn leaves nothing to seed');
  assert.equal(mgr.getStreamText('ws1', B), 'other');
});

test('getStreamText resets on a terminal error and on abort', async () => {
  const { deps, built } = makeDeps();
  const mgr = new WorkspaceAgentManager(deps);
  const { A, B } = await twoChats(mgr);
  await mgr.prompt('ws1', A, { text: 'a' });
  await mgr.prompt('ws1', B, { text: 'b' });
  recOf(built, A).emit({ type: 'text_delta', delta: 'partial' });
  recOf(built, B).emit({ type: 'text_delta', delta: 'partial' });
  recOf(built, A).emit({ type: 'error', error: 'boom' });
  mgr.abort('ws1', B);
  assert.equal(mgr.getStreamText('ws1', A), '');
  assert.equal(mgr.getStreamText('ws1', B), '');
});

test('getStreamText is empty for a chat with no live entry', async () => {
  const { deps } = makeDeps();
  const mgr = new WorkspaceAgentManager(deps);
  const c = await mgr.createChat('ws1', { backend: 'pi' });
  assert.equal(mgr.getStreamText('ws1', c.id), '');
});
