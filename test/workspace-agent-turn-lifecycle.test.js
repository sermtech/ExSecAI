/**
 * Turn lifecycle defects found by an independent review of the per-chat
 * WorkspaceAgentManager (2026-09-27). One test group per defect; each was
 * written RED before its fix.
 *
 *  1. _drainQueue looped forever on two held prompts of one chat.
 *  2. A throw inside _beginTurn latched the turn bit (a global cap slot).
 *  3. A Pi turn ended at its FIRST turn_end (Pi emits one per model call).
 *  4. Stop during turn preparation did not stop the turn.
 *  5. A second prompt to a running Claude chat freed the first turn's bit.
 *  6. rewind could orphan a second backend built concurrently.
 *
 * Backends are hand-driven fakes: `emit(event)` pushes an event to the manager
 * exactly as a real backend would, so a turn is open until the test ends it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { makeFakeBackend } from '../scripts/core/agent-backend.js';
import { WorkspaceAgentManager } from '../scripts/dashboard/server/lib/workspace-agent-manager.js';
import { WorkspaceBusyRegistry } from '../scripts/dashboard/server/lib/workspace-busy.js';
import { MemoryCallTimeoutError, MemoryHostExitedError, MemoryProxyClosedError } from '../scripts/core/memory-index-proxy.js';

const tick = () => new Promise((r) => setImmediate(r));

/** Wait for something to HAPPEN: a queued turn reads MEMORY.md from disk before the backend. */
async function until(done, ms = 2000) {
  const end = Date.now() + ms;
  while (!done() && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
}

/**
 * @param {object} [o]
 * @param {'pi'|'claude-code'} [o.harness] which real backend the fake imitates:
 *   claude refuses a prompt while a turn is in flight (claude-backend.js), pi
 *   accepts it as a follow-up (pi-backend.js streamingBehavior 'followUp').
 */
function setup({ harness = 'pi', settings = { max_parallel_chats: 4 }, busyRegistry, memorySearch, gateBuild } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-turn-'));
  const built = [];
  const workspaces = new Map([['ws1', { id: 'ws1', directory: dir }]]);
  const backendFactory = (w, chat) => {
    const fake = makeFakeBackend({
      name: chat.backend,
      script: () => [],
    });
    const handlers = new Set();
    const rec = { chatId: chat.id, fake, disposed: false, inFlight: false };
    const origSub = fake.subscribe.bind(fake);
    fake.subscribe = (h) => { handlers.add(h); const off = origSub(h); return () => { handlers.delete(h); off(); }; };
    const origPrompt = fake.prompt.bind(fake);
    fake.prompt = async (input) => {
      if (chat.backend === 'claude-code' && rec.inFlight) {
        throw new Error('A turn is already in progress; abort it before sending another.');
      }
      rec.inFlight = true;
      return origPrompt(input);
    };
    const origGet = fake.getOrCreateSession.bind(fake);
    fake.getOrCreateSession = async () => { if (gateBuild?.gate) await gateBuild.gate; return origGet(); };
    fake.dispose = async () => { rec.disposed = true; };
    rec.emit = (ev) => {
      if (ev.type === 'agent_end' || ev.type === 'error') rec.inFlight = false;
      for (const h of handlers) h(ev);
    };
    rec.finish = (text = 'ok') => { rec.emit({ type: 'turn_end', text }); rec.emit({ type: 'agent_end' }); };
    built.push(rec);
    return fake;
  };
  const mgr = new WorkspaceAgentManager({
    backendFactory,
    wsManager: { get: (id) => workspaces.get(id) || null },
    threadManager: { async delegate() { return {}; } },
    memorySearch: memorySearch || (async () => []),
    computeChanges: () => ({ base: null, files: [] }),
    projectRoot: dir,
    readSettings: () => settings,
    busyRegistry,
  });
  const recOf = (chatId) => built.filter((r) => r.chatId === chatId).at(-1);
  return { mgr, built, recOf, workspaces, dir, harness };
}

// --- 1. drain: two held prompts of ONE chat -------------------------------------

test('1: two held prompts of one chat drain in order, one at a time, without hanging', { timeout: 5000 }, async () => {
  const busyRegistry = new WorkspaceBusyRegistry();
  const { mgr, recOf } = setup({ busyRegistry });
  const a = await mgr.createChat('ws1', { backend: 'pi' });
  busyRegistry.beginMerge('ws1');
  await mgr.prompt('ws1', a.id, { text: 'A1' });
  await mgr.prompt('ws1', a.id, { text: 'A2' });
  busyRegistry.endMerge('ws1');        // the drain that used to spin forever
  await until(() => recOf(a.id).fake.prompts.length >= 1);
  await tick(); await tick();
  const texts = () => recOf(a.id).fake.prompts.map((p) => p.text.split('\n').pop());
  assert.deepEqual(texts(), ['A1'], 'A2 waits for A1 -- one turn at a time');
  recOf(a.id).finish();
  await until(() => recOf(a.id).fake.prompts.length >= 2);
  assert.deepEqual(texts(), ['A1', 'A2'], 'then A2, in order');
});

// --- 2. a throw in turn start must not latch the bit ---------------------------

test('2a: a prompt for an unknown workspace or a malformed chat id takes no turn bit', async () => {
  const { mgr } = setup();
  await assert.rejects(() => mgr.prompt('ws-gone', 'ac-anything', { text: 'x' }), /Unknown workspace/);
  await assert.rejects(() => mgr.prompt('ws1', '../not-a-chat', { text: 'x' }));
  await assert.rejects(() => mgr.prompt('ws1', 'ac-missing-xyz', { text: 'x' }), /Agent chat not found/);
  assert.equal(mgr._turnActive.size, 0, 'no cap slot is held by a turn that never started');
});

test('2b: a held prompt drained after its workspace was deleted takes no bit and reports the error', async () => {
  const { mgr, recOf, workspaces } = setup({ settings: { max_parallel_chats: 1 } });
  workspaces.set('ws2', { id: 'ws2', directory: fs.mkdtempSync(path.join(os.tmpdir(), 'ws-turn2-')) });
  const a = await mgr.createChat('ws1', { backend: 'pi' });
  const b = await mgr.createChat('ws2', { backend: 'pi' });
  const errors = [];
  mgr.subscribe('ws2', b.id, (e) => { if (e.type === 'error') errors.push(e.error); });
  await mgr.prompt('ws1', a.id, { text: 'a' });
  await mgr.prompt('ws2', b.id, { text: 'b' });     // held by the cap
  workspaces.delete('ws2');                          // workspace removed meanwhile
  recOf(a.id).finish();
  await until(() => errors.length > 0);
  assert.equal(mgr._turnActive.size, 0, 'the dead prompt did not take the freed slot');
  assert.match(errors[0] || '', /Unknown workspace/);
});

// --- 3. Pi ends at agent_end, not at the first turn_end -------------------------

test('3: a multi-step Pi turn stays active until agent_end', async () => {
  const { mgr, recOf } = setup({ settings: { max_parallel_chats: 1 } });
  const a = await mgr.createChat('ws1', { backend: 'pi' });
  const b = await mgr.createChat('ws1', { backend: 'pi' });
  await mgr.prompt('ws1', a.id, { text: 'multi-step' });
  const pi = recOf(a.id);
  pi.emit({ type: 'turn_end', text: 'step one' });              // first model call done
  assert.equal(mgr.isTurnActive('ws1', a.id), true, 'still working after the first turn_end');
  await mgr.prompt('ws1', b.id, { text: 'b' });
  assert.equal(mgr.getActivity('ws1', b.id).state, 'queued', 'the cap still counts the Pi turn');
  pi.emit({ type: 'tool_start', stepId: 's1', tool: 'bash' });
  assert.equal(mgr.getActivity('ws1', a.id).lastAction, 'bash', 'later tool activity is seen');
  pi.emit({ type: 'turn_end', text: 'step two' });
  assert.equal(mgr.isTurnActive('ws1', a.id), true);
  pi.emit({ type: 'agent_end' });
  assert.equal(mgr.isTurnActive('ws1', a.id), false, 'agent_end ends it');
  assert.equal(mgr.getActivity('ws1', a.id).state, 'unread');
});

test('3: an error still ends the turn (Claude emits no agent_end after an error)', async () => {
  const { mgr, recOf } = setup();
  const a = await mgr.createChat('ws1', { backend: 'claude-code' });
  await mgr.prompt('ws1', a.id, { text: 'x' });
  recOf(a.id).emit({ type: 'error', error: 'boom' });
  assert.equal(mgr.isTurnActive('ws1', a.id), false);
});

// --- 4. Stop during preparation ------------------------------------------------

test('4: abort while the turn is being prepared stops it before the backend is driven', async () => {
  let release;
  const { mgr, recOf } = setup({
    memorySearch: () => new Promise((r) => { release = () => r([]); }),
  });
  const a = await mgr.createChat('ws1', { backend: 'pi' });
  await mgr.setContextLevel('ws1', a.id, 'standard');   // makes the prefix await memorySearch
  const p = mgr.prompt('ws1', a.id, { text: 'slow' });
  await new Promise((r) => setTimeout(r, 10));           // parked in the context prefix
  mgr.abort('ws1', a.id);
  assert.equal(mgr.isTurnActive('ws1', a.id), false);
  release();
  await p;
  assert.equal(recOf(a.id).fake.prompts.length, 0, 'the stopped turn never reached the backend');
  assert.equal(mgr.isTurnActive('ws1', a.id), false, 'and did not re-take the bit');
});

test('4: a stale prepared turn does not end a NEWER turn of the same chat', async () => {
  let release;
  let calls = 0;
  const { mgr, recOf } = setup({
    memorySearch: () => (++calls === 1 ? new Promise((r) => { release = () => r([]); }) : Promise.resolve([])),
  });
  const a = await mgr.createChat('ws1', { backend: 'claude-code' });
  await mgr.setContextLevel('ws1', a.id, 'standard');
  const stale = mgr.prompt('ws1', a.id, { text: 'first' });
  await new Promise((r) => setTimeout(r, 10));
  mgr.abort('ws1', a.id);
  await mgr.prompt('ws1', a.id, { text: 'second' });     // a new turn is now running
  release();
  await stale;
  assert.equal(mgr.isTurnActive('ws1', a.id), true, 'the new turn is still running');
  assert.deepEqual(recOf(a.id).fake.prompts.map((p) => p.text.split('\n').pop()), ['second']);
});

// --- 5. second prompt to a running chat -----------------------------------------

test('5: a second prompt to a RUNNING claude chat is queued, and the running turn keeps its bit', async () => {
  const { mgr, recOf } = setup();
  const a = await mgr.createChat('ws1', { backend: 'claude-code' });
  await mgr.prompt('ws1', a.id, { text: 'one' });
  await mgr.prompt('ws1', a.id, { text: 'two' });            // used to throw and free the bit
  assert.equal(mgr.isTurnActive('ws1', a.id), true, 'the first turn still holds its bit');
  assert.equal(recOf(a.id).fake.prompts.length, 1, 'claude never saw the second prompt mid-turn');
  recOf(a.id).finish();
  await until(() => recOf(a.id).fake.prompts.length >= 2);
  assert.deepEqual(recOf(a.id).fake.prompts.map((p) => p.text.split('\n').pop()), ['one', 'two']);
});

test('5: a second prompt to a RUNNING pi chat is held too -- one queue, whatever the harness', async () => {
  // Pi used to take it mid-turn into the SDK's own follow-up queue. Stop could
  // not take it back from there (it was persisted, and pi's abort() leaves the
  // queue intact), so it is held here like claude's and runs as the next turn.
  const { mgr, recOf } = setup();
  const a = await mgr.createChat('ws1', { backend: 'pi' });
  await mgr.prompt('ws1', a.id, { text: 'one' });
  await mgr.prompt('ws1', a.id, { text: 'two' });
  assert.equal(recOf(a.id).fake.prompts.length, 1, 'pi never saw the second prompt mid-turn');
  assert.equal(mgr.isTurnActive('ws1', a.id), true);
  recOf(a.id).finish();
  await until(() => recOf(a.id).fake.prompts.length >= 2);
  assert.deepEqual(recOf(a.id).fake.prompts.map((p) => p.text.split('\n').pop()), ['one', 'two']);
});

// --- 6. rewind + a concurrent open ------------------------------------------------

test('6: a getOrCreateAgent during rewind\'s rebuild shares the rebuild, no orphan backend', async () => {
  const gateBuild = { gate: null };
  const { mgr, built } = setup({ gateBuild });
  const a = await mgr.createChat('ws1', { backend: 'pi' });
  await mgr.prompt('ws1', a.id, { text: 'one', messageId: 'am-1' });
  built.at(-1).finish();
  let open;
  gateBuild.gate = new Promise((r) => { open = r; });
  const rewinding = mgr.rewind('ws1', a.id, 'am-1');
  await tick();
  const concurrent = mgr.getOrCreateAgent('ws1', a.id);   // a tab switch mid-rewind
  await tick();
  open();
  gateBuild.gate = null;
  await rewinding;
  const entry = await concurrent;
  assert.equal(entry, mgr.live.get(`ws1/${a.id}`), 'the concurrent caller got the live entry');
  const live = built.filter((r) => r.chatId === a.id && !r.disposed);
  assert.equal(live.length, 1, 'exactly one undisposed backend for the chat');
});

// --- 7. queued messages are announced and can be taken back one at a time --------
// (chat UX plan L, 2026-10-29.) The held FIFO existed; nobody could SEE it. Every
// subscriber of the chat now hears `prompt_queued` when a prompt is held and
// `prompt_dequeued` when it starts (then the usual user_message_received) or is
// taken back by `cancelQueued` (cancelled: true, with its words).

/** Every event the chat's subscribers receive, in order. */
function listen(mgr, chatId) {
  const events = [];
  mgr.subscribe('ws1', chatId, (e) => events.push(e));
  return events;
}

test('7: a held prompt is announced with its position; when it starts, prompt_dequeued comes before its echo', async () => {
  const { mgr, recOf } = setup();
  const a = await mgr.createChat('ws1', { backend: 'claude-code' });
  const events = listen(mgr, a.id);
  await mgr.prompt('ws1', a.id, { text: 'one', messageId: 'msg-w-1' });
  await mgr.prompt('ws1', a.id, { text: 'two', messageId: 'msg-w-2' });
  await mgr.prompt('ws1', a.id, { text: 'three', messageId: 'msg-w-3' });
  const queued = events.filter((e) => e.type === 'prompt_queued');
  assert.deepEqual(queued.map((e) => [e.chatId, e.messageId, e.text, e.position]),
    [[a.id, 'msg-w-2', 'two', 1], [a.id, 'msg-w-3', 'three', 2]]);
  assert.deepEqual(mgr.getQueued('ws1', a.id), [
    { messageId: 'msg-w-2', text: 'two', position: 1 }, { messageId: 'msg-w-3', text: 'three', position: 2 },
  ]);

  recOf(a.id).finish();
  await until(() => events.some((e) => e.type === 'user_message_received' && e.message.id === 'msg-w-2'));
  const dq = events.findIndex((e) => e.type === 'prompt_dequeued' && e.messageId === 'msg-w-2');
  const echoed = events.findIndex((e) => e.type === 'user_message_received' && e.message.id === 'msg-w-2');
  assert.ok(dq >= 0 && echoed > dq, events.map((e) => e.type).join(','));
  assert.equal(events[dq].chatId, a.id);
  assert.equal(events[dq].cancelled, undefined, 'a start is not a cancel');
  assert.deepEqual(mgr.getQueued('ws1', a.id), [{ messageId: 'msg-w-3', text: 'three', position: 1 }]);
});

test('7: cancelQueued takes ONE held prompt back -- announced with its words -- and it never runs', async () => {
  const { mgr, recOf } = setup();
  const a = await mgr.createChat('ws1', { backend: 'pi' });
  const events = listen(mgr, a.id);
  await mgr.prompt('ws1', a.id, { text: 'one', messageId: 'msg-x-1' });
  await mgr.prompt('ws1', a.id, { text: 'two', messageId: 'msg-x-2' });
  await mgr.prompt('ws1', a.id, { text: 'three', messageId: 'msg-x-3' });

  assert.deepEqual(mgr.cancelQueued('ws1', a.id, 'msg-x-3'), { messageId: 'msg-x-3', text: 'three' });
  const d = events.filter((e) => e.type === 'prompt_dequeued');
  assert.deepEqual(d.map((e) => [e.messageId, e.cancelled, e.text]), [['msg-x-3', true, 'three']]);
  assert.equal(mgr.cancelQueued('ws1', a.id, 'msg-x-3'), null, 'already taken back');
  assert.equal(mgr.cancelQueued('ws1', a.id, 'msg-x-1'), null, 'the running one is not held');

  recOf(a.id).finish();
  await until(() => recOf(a.id).fake.prompts.length >= 2);
  recOf(a.id).finish();
  await tick(); await tick();   // negative: the taken-back prompt must never run
  assert.deepEqual(recOf(a.id).fake.prompts.map((p) => p.text.split('\n').pop()), ['one', 'two']);
});

test('7: taking back the only prompt a chat held behind the cap leaves its activity row idle, not queued', async () => {
  const { mgr } = setup({ settings: { max_parallel_chats: 1 } });
  const a = await mgr.createChat('ws1', { backend: 'pi' });
  const b = await mgr.createChat('ws1', { backend: 'pi' });
  await mgr.prompt('ws1', a.id, { text: 'busy', messageId: 'msg-y-1' });
  await mgr.prompt('ws1', b.id, { text: 'waits', messageId: 'msg-y-2' });
  assert.equal(mgr.getActivity('ws1', b.id).state, 'queued');
  mgr.cancelQueued('ws1', b.id, 'msg-y-2');
  assert.equal(mgr.getActivity('ws1', b.id).state, 'idle');
});

test('7: a held prompt with no id (desk chat sends none) is given one, so it can be named and taken back', async () => {
  const { mgr, recOf } = setup();
  const a = await mgr.createChat('ws1', { backend: 'pi' });
  const events = listen(mgr, a.id);
  await mgr.prompt('ws1', a.id, { text: 'one' });
  await mgr.prompt('ws1', a.id, { text: 'two' });
  const q = events.find((e) => e.type === 'prompt_queued');
  assert.match(q.messageId, /^msg-/);
  recOf(a.id).finish();
  await until(() => events.some((e) => e.type === 'user_message_received' && e.message.content === 'two'));
  const echo = events.find((e) => e.type === 'user_message_received' && e.message.content === 'two');
  assert.equal(echo.message.id, q.messageId, 'persisted under the id it was announced with');
});

// --- 7. a memory lookup that cannot answer --------------------------------------

for (const [name, make] of [
  ['timed out', () => new MemoryCallTimeoutError('graphSearch', 10000)],
  ['host exited', () => new MemoryHostExitedError('graphSearch', 1, null)],
  ['proxy closed', () => new MemoryProxyClosedError('graphSearch')],
]) {
  test(`7: memory ${name}: the turn still runs, keeps its context, and says memory was skipped`, async () => {
    const { mgr, recOf, dir } = setup({ memorySearch: async () => { throw make(); } });
    fs.mkdirSync(path.join(dir, '.exsecai'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.exsecai', 'context.md'), 'KEEP-THIS-CONTEXT');
    const a = await mgr.createChat('ws1', { backend: 'pi' });
    await mgr.setContextLevel('ws1', a.id, 'standard');
    const events = [];
    mgr.subscribe('ws1', a.id, (e) => events.push(e));
    await mgr.prompt('ws1', a.id, { text: 'hello' });
    const sent = recOf(a.id).fake.prompts[0].text;
    assert.match(sent, /KEEP-THIS-CONTEXT/);
    assert.match(sent, /hello/);
    const notices = events.filter((e) => e.type === 'memory_skipped');
    assert.equal(notices.length, 1);
    assert.match(notices[0].message, /without memory/i);
  });
}

test('7: any other memory error still fails the turn (no blanket catch)', async () => {
  const { mgr, recOf } = setup({ memorySearch: async () => { throw new TypeError('bug in memory code'); } });
  const a = await mgr.createChat('ws1', { backend: 'pi' });
  await mgr.setContextLevel('ws1', a.id, 'standard');
  await assert.rejects(() => mgr.prompt('ws1', a.id, { text: 'hello' }), /bug in memory code/);
  assert.equal(recOf(a.id).fake.prompts.length, 0);
  assert.equal(mgr.isTurnActive('ws1', a.id), false);
});
