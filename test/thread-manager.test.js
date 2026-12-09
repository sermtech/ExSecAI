import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync, spawn } from 'child_process';
import { ThreadManager } from '../scripts/dashboard/server/lib/thread-manager.js';
import { readThread, readThreadEvents } from '../scripts/dashboard/server/lib/thread-store.js';
import { WorkspaceBusyRegistry } from '../scripts/dashboard/server/lib/workspace-busy.js';

function tmpWs() { return fs.mkdtempSync(path.join(os.tmpdir(), 'th-mgr-')); }

function git(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}
// Git-backed workspace fixture (mirrors test/worktree-manager.test.js makeRepo).
function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'th-mgr-repo-'));
  git(dir, 'init', '-b', 'main');
  git(dir, 'config', 'user.email', 'test@test');
  git(dir, 'config', 'user.name', 'test');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-m', 'init');
  return dir;
}

// Minimal stand-in for ChatSessionManager + Pi session.
class FakeSession {
  // _resolvers is an array so concurrent prompt() awaits (e.g. a steer's
  // followUp riding the same streaming turn) all resolve when the turn ends.
  constructor() { this.subscribers = []; this.prompts = []; this.isStreaming = false; this.aborted = false; this._resolvers = []; }
  subscribe(cb) { this.subscribers.push(cb); return () => { this.subscribers = this.subscribers.filter(s => s !== cb); }; }
  emit(ev) { for (const cb of this.subscribers.slice()) cb(ev); }
  prompt(text) {
    this.prompts.push(text);
    this.isStreaming = true;
    return new Promise((resolve) => { this._resolvers.push(resolve); });
  }
  _resolveAll() { const rs = this._resolvers; this._resolvers = []; for (const r of rs) r(); }
  // One model call that does NOT end the response (Pi emits turn_end after each
  // model call; the agent goes on to run a tool and call the model again).
  step(text) {
    this.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', textDelta: text } });
    this.emit({ type: 'turn_end' });
  }
  // The LAST model call of a response: turn_end, then agent_end once, as the real
  // Pi session emits them.
  endTurn(text = 'ok') {
    this.step(text);
    this.emit({ type: 'agent_end' });
    this.isStreaming = false;
    this._resolveAll();
  }
  // Emit a completed assistant turn that carries a Pi usage object (the SDK
  // reports usage on message_update / assistantMessageEvent.type === 'done').
  emitDoneWithUsage(usage, text = 'ok') {
    this.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', textDelta: text } });
    this.emit({
      type: 'message_update',
      assistantMessageEvent: { type: 'done', reason: 'stop', message: { role: 'assistant', usage } },
    });
    this.emit({ type: 'turn_end' });
    this.emit({ type: 'agent_end' });
    this.isStreaming = false;
    this._resolveAll();
  }
  abort() { this.aborted = true; this.isStreaming = false; this._resolveAll(); }
  getActiveToolNames() { return ['read', 'grep', 'find', 'ls', 'bash', 'edit']; }
  setActiveToolsByName(names) { this.activeTools = names; }
}
class FakeChatManager {
  constructor(cwd) {
    this.cwd = cwd; this.session = new FakeSession(); this._stream = '';
    this.reloadedModels = []; this.history = [];
    // Counted, not just flagged: disposing twice would be a bug too, and a
    // boolean cannot tell the two apart.
    this.disposed = 0;
  }
  async getOrCreateSession() { return this.session; }
  getSession() { return this.session; }
  // The real `ChatSessionManager#disposePiSession` runs `disposeAgentSession`,
  // which emits `session_shutdown` and lets extension timers clear. Without it a
  // finished thread holds its session for the dashboard's whole lifetime.
  async disposePiSession() { this.disposed++; }
  async reloadModel(spec) { this.reloadedModels.push(spec); return { changed: true }; }
  // Record seeded transcript so CR3 tests can assert the rebuilt conversation.
  // A thread seeds through the external-lane seam (no chat store on disk).
  seedPiTranscript(messages) { this.history = messages.slice(); }
  appendToHistory(msg) { this.history.push(msg); }
  getMessageHistory() { return this.history; }
  getCurrentStreamText() { return this._stream; }
  setCurrentStreamText(t) { this._stream = t; }
  clearCurrentStreamText() { this._stream = ''; }
  async resetSession() {}
}

function makeManager(wsDir, { maxParallel = 3, busyRegistry = null, mergeWaitMs, memoryDir } = {}) {
  const fakes = [];
  const ws = { id: 'fw-test1234', directory: wsDir, model: null, agent: null };
  const wsManager = {
    get: (id) => (id === 'fw-test1234' ? ws : null),
    list: () => [ws],
  };
  const settingsOverride = { max_parallel_threads: maxParallel, chat_prompt_timeout_minutes: 0 };
  if (mergeWaitMs !== undefined) settingsOverride.merge_wait_for_agent_ms = mergeWaitMs;
  const mgr = new ThreadManager({
    wsManager,
    projectRoot: wsDir, // readAdvancedSettings tolerates missing file
    sessionFactory: (cwd) => { const f = new FakeChatManager(cwd); fakes.push(f); return f; },
    settingsOverride,
    busyRegistry,
    memoryDir,
  });
  return { mgr, fakes };
}

// Two-workspace fixture for cross-workspace fairness + recovery tests.
function makeMultiManager(workspaces, { maxParallel = 3 } = {}) {
  const fakes = [];
  const byId = new Map(workspaces.map(w => [w.id, w]));
  const wsManager = {
    get: (id) => byId.get(id) || null,
    list: () => [...byId.values()],
  };
  const mgr = new ThreadManager({
    wsManager,
    projectRoot: workspaces[0].directory,
    sessionFactory: (cwd) => { const f = new FakeChatManager(cwd); fakes.push(f); return f; },
    settingsOverride: { max_parallel_threads: maxParallel, chat_prompt_timeout_minutes: 0 },
  });
  return { mgr, fakes, wsManager };
}
const tick = () => new Promise(r => setTimeout(r, 20));

test('delegate (planFirst=false) starts a local thread immediately and runs in workspace dir', async () => {
  const ws = tmpWs();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'do it', mode: 'local', planFirst: false });
  await tick();
  assert.equal(readThread(ws, t.id).status, 'running');
  assert.equal(fakes.length, 1);
  assert.equal(fakes[0].cwd, ws);
  assert.match(fakes[0].session.prompts[0], /do it/);
});

test('two local threads in one workspace serialize FIFO', async () => {
  const ws = tmpWs();
  const { mgr, fakes } = makeManager(ws);
  const a = await mgr.delegate('fw-test1234', { prompt: 'first', mode: 'local', planFirst: false });
  const b = await mgr.delegate('fw-test1234', { prompt: 'second', mode: 'local', planFirst: false });
  await tick();
  assert.equal(readThread(ws, a.id).status, 'running');
  assert.equal(readThread(ws, b.id).status, 'queued');
  fakes[0].session.endTurn('done A');
  await tick();
  // ws is not a git repo -> local thread completes straight to done
  assert.equal(readThread(ws, a.id).status, 'done');
  assert.equal(readThread(ws, b.id).status, 'running');
});

test('planFirst thread goes planning -> awaiting_approval with plan text and gated tools', async () => {
  const ws = tmpWs();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'plan me', mode: 'local', planFirst: true });
  await tick();
  assert.equal(readThread(ws, t.id).status, 'planning');
  assert.deepEqual(fakes[0].session.activeTools, ['read', 'grep', 'find', 'ls']);
  fakes[0].session.endTurn('1. step one\n2. step two');
  await tick();
  const after = readThread(ws, t.id);
  assert.equal(after.status, 'awaiting_approval');
  assert.match(after.plan, /step one/);
  const events = readThreadEvents(ws, t.id);
  assert.ok(events.some(e => e.type === 'plan_proposed'));
});

test('approve runs the plan; events record steps; stop aborts', async () => {
  const ws = tmpWs();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'p', mode: 'local', planFirst: true });
  await tick();
  fakes[0].session.endTurn('the plan');
  await tick();
  await mgr.approve('fw-test1234', t.id);
  await tick();
  assert.equal(readThread(ws, t.id).status, 'running');
  fakes[0].session.emit({ type: 'tool_execution_start', toolName: 'bash' });
  fakes[0].session.emit({ type: 'tool_execution_end' });
  await mgr.stop('fw-test1234', t.id);
  await tick();
  assert.equal(fakes[0].session.aborted, true);
  assert.equal(readThread(ws, t.id).status, 'stopped');
  const events = readThreadEvents(ws, t.id);
  assert.ok(events.some(e => e.type === 'step_start' && e.tool === 'bash'));
});

test('onEvent receives every persisted event', async () => {
  const ws = tmpWs();
  const { mgr, fakes } = makeManager(ws);
  const seen = [];
  mgr.onEvent = (workspaceId, threadId, event) => seen.push(event.type);
  await mgr.delegate('fw-test1234', { prompt: 'x', mode: 'local', planFirst: false });
  await tick();
  fakes[0].session.endTurn('hello');
  await tick();
  assert.ok(seen.includes('status_changed'));
  assert.ok(seen.includes('assistant_message'));
});

test('steer while streaming does not duplicate step events or stream text', async () => {
  const ws = tmpWs();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'long job', mode: 'local', planFirst: false });
  await tick();
  await mgr.steer('fw-test1234', t.id, 'also do X');
  await tick();
  fakes[0].session.emit({ type: 'tool_execution_start', toolName: 'bash' });
  fakes[0].session.emit({ type: 'tool_execution_end' });
  fakes[0].session.endTurn('all done');
  await tick();
  const events = readThreadEvents(ws, t.id);
  assert.equal(events.filter(e => e.type === 'step_start').length, 1, 'step_start persisted exactly once');
  assert.equal(events.filter(e => e.type === 'assistant_message').length, 1, 'assistant_message persisted exactly once');
  assert.equal(events.filter(e => e.type === 'steer').length, 1);
});

test('_fail on an already-terminal thread does not attempt an illegal transition', async () => {
  const ws = tmpWs();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'x', mode: 'local', planFirst: false });
  await tick();
  fakes[0].session.endTurn('done');
  await tick();
  assert.equal(readThread(ws, t.id).status, 'done');
  // A late failure arriving after the thread is terminal must NOT throw an
  // illegal-transition error as normal control flow; status stays 'done'.
  assert.doesNotThrow(() => mgr._fail('fw-test1234', t.id, new Error('late boom')));
  assert.equal(readThread(ws, t.id).status, 'done');
});

test('delegate with source automation creates thread with source automation', async () => {
  const ws = tmpWs();
  const { mgr } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', {
    prompt: 'auto job', mode: 'local', planFirst: false, source: 'automation',
  });
  assert.equal(t.source, 'automation');
  assert.equal(readThread(ws, t.id).source, 'automation');
});

test('sessionFactory receives the thread record (model plumbing)', async () => {
  const ws = tmpWs();
  const seen = [];
  const wsManager = { get: (id) => (id === 'fw-test1234' ? { id, directory: ws, model: 'openrouter/test-model', agent: 'pi' } : null) };
  const mgr = new ThreadManager({
    wsManager, projectRoot: ws,
    sessionFactory: (cwd, thread) => { seen.push(thread.model); const f = new FakeChatManager(cwd); return f; },
    settingsOverride: { max_parallel_threads: 3, chat_prompt_timeout_minutes: 0 },
  });
  await mgr.delegate('fw-test1234', { prompt: 'x', mode: 'local', planFirst: false });
  await tick();
  assert.deepEqual(seen, ['openrouter/test-model']);
});

// Bug (2026-10-18): the default session factory passed no modelSpec, so the first
// getOrCreateSession built from the Settings default and only THEN reloadModel
// applied thread.model. A stale default failed every thread, including one with
// a valid model of its own, and a missing thread.model ran silently on the
// default because reloadModel's { error } answer was ignored. The thread's model
// is the manager's own spec from construction; nothing is re-applied later.
test('the default session factory hands the thread its own model as the manager spec', () => {
  const ws = tmpWs();
  const mgr = new ThreadManager({ wsManager: { get: () => null }, projectRoot: ws });
  const cm = mgr.sessionFactory(ws, { model: 'hub/own' });
  assert.equal(cm._readChatModelOverride(), 'hub/own');
  assert.equal(cm._dataRoot, ws);
  assert.equal(mgr.sessionFactory(ws, { model: null })._readChatModelOverride(), null);
});

test('a thread with its own model is never re-pointed at it through reloadModel after the build', async () => {
  const ws = tmpWs();
  const fakes = [];
  const wsManager = { get: (id) => (id === 'fw-test1234' ? { id, directory: ws, model: 'openrouter/test-model', agent: 'pi' } : null) };
  const mgr = new ThreadManager({
    wsManager, projectRoot: ws,
    sessionFactory: (cwd) => { const f = new FakeChatManager(cwd); fakes.push(f); return f; },
    settingsOverride: { max_parallel_threads: 3, chat_prompt_timeout_minutes: 0 },
  });
  const t = await mgr.delegate('fw-test1234', { prompt: 'x', mode: 'local', planFirst: false });
  await tick();
  assert.equal(readThread(ws, t.id).model, 'openrouter/test-model');
  assert.deepEqual(fakes.map((f) => f.reloadedModels), [[]]);
});

// --- Plan-as-tasks (AutoMaker pattern) ---
test('tasks-style plan parses fenced JSON into planTasks; approveTasks spawns children', async () => {
  const ws = tmpWs();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'big job', mode: 'local', planFirst: true, planStyle: 'tasks' });
  await tick();
  fakes[0].session.endTurn(
    'Here is the breakdown.\n```json\n{"tasks":[{"title":"First","prompt":"do first"},{"title":"Second","prompt":"do second"}]}\n```\nApprove?');
  await tick();
  const after = readThread(ws, t.id);
  assert.equal(after.status, 'awaiting_approval');
  assert.equal(after.planTasks.length, 2);
  assert.equal(after.planTasks[0].title, 'First');

  const children = await mgr.approveTasks('fw-test1234', t.id);
  await tick();
  assert.equal(children.length, 2);
  assert.equal(readThread(ws, t.id).status, 'done');
  for (const c of children) {
    const rec = readThread(ws, c.id);
    assert.equal(rec.parentId, t.id);
    assert.equal(rec.planFirst, false);
  }
  // local mode: children serialize FIFO
  assert.equal(readThread(ws, children[0].id).status, 'running');
  assert.equal(readThread(ws, children[1].id).status, 'queued');
});

test('tasks-style plan with malformed JSON falls back to plain text plan (planTasks null) honestly', async () => {
  const ws = tmpWs();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'job', mode: 'local', planFirst: true, planStyle: 'tasks' });
  await tick();
  fakes[0].session.endTurn('No JSON here, just prose plan.');
  await tick();
  const after = readThread(ws, t.id);
  assert.equal(after.status, 'awaiting_approval');
  assert.equal(after.planTasks, null);
  const events = readThreadEvents(ws, t.id);
  const warn = events.find(e => e.type === 'warning');
  assert.ok(warn, 'a warning event records the parse failure');
});

// Fix I-1: stale planTasks cleared on failed refine
test('I-1: planTasks cleared to null when refined plan turn has no valid JSON', async () => {
  const ws = tmpWs();
  const { mgr, fakes } = makeManager(ws);
  // Start a tasks-style plan that successfully produces planTasks.
  const t = await mgr.delegate('fw-test1234', { prompt: 'big job', mode: 'local', planFirst: true, planStyle: 'tasks' });
  await tick();
  fakes[0].session.endTurn(
    'Breakdown.\n```json\n{"tasks":[{"title":"A","prompt":"do A"},{"title":"B","prompt":"do B"}]}\n```\nApprove?');
  await tick();
  assert.equal(readThread(ws, t.id).planTasks.length, 2, 'planTasks populated after first plan');

  // Refine: agent sends a turn with NO valid JSON (just prose).
  mgr.refinePlan('fw-test1234', t.id, 'make it simpler please');
  await tick();
  fakes[0].session.endTurn('Here is a revised simpler plan in prose only, no tasks breakdown.');
  await tick();

  const refined = readThread(ws, t.id);
  assert.equal(refined.status, 'awaiting_approval', 'status returns to awaiting_approval after refine');
  assert.equal(refined.planTasks, null, 'planTasks must be cleared to null when JSON parse fails');
  const events = readThreadEvents(ws, t.id);
  assert.ok(events.some(e => e.type === 'warning'), 'warning event emitted for missing JSON');
});

// Fix I-2: approveTasks double-spawn race guard
test('I-2: concurrent approveTasks calls: exactly 2 children, second call rejected', async () => {
  const ws = tmpWs();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'big job', mode: 'local', planFirst: true, planStyle: 'tasks' });
  await tick();
  fakes[0].session.endTurn(
    'Breakdown.\n```json\n{"tasks":[{"title":"A","prompt":"do A"},{"title":"B","prompt":"do B"}]}\n```\nApprove?');
  await tick();
  assert.equal(readThread(ws, t.id).planTasks.length, 2);

  // Fire two concurrent approveTasks calls; at least one should reject.
  const results = await Promise.allSettled([
    mgr.approveTasks('fw-test1234', t.id),
    mgr.approveTasks('fw-test1234', t.id),
  ]);
  await tick();

  const fulfilled = results.filter(r => r.status === 'fulfilled');
  const rejected = results.filter(r => r.status === 'rejected');
  assert.equal(rejected.length, 1, 'exactly one call must be rejected');
  assert.equal(fulfilled.length, 1, 'exactly one call must succeed');

  // Exactly 2 children (not 4)
  const allThreads = (await import('../scripts/dashboard/server/lib/thread-store.js'))
    .listThreads(ws).filter(th => th.parentId === t.id);
  assert.equal(allThreads.length, 2, 'exactly 2 child threads spawned');

  // Parent is done
  assert.equal(readThread(ws, t.id).status, 'done');
});

// --- workingThreadCounts: the Workspaces-page activity badge ------------
// Deliberately a DIFFERENT question from _slotOccupied. A thread parked in
// awaiting_approval still holds a session (so it holds a slot) but is waiting on
// a HUMAN -- badging it as working sends the owner to a workspace where nothing
// will happen until they act.

test('workingThreadCounts: a running thread counts against its workspace', async () => {
  const ws = tmpWs();
  const { mgr } = makeManager(ws);
  await mgr.delegate('fw-test1234', { prompt: 'go', mode: 'local', planFirst: false });
  await tick();
  assert.deepEqual([...mgr.workingThreadCounts()], [['fw-test1234', 1]]);
});

test('workingThreadCounts: a planning thread counts (the agent IS working)', async () => {
  const ws = tmpWs();
  const { mgr } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'go', mode: 'local', planFirst: true });
  await tick();
  assert.equal(readThread(ws, t.id).status, 'planning');
  assert.deepEqual([...mgr.workingThreadCounts()], [['fw-test1234', 1]]);
});

test('workingThreadCounts: awaiting_approval does NOT count -- it waits on a human', async () => {
  const ws = tmpWs();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'go', mode: 'local', planFirst: true });
  await tick();
  fakes[0].session.endTurn('here is the plan');
  await tick();
  assert.equal(readThread(ws, t.id).status, 'awaiting_approval');
  assert.deepEqual([...mgr.workingThreadCounts()], [], 'parked on the user, not working');
});

test('workingThreadCounts: a queued thread does NOT count (owner decision)', async () => {
  const ws = tmpWs();
  const { mgr } = makeManager(ws);
  await mgr.delegate('fw-test1234', { prompt: 'first', mode: 'local', planFirst: false });
  await mgr.delegate('fw-test1234', { prompt: 'second', mode: 'local', planFirst: false });
  await tick();
  // Second is queued behind the first (local serializes per workspace).
  assert.deepEqual([...mgr.workingThreadCounts()], [['fw-test1234', 1]]);
});

test('workingThreadCounts: nothing live reports an empty map, not a zero entry', async () => {
  const ws = tmpWs();
  const { mgr } = makeManager(ws);
  assert.equal(mgr.workingThreadCounts().size, 0);
});

// --- A. Worktree-mode start + parallel cap ---
test('worktree threads run in parallel up to the cap; cap+1 queues', async () => {
  const ws = makeRepo();
  const { mgr, fakes } = makeManager(ws, { maxParallel: 2 });
  const a = await mgr.delegate('fw-test1234', { prompt: 'A', mode: 'worktree', planFirst: false });
  const b = await mgr.delegate('fw-test1234', { prompt: 'B', mode: 'worktree', planFirst: false });
  const c = await mgr.delegate('fw-test1234', { prompt: 'C', mode: 'worktree', planFirst: false });
  await tick();
  assert.equal(readThread(ws, a.id).status, 'running');
  assert.equal(readThread(ws, b.id).status, 'running');
  assert.equal(readThread(ws, c.id).status, 'queued');
  // Each running worktree thread got its own distinct cwd (separate worktrees).
  assert.equal(fakes.length, 2);
  assert.notEqual(fakes[0].cwd, fakes[1].cwd);
  // Free a slot: end thread A's turn -> A needs_review (git repo), C starts.
  fakes[0].session.endTurn('done A');
  await tick();
  assert.equal(readThread(ws, a.id).status, 'needs_review');
  assert.equal(readThread(ws, c.id).status, 'running');
});

// --- B. Cross-workspace scheduling fairness ---
test('freeing a worktree slot starts a queued thread in ANOTHER workspace', async () => {
  const wsA = makeRepo();
  const wsB = makeRepo();
  const wA = { id: 'fw-aaaa1111', directory: wsA, model: null, agent: null };
  const wB = { id: 'fw-bbbb2222', directory: wsB, model: null, agent: null };
  const { mgr, fakes } = makeMultiManager([wA, wB], { maxParallel: 1 });
  const a = await mgr.delegate('fw-aaaa1111', { prompt: 'A', mode: 'worktree', planFirst: false });
  const b = await mgr.delegate('fw-bbbb2222', { prompt: 'B', mode: 'worktree', planFirst: false });
  await tick();
  assert.equal(readThread(wsA, a.id).status, 'running');
  assert.equal(readThread(wsB, b.id).status, 'queued', 'B starves under cap 1 until A frees');
  // End A -> A needs_review, slot frees, B (other workspace) must start.
  fakes[0].session.endTurn('done A');
  await tick();
  assert.equal(readThread(wsA, a.id).status, 'needs_review');
  assert.equal(readThread(wsB, b.id).status, 'running');
});

// --- C. merge ---
test('merge success: worktree changes land on base, status merged, worktree gone', async () => {
  const ws = makeRepo();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'edit', mode: 'worktree', planFirst: false });
  await tick();
  // Agent produced a file change in its worktree.
  fs.writeFileSync(path.join(fakes[0].cwd, 'landed.txt'), 'landed\n');
  fakes[0].session.endTurn('done');
  await tick();
  assert.equal(readThread(ws, t.id).status, 'needs_review');
  await mgr.merge('fw-test1234', t.id);
  assert.equal(readThread(ws, t.id).status, 'merged');
  assert.ok(fs.existsSync(path.join(ws, 'landed.txt')), 'file landed on base branch');
  assert.ok(!fs.existsSync(path.join(ws, '.worktrees', t.id)), 'worktree removed');
  const events = readThreadEvents(ws, t.id);
  assert.ok(events.some(e => e.type === 'merged'));
});

test('merge marks the workspace merging during the git critical section and clears it after (M7)', async () => {
  const ws = makeRepo();
  const busyRegistry = new WorkspaceBusyRegistry();
  const { mgr, fakes } = makeManager(ws, { busyRegistry });
  const t = await mgr.delegate('fw-test1234', { prompt: 'edit', mode: 'worktree', planFirst: false });
  await tick();
  fs.writeFileSync(path.join(fakes[0].cwd, 'landed.txt'), 'landed\n');
  fakes[0].session.endTurn('done');
  await tick();
  const seen = [];
  busyRegistry.onChange((wsId, state) => seen.push(state.merging));
  await mgr.merge('fw-test1234', t.id);
  assert.ok(seen.includes(true), 'workspace was marked merging');
  assert.equal(busyRegistry.isMerging('fw-test1234'), false, 'merging cleared after merge');
});

test('merge waits for an in-flight live-agent turn before squashing (M7 bounded wait)', async () => {
  const ws = makeRepo();
  const busyRegistry = new WorkspaceBusyRegistry();
  const { mgr, fakes } = makeManager(ws, { busyRegistry, mergeWaitMs: 1000 });
  const t = await mgr.delegate('fw-test1234', { prompt: 'edit', mode: 'worktree', planFirst: false });
  await tick();
  fs.writeFileSync(path.join(fakes[0].cwd, 'landed.txt'), 'landed\n');
  fakes[0].session.endTurn('done');
  await tick();
  assert.equal(readThread(ws, t.id).status, 'needs_review');
  // Simulate a live agent turn editing the workspace.
  busyRegistry.beginTurn('fw-test1234');
  let merged = false;
  const mergeP = mgr.merge('fw-test1234', t.id).then(() => { merged = true; });
  await tick();
  assert.equal(merged, false, 'merge is waiting for the agent turn');
  busyRegistry.endTurn('fw-test1234');
  await mergeP;
  assert.equal(merged, true, 'merge proceeds once the turn ends');
  assert.equal(readThread(ws, t.id).status, 'merged');
});

test('merge proceeds after the bounded wait times out (turn never ends)', async () => {
  const ws = makeRepo();
  const busyRegistry = new WorkspaceBusyRegistry();
  const { mgr, fakes } = makeManager(ws, { busyRegistry, mergeWaitMs: 20 });
  const t = await mgr.delegate('fw-test1234', { prompt: 'edit', mode: 'worktree', planFirst: false });
  await tick();
  fs.writeFileSync(path.join(fakes[0].cwd, 'landed.txt'), 'landed\n');
  fakes[0].session.endTurn('done');
  await tick();
  busyRegistry.beginTurn('fw-test1234'); // never ends
  await mgr.merge('fw-test1234', t.id);
  assert.equal(readThread(ws, t.id).status, 'merged', 'merge still completes after timeout');
});

test('merge conflict: status conflict, error rethrown with code, live entry kept', async () => {
  const ws = makeRepo();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'edit', mode: 'worktree', planFirst: false });
  await tick();
  // Diverge a.txt in the worktree AND on base -> conflict on merge.
  fs.writeFileSync(path.join(fakes[0].cwd, 'a.txt'), 'thread version\n');
  fakes[0].session.endTurn('done');
  await tick();
  fs.writeFileSync(path.join(ws, 'a.txt'), 'main version\n');
  git(ws, 'add', '-A');
  git(ws, 'commit', '-m', 'diverge base');
  let err = null;
  try { await mgr.merge('fw-test1234', t.id); } catch (e) { err = e; }
  assert.ok(err, 'merge should rethrow on conflict');
  assert.equal(err.code, 'MERGE_CONFLICT');
  assert.equal(readThread(ws, t.id).status, 'conflict');
  assert.ok(mgr.live.has(t.id), 'live entry kept for retry');
  const events = readThreadEvents(ws, t.id);
  assert.ok(events.some(e => e.type === 'merge_conflict'));
});

test('merge no-changes: status done, no_changes event, worktree removed, no throw', async () => {
  const ws = makeRepo();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'noop', mode: 'worktree', planFirst: false });
  await tick();
  // Agent made NO file changes.
  fakes[0].session.endTurn('nothing to do');
  await tick();
  assert.equal(readThread(ws, t.id).status, 'needs_review');
  const returned = await mgr.merge('fw-test1234', t.id); // must not throw
  assert.equal(readThread(ws, t.id).status, 'done');
  assert.equal(returned.status, 'done');
  assert.ok(!fs.existsSync(path.join(ws, '.worktrees', t.id)), 'worktree removed');
  assert.ok(!mgr.live.has(t.id), 'live entry cleared');
  const events = readThreadEvents(ws, t.id);
  assert.ok(events.some(e => e.type === 'no_changes'));
});

test('merge retry from conflict status succeeds after manual resolution', async () => {
  // Build the conflict scenario: thread edits a.txt to 'thread version',
  // base diverges to 'main version' -> squash-merge conflicts.
  const ws = makeRepo();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'edit', mode: 'worktree', planFirst: false });
  await tick();
  fs.writeFileSync(path.join(fakes[0].cwd, 'a.txt'), 'thread version\n');
  fakes[0].session.endTurn('done');
  await tick();
  fs.writeFileSync(path.join(ws, 'a.txt'), 'main version\n');
  git(ws, 'add', '-A');
  git(ws, 'commit', '-m', 'diverge base');
  let err = null;
  try { await mgr.merge('fw-test1234', t.id); } catch (e) { err = e; }
  assert.ok(err && err.code === 'MERGE_CONFLICT', 'first merge conflicts');
  assert.equal(readThread(ws, t.id).status, 'conflict');

  // Manual resolution: revert base a.txt back to 'one\n' (original content) so
  // the thread branch's diff (one -> thread version) applies cleanly.
  fs.writeFileSync(path.join(ws, 'a.txt'), 'one\n');
  git(ws, 'add', '-A');
  git(ws, 'commit', '-m', 'revert base to original');

  // merge() called on a conflict thread -> must reach merged (terminal success).
  const result = await mgr.merge('fw-test1234', t.id);
  assert.equal(result.status, 'merged');
  assert.equal(readThread(ws, t.id).status, 'merged');
  assert.ok(fs.existsSync(path.join(ws, 'a.txt')), 'file exists on base branch');
  // Normalize line endings: git on Windows may check out with CRLF.
  assert.equal(
    fs.readFileSync(path.join(ws, 'a.txt'), 'utf8').replace(/\r\n/g, '\n'),
    'thread version\n'
  );
  assert.ok(!mgr.live.has(t.id), 'live entry cleared after successful merge');
  const events = readThreadEvents(ws, t.id);
  assert.ok(events.some(e => e.type === 'merged'));
});

test('merge retry from conflict status keeps conflict on renewed conflict', async () => {
  // Build the same conflict scenario.
  const ws = makeRepo();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'edit', mode: 'worktree', planFirst: false });
  await tick();
  fs.writeFileSync(path.join(fakes[0].cwd, 'a.txt'), 'thread version\n');
  fakes[0].session.endTurn('done');
  await tick();
  fs.writeFileSync(path.join(ws, 'a.txt'), 'main version\n');
  git(ws, 'add', '-A');
  git(ws, 'commit', '-m', 'diverge base');
  let err1 = null;
  try { await mgr.merge('fw-test1234', t.id); } catch (e) { err1 = e; }
  assert.ok(err1 && err1.code === 'MERGE_CONFLICT');
  assert.equal(readThread(ws, t.id).status, 'conflict');

  // Conflict is NOT resolved; base still has 'main version'. Retry -> still conflicts.
  let err2 = null;
  try { await mgr.merge('fw-test1234', t.id); } catch (e) { err2 = e; }
  assert.ok(err2 && err2.code === 'MERGE_CONFLICT', 'renewed conflict rethrows');
  // Status must still be conflict (conflict->conflict is a no-op patch; same status).
  assert.equal(readThread(ws, t.id).status, 'conflict');
  assert.ok(mgr.live.has(t.id), 'live entry still kept for further retry');
  const events = readThreadEvents(ws, t.id);
  // A second merge_conflict event must have been emitted.
  assert.ok(events.filter(e => e.type === 'merge_conflict').length >= 2);
});

test('merge rejects local threads', async () => {
  const ws = makeRepo();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'x', mode: 'local', planFirst: false });
  await tick();
  fakes[0].session.endTurn('done'); // git repo -> needs_review
  await tick();
  assert.equal(readThread(ws, t.id).status, 'needs_review');
  await assert.rejects(() => mgr.merge('fw-test1234', t.id), /Only worktree threads can be merged/);
});

// --- C2. markDone (local needs_review) ---
test('markDone: local needs_review -> done, live session gone', async () => {
  const ws = makeRepo();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'edit', mode: 'local', planFirst: false });
  await tick();
  fakes[0].session.endTurn('done'); // git repo -> needs_review
  await tick();
  assert.equal(readThread(ws, t.id).status, 'needs_review');
  assert.ok(mgr.live.has(t.id), 'live entry present before markDone');
  mgr.markDone('fw-test1234', t.id);
  assert.equal(readThread(ws, t.id).status, 'done');
  assert.ok(!mgr.live.has(t.id), 'live entry gone after markDone');
  // No live session -> steer fails fast.
  assert.throws(() => mgr.steer('fw-test1234', t.id, 'too late'), /no live session|has no live session/i);
});

// --- Session disposal: dropping a live entry must RELEASE the session ---
//
// Before 2026-09-11 this class contained the string "dispose" zero times. Every
// thread that ever ran left its Pi session and that session's extension timers
// alive for the dashboard's whole lifetime. `stop()`'s `session.abort()` was the
// closest thing to a teardown, and aborting ends a TURN, not a session.

test('a thread that finishes DISPOSES its session, not just its subscription', async () => {
  // Non-git workspace -> the turn ends in `done`, which drops the live entry.
  const ws = tmpWs();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'go', mode: 'local', planFirst: false });
  await tick();
  assert.equal(fakes[0].disposed, 0, 'not disposed while it is still working');
  fakes[0].session.endTurn('done');
  await tick();

  assert.equal(readThread(ws, t.id).status, 'done');
  assert.ok(!mgr.live.has(t.id), 'live entry dropped');
  assert.equal(fakes[0].disposed, 1, 'and the session was released exactly once');
});

test('a thread parked in needs_review KEEPS its session -- disposal must not reach it', async () => {
  // The guard on the fix. Disposing on "terminal status" would have killed the
  // session review feedback reuses; disposing where the entry is DROPPED cannot,
  // because a parked entry is deliberately never dropped.
  const ws = makeRepo();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'edit', mode: 'local', planFirst: false });
  await tick();
  fakes[0].session.endTurn('done'); // git repo -> needs_review
  await tick();

  assert.equal(readThread(ws, t.id).status, 'needs_review');
  assert.ok(mgr.live.has(t.id), 'the entry is parked, not dropped');
  assert.equal(fakes[0].disposed, 0, 'its session is still there for review feedback');

  // ...and released when the review concludes.
  await mgr._clearLive(t.id);
  assert.equal(fakes[0].disposed, 1);
});

test('stop() disposes the session, because aborting a turn does not end one', async () => {
  const ws = tmpWs();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'go', mode: 'local', planFirst: false });
  await tick();

  mgr.stop('fw-test1234', t.id);
  await tick();

  assert.equal(fakes[0].session.aborted, true, 'the in-flight turn was aborted');
  assert.equal(fakes[0].disposed, 1, 'AND the session behind it was released');
  assert.equal(readThread(ws, t.id).status, 'stopped');
});

test('a FAILED thread disposes its session too', async () => {
  const ws = tmpWs();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'go', mode: 'local', planFirst: false });
  await tick();

  mgr._fail('fw-test1234', t.id, new Error('boom'));
  await tick();

  assert.equal(readThread(ws, t.id).status, 'failed');
  assert.ok(!mgr.live.has(t.id));
  assert.equal(fakes[0].disposed, 1, 'a failure releases the session; only the worktree is kept');
});

test('a dispose that throws does not break the transition that preceded it', async () => {
  // The transition has already happened by the time disposal runs. A teardown
  // failure must be reported, never fatal -- and never silent.
  const ws = tmpWs();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'go', mode: 'local', planFirst: false });
  await tick();
  fakes[0].disposePiSession = async () => { throw new Error('sdk exploded'); };

  await mgr._clearLive(t.id); // resolves rather than rejecting
  assert.ok(!mgr.live.has(t.id), 'the entry is still dropped');
});

test('markDone rejects worktree threads', async () => {
  const ws = makeRepo();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'edit', mode: 'worktree', planFirst: false });
  await tick();
  fakes[0].session.endTurn('done'); // -> needs_review
  await tick();
  assert.equal(readThread(ws, t.id).status, 'needs_review');
  assert.throws(() => mgr.markDone('fw-test1234', t.id), /merged or stopped/);
});

// --- D. requestChanges ---
test('requestChanges sends feedback, status running, then back to needs_review', async () => {
  const ws = makeRepo();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'edit', mode: 'worktree', planFirst: false });
  await tick();
  fakes[0].session.endTurn('done');
  await tick();
  assert.equal(readThread(ws, t.id).status, 'needs_review');
  await mgr.requestChanges('fw-test1234', t.id, 'please also rename the var');
  await tick();
  assert.equal(readThread(ws, t.id).status, 'running');
  const lastPrompt = fakes[0].session.prompts[fakes[0].session.prompts.length - 1];
  assert.match(lastPrompt, /please also rename the var/);
  assert.match(lastPrompt, /Review feedback/);
  fakes[0].session.endTurn('addressed');
  await tick();
  assert.equal(readThread(ws, t.id).status, 'needs_review');
});

// --- E. recoverOnBoot ---
test('recoverOnBoot fails interrupted threads and prunes orphan worktrees', async () => {
  const ws = makeRepo();
  const { mgr, fakes } = makeManager(ws, { maxParallel: 2 });
  const running = await mgr.delegate('fw-test1234', { prompt: 'A', mode: 'worktree', planFirst: false });
  await tick();
  assert.equal(readThread(ws, running.id).status, 'running');
  assert.ok(fs.existsSync(path.join(ws, '.worktrees', running.id)));

  // A SECOND manager over the same dirs (simulates a server restart). Its live
  // map is empty, so the running thread is "interrupted".
  const ws2 = { id: 'fw-test1234', directory: ws, model: null, agent: null };
  const wsManager2 = { get: (id) => (id === 'fw-test1234' ? ws2 : null), list: () => [ws2] };
  const mgr2 = new ThreadManager({
    wsManager: wsManager2, projectRoot: ws,
    sessionFactory: (cwd) => new FakeChatManager(cwd),
    settingsOverride: { max_parallel_threads: 2, chat_prompt_timeout_minutes: 0 },
  });
  mgr2.recoverOnBoot(['fw-test1234']);
  assert.equal(readThread(ws, running.id).status, 'failed');
  assert.ok(!fs.existsSync(path.join(ws, '.worktrees', running.id)), 'orphan worktree pruned');
  const events = readThreadEvents(ws, running.id);
  assert.ok(events.some(e => e.type === 'status_changed' && e.reason === 'server restart'));
});

// --- Best-of-N attempts ---
test('delegateAttempts spawns N worktree siblings sharing an attemptGroup', async () => {
  const repo = makeRepo();
  const { mgr } = makeManager(repo, { maxParallel: 3 });
  const group = await mgr.delegateAttempts('fw-test1234', { prompt: 'try it', mode: 'worktree', attempts: 2 });
  assert.equal(group.length, 2);
  const a = readThread(repo, group[0].id), b = readThread(repo, group[1].id);
  assert.ok(a.attemptGroup && a.attemptGroup === b.attemptGroup);
  assert.match(a.title, /attempt 1\/2/);
  assert.match(b.title, /attempt 2\/2/);
});

test('delegateAttempts rejects local mode and attempts outside 2..4', async () => {
  const ws = tmpWs();
  const { mgr } = makeManager(ws);
  await assert.rejects(() => mgr.delegateAttempts('fw-test1234', { prompt: 'x', mode: 'local', attempts: 2 }), /worktree/);
  await assert.rejects(() => mgr.delegateAttempts('fw-test1234', { prompt: 'x', mode: 'worktree', attempts: 1 }), /2.*4|attempts/i);
  await assert.rejects(() => mgr.delegateAttempts('fw-test1234', { prompt: 'x', mode: 'worktree', attempts: 5 }), /2.*4|attempts/i);
});

test('delegateAttempts: slow session start does not double-start attempt 1 (race guard)', async () => {
  const repo = makeRepo();
  // Manager with a sessionFactory whose getOrCreateSession defers a macrotask,
  // reproducing real timing where the queued->running flip is not yet persisted
  // on disk when the second delegate's _schedule re-scans.
  const fakes = [];
  const ws = { id: 'fw-test1234', directory: repo, model: null, agent: null };
  const wsManager = { get: (id) => (id === 'fw-test1234' ? ws : null), list: () => [ws] };
  const mgr = new ThreadManager({
    wsManager,
    projectRoot: repo,
    sessionFactory: (cwd) => {
      const f = new FakeChatManager(cwd);
      const orig = f.getOrCreateSession.bind(f);
      // Defer one macrotask so the running-flip hasn't landed on disk yet
      // when the second delegate's _schedule call fires synchronously.
      f.getOrCreateSession = async () => { await new Promise(r => setTimeout(r, 0)); return orig(); };
      fakes.push(f);
      return f;
    },
    settingsOverride: { max_parallel_threads: 3, chat_prompt_timeout_minutes: 0 },
  });
  const group = await mgr.delegateAttempts('fw-test1234', { prompt: 'x', mode: 'worktree', attempts: 2 });
  assert.equal(group.length, 2);
  // Let all deferred starts settle.
  await new Promise(r => setTimeout(r, 50));
  const { listThreads: listT } = await import('../scripts/dashboard/server/lib/thread-store.js');
  const all = listT(repo).filter(t => group.some(g => g.id === t.id));
  const failed = all.filter(t => t.status === 'failed');
  assert.equal(failed.length, 0, 'no attempt should fail from a double-createWorktree');
  // Each attempt must have its own distinct branch.
  const branches = new Set(all.map(t => t.branch).filter(Boolean));
  assert.equal(branches.size, 2, 'two distinct worktree branches');
});

test('recoverOnBoot keeps the worktree of a needs_review thread', async () => {
  const ws = makeRepo();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'A', mode: 'worktree', planFirst: false });
  await tick();
  fakes[0].session.endTurn('done'); // -> needs_review (git repo)
  await tick();
  assert.equal(readThread(ws, t.id).status, 'needs_review');
  assert.ok(fs.existsSync(path.join(ws, '.worktrees', t.id)));

  const ws2 = { id: 'fw-test1234', directory: ws, model: null, agent: null };
  const wsManager2 = { get: (id) => (id === 'fw-test1234' ? ws2 : null), list: () => [ws2] };
  const mgr2 = new ThreadManager({
    wsManager: wsManager2, projectRoot: ws,
    sessionFactory: (cwd) => new FakeChatManager(cwd),
    settingsOverride: { max_parallel_threads: 3, chat_prompt_timeout_minutes: 0 },
  });
  mgr2.recoverOnBoot(['fw-test1234']);
  assert.equal(readThread(ws, t.id).status, 'needs_review', 'needs_review is not interrupted');
  assert.ok(fs.existsSync(path.join(ws, '.worktrees', t.id)), 'needs_review worktree kept');
});

// C1 (CRITICAL): a failed review turn must NOT destroy the worktree or branch.
// The scenario: worktree thread reaches needs_review, user calls requestChanges,
// the ensuing prompt turn fails (timeout / error). _fail must NOT delete the
// worktree because the user's committed agent work is still there.
test('C1: failed review turn does not destroy the worktree or branch (no data loss)', async () => {
  const repo = makeRepo();
  const { mgr, fakes } = makeManager(repo);
  // Get thread to needs_review with a real change committed in the worktree.
  const t = await mgr.delegate('fw-test1234', { prompt: 'do work', mode: 'worktree', planFirst: false });
  await tick();
  const rec = readThread(repo, t.id);
  // Agent wrote precious work in the worktree.
  fs.writeFileSync(path.join(rec.worktree, 'WORK.md'), 'precious\n');
  fakes[0].session.endTurn('did work');
  await tick();
  assert.equal(readThread(repo, t.id).status, 'needs_review', 'setup: thread in needs_review');

  // Issue requestChanges - this queues a new prompt turn.
  mgr.requestChanges('fw-test1234', t.id, 'redo it');
  await tick();
  assert.equal(readThread(repo, t.id).status, 'running');

  // Force the in-flight turn to fail by calling _fail directly with an error.
  // (FakeSession.prompt() returned an unresolved promise; _fail is the internal
  // path used when _runPrompt's catch fires - same as a timeout would trigger.)
  mgr._fail('fw-test1234', t.id, new Error('simulated prompt timeout'));
  await tick();

  // Worktree directory must still exist - no data loss.
  const wtPath = path.join(repo, '.worktrees', t.id);
  assert.ok(fs.existsSync(wtPath), 'worktree must survive a failed review turn');
  assert.ok(fs.existsSync(path.join(wtPath, 'WORK.md')), 'precious file still in worktree');

  // Branch must still be present.
  const rec2 = readThread(repo, t.id);
  const branchName = rec2.branch.replace('refs/heads/', '');
  const branches = execFileSync('git', ['-C', repo, 'branch', '--list', branchName], { encoding: 'utf8' });
  assert.ok(branches.includes(branchName), 'branch must survive a failed review turn');
});

// M1: delegateAttempts must forward parentId to every sibling.
test('M1: delegateAttempts propagates parentId to all attempt siblings', async () => {
  const repo = makeRepo();
  // Create a parent thread so we have a real parentId.
  const { mgr } = makeManager(repo, { maxParallel: 4 });
  const parent = await mgr.delegate('fw-test1234', { prompt: 'parent', mode: 'worktree', planFirst: false });
  const group = await mgr.delegateAttempts('fw-test1234', {
    prompt: 'try it', mode: 'worktree', attempts: 2, parentId: parent.id,
  });
  assert.equal(group.length, 2);
  for (const t of group) {
    const rec = readThread(repo, t.id);
    assert.equal(rec.parentId, parent.id, `attempt ${rec.title} must carry parentId`);
  }
});

// --- CR1: Result/summary persisted on completion ---

// CODE-29: Pi emits turn_end after EACH model call and agent_end once per
// response. The thread used to finalize on the first turn_end, so its summary was
// the opening line ("I'll create that file.") and it went to review while the
// agent was still working.
test('CODE-29: a response ends on agent_end and its summary is the FINAL assistant message', async () => {
  const ws = tmpWs();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'make a file', mode: 'local', planFirst: false });
  await tick();
  fakes[0].session.step("I'll create that file.");
  await tick();
  const mid = readThread(ws, t.id);
  assert.equal(mid.status, 'running', 'still working after the first model call');
  assert.equal(mid.result, null, 'no result before the response ends');
  fakes[0].session.endTurn('Created hello.txt with one line.');
  await tick();
  const after = readThread(ws, t.id);
  assert.equal(after.status, 'done');
  assert.equal(after.result.summary, 'Created hello.txt with one line.');
  assert.deepEqual(
    readThreadEvents(ws, t.id).filter(e => e.type === 'assistant_message').map(e => e.text),
    ["I'll create that file.", 'Created hello.txt with one line.'],
    'every model call is still recorded in the conversation');
});

test('CODE-29: a silent last model call keeps the last thing the agent SAID as the summary', async () => {
  const ws = tmpWs();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'make a file', mode: 'local', planFirst: false });
  await tick();
  fakes[0].session.step('Done: wrote hello.txt.');
  fakes[0].session.endTurn('');
  await tick();
  assert.equal(readThread(ws, t.id).result.summary, 'Done: wrote hello.txt.');
});

test('CODE-29: a plan that takes several model calls is the FINAL message, proposed once', async () => {
  const ws = tmpWs();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'plan me', mode: 'local', planFirst: true });
  await tick();
  fakes[0].session.step('Let me read the code first.');
  await tick();
  assert.equal(readThread(ws, t.id).status, 'planning');
  fakes[0].session.endTurn('1. step one\n2. step two');
  await tick();
  const after = readThread(ws, t.id);
  assert.equal(after.status, 'awaiting_approval');
  assert.match(after.plan, /step one/);
  assert.equal(readThreadEvents(ws, t.id).filter(e => e.type === 'plan_proposed').length, 1);
});

// CR1-A: agent-narrated execute turn (worktree, git) -> result.source 'agent',
//         summary contains the assistant text, files/added/removed reflect the diff.
test('CR1-A: agent-narrated execute turn -> result.source agent, summary contains text, diff counts set', async () => {
  const repo = makeRepo();
  const { mgr, fakes } = makeManager(repo);
  const t = await mgr.delegate('fw-test1234', { prompt: 'do work', mode: 'worktree', planFirst: false });
  await tick();
  const rec = readThread(repo, t.id);
  // Write a file in the worktree so getThreadDiff returns a real diff.
  fs.writeFileSync(path.join(rec.worktree, 'output.txt'), 'hello\nworld\n');
  // End turn with explicit text (source 'agent').
  fakes[0].session.endTurn('I created output.txt with some content');
  await tick();
  assert.equal(readThread(repo, t.id).status, 'needs_review');
  const result = readThread(repo, t.id).result;
  assert.ok(result, 'result must be persisted');
  assert.equal(result.source, 'agent');
  assert.match(result.summary, /output\.txt|created|content/i);
  assert.ok(result.summary.length > 0);
  assert.ok(typeof result.files === 'number');
  assert.ok(typeof result.added === 'number');
  assert.ok(typeof result.removed === 'number');
  // The file we wrote has 2 non-empty lines.
  assert.ok(result.files >= 1, 'at least 1 file diffed');
  assert.ok(result.added >= 1, 'at least 1 line added');
  // result event emitted
  const events = readThreadEvents(repo, t.id);
  assert.ok(events.some(e => e.type === 'result' && e.source === 'agent'), 'result event persisted');
});

// CR1-B: silent execute turn (no text) with a file change -> result.source 'synthesized',
//         summary matches 'Edited 1 file', added>=1.
test('CR1-B: silent execute turn with file change -> result.source synthesized, summary Edited N file', async () => {
  const repo = makeRepo();
  const { mgr, fakes } = makeManager(repo);
  const t = await mgr.delegate('fw-test1234', { prompt: 'silent work', mode: 'worktree', planFirst: false });
  await tick();
  const rec = readThread(repo, t.id);
  // Write a file change but emit no text from the agent.
  fs.writeFileSync(path.join(rec.worktree, 'changed.txt'), 'line1\nline2\nline3\n');
  fakes[0].session.endTurn(''); // empty text -> no assistant_message
  await tick();
  assert.equal(readThread(repo, t.id).status, 'needs_review');
  const result = readThread(repo, t.id).result;
  assert.ok(result, 'result must be persisted');
  assert.equal(result.source, 'synthesized');
  assert.match(result.summary, /Edited 1 file/);
  assert.ok(result.added >= 1, 'added line count from diff');
  assert.ok(result.files >= 1, 'file count from diff');
});

// CR1-C: plan turn (awaiting_approval) does NOT produce a result.
test('CR1-C: plan turn does not set result (result stays null after planning)', async () => {
  const ws = tmpWs();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'plan me', mode: 'local', planFirst: true });
  await tick();
  fakes[0].session.endTurn('1. step one\n2. step two');
  await tick();
  const after = readThread(ws, t.id);
  assert.equal(after.status, 'awaiting_approval');
  assert.equal(after.result, null, 'plan turn must not produce a result');
});

// CR1-D: local non-git thread, silent turn -> result.source 'synthesized',
//         files 0, summary 'Completed with no file changes.' (no throw).
test('CR1-D: local non-git thread silent turn -> synthesized, files 0, no throw', async () => {
  const ws = tmpWs(); // NOT a git repo
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'quiet', mode: 'local', planFirst: false });
  await tick();
  fakes[0].session.endTurn(''); // silent, no file changes, not a git repo
  await tick();
  const after = readThread(ws, t.id);
  assert.equal(after.status, 'done');
  const result = after.result;
  assert.ok(result, 'result must be persisted');
  assert.equal(result.source, 'synthesized');
  assert.equal(result.files, 0);
  assert.equal(result.summary, 'Completed with no file changes.');
});

// CR1-E (regression for the browser-smoke MEDIUM defect): a WORKTREE thread that
// goes through the DEFAULT plan-first flow (delegate planFirst -> plan turn ends
// with NO files -> approve -> execute turn writes a real file) must compute the
// result against the SAME source the /diff endpoint uses (the worktree). The
// reported bug: result came back files:0 / "Completed with no file changes."
// even though the worktree had the file and /diff showed it.
test('CR1-E: plan-first worktree execute turn -> result reflects the real worktree diff (not 0)', async () => {
  const repo = makeRepo();
  const { mgr, fakes } = makeManager(repo);
  // Default plan-first worktree thread (mirrors the smoke: planFirst defaults true).
  const t = await mgr.delegate('fw-test1234', { prompt: 'add notes', mode: 'worktree', planFirst: true });
  await tick();
  assert.equal(readThread(repo, t.id).status, 'planning');
  // Plan turn ends with NO file changes (planning mode is read-only).
  fakes[0].session.endTurn('1. create NOTES.md\n2. done. Approve?');
  await tick();
  assert.equal(readThread(repo, t.id).status, 'awaiting_approval');

  // Approve -> execute turn. The same live session is reused (purpose flips to execute).
  await mgr.approve('fw-test1234', t.id);
  await tick();
  assert.equal(readThread(repo, t.id).status, 'running');

  // Execute turn writes a real file in the thread's worktree (3 lines added).
  const rec = readThread(repo, t.id);
  assert.ok(rec.worktree, 'worktree must be set on the running record');
  fs.writeFileSync(path.join(rec.worktree, 'NOTES.md'), 'a\nb\nc\n');
  fakes[0].session.endTurn(''); // silent -> synthesized from diff
  await tick();

  assert.equal(readThread(repo, t.id).status, 'needs_review');
  const result = readThread(repo, t.id).result;
  assert.ok(result, 'result must be persisted');
  assert.equal(result.source, 'synthesized');
  assert.equal(result.files, 1, 'result.files must be 1 (NOTES.md), not 0');
  assert.ok(result.added >= 1, 'result.added must reflect the 3 lines, not 0');
  assert.match(result.summary, /Edited 1 file/);

  // The result must match what the /diff endpoint would return for the same thread.
  const { getThreadDiff } = await import('../scripts/dashboard/server/lib/thread-diff-service.js');
  const diff = await getThreadDiff(repo, readThread(repo, t.id));
  const diffFiles = diff.files.length;
  assert.equal(result.files, diffFiles, 'result.files must equal the /diff file count');
});

// CR1-F (ROOT CAUSE of the smoke defect): when the worktree's git index is held
// by a TRANSIENT lock at turn_end time (the live agent session runs concurrent
// git activity in the same worktree), _computeResult's getThreadDiff throws an
// index.lock error. The OLD code swallowed that error and reported files:0 even
// though the file change is real -- exactly what /diff (run later, lock gone)
// shows correctly. The fix must ride out the transient lock so the result
// matches /diff. The lock is released after the first attempt, mirroring a real
// concurrent git op that finishes within a retry window.
test('CR1-F: transient worktree index.lock at turn_end does NOT zero the result (rides out the lock)', async () => {
  const repo = makeRepo();
  const { mgr, fakes } = makeManager(repo);
  const t = await mgr.delegate('fw-test1234', { prompt: 'work', mode: 'worktree', planFirst: false });
  await tick();
  const rec = readThread(repo, t.id);
  assert.ok(rec.worktree, 'worktree set');
  // Real file change in the worktree (2 non-empty lines).
  fs.writeFileSync(path.join(rec.worktree, 'changed.txt'), 'l1\nl2\n');

  // Locate the worktree's git index.lock path and hold the lock, then release it
  // shortly after the turn ends -- emulating a concurrent git process that holds
  // the index for a moment right as the result is computed.
  const gitFile = fs.readFileSync(path.join(rec.worktree, '.git'), 'utf8').trim();
  const gitDir = gitFile.replace(/^gitdir:\s*/, '');
  const lockPath = path.join(gitDir, 'index.lock');
  fs.writeFileSync(lockPath, '');
  // Release the lock from a SEPARATE process after a short delay, mirroring a real
  // concurrent git op finishing. _computeResult blocks the event loop while
  // retrying (correct for a real cross-process lock), so an in-loop setTimeout
  // would never fire -- the releaser MUST be off the main thread.
  const releaser = spawn(process.execPath, [
    '-e',
    `setTimeout(() => { try { require('fs').unlinkSync(process.argv[1]); } catch {} }, 60)`,
    lockPath,
  ], { stdio: 'ignore' });

  fakes[0].session.endTurn(''); // silent -> synthesized; _computeResult runs now, lock held
  // Wait long enough for the lock to release and any retry to land.
  await new Promise(r => setTimeout(r, 400));
  try { releaser.kill(); } catch {}
  try { fs.unlinkSync(lockPath); } catch {}

  const after = readThread(repo, t.id);
  assert.equal(after.status, 'needs_review');
  const result = after.result;
  assert.ok(result, 'result persisted');
  assert.equal(result.files, 1, 'result.files must be 1 despite the transient lock (was 0 before the fix)');
  assert.ok(result.added >= 1, 'result.added must reflect the change despite the lock');
});

// --- CR2: Persisted diff snapshot ---

// CR2-A: worktree thread with a real file change -> needs_review -> merge ->
//         mergedDiff persisted with the file; worktree gone but snapshot survives.
test('CR2-A: merge snapshots diff before worktree destroyed; mergedDiff persists after merge', async () => {
  const repo = makeRepo();
  const { mgr, fakes } = makeManager(repo);
  const t = await mgr.delegate('fw-test1234', { prompt: 'add file', mode: 'worktree', planFirst: false });
  await tick();
  const rec = readThread(repo, t.id);
  // Write a real file change in the worktree so getThreadDiff returns it.
  fs.writeFileSync(path.join(rec.worktree, 'new-feature.txt'), 'content\n');
  fakes[0].session.endTurn('done');
  await tick();
  assert.equal(readThread(repo, t.id).status, 'needs_review');

  // Merge: snapshot must be taken BEFORE mergeWorktree destroys the worktree.
  await mgr.merge('fw-test1234', t.id);
  assert.equal(readThread(repo, t.id).status, 'merged');
  // Worktree is gone.
  assert.ok(!fs.existsSync(path.join(repo, '.worktrees', t.id)), 'worktree removed after merge');

  // mergedDiff must be persisted with at least the new file.
  const afterMerge = readThread(repo, t.id);
  assert.ok(afterMerge.mergedDiff, 'mergedDiff must be set after merge');
  assert.ok(Array.isArray(afterMerge.mergedDiff.files), 'mergedDiff.files is an array');
  assert.ok(afterMerge.mergedDiff.files.length > 0, 'mergedDiff.files is non-empty');
  const paths = afterMerge.mergedDiff.files.map(f => f.path);
  assert.ok(paths.some(p => p.includes('new-feature.txt')), 'new-feature.txt in mergedDiff');
});

// CR2-B: local needs_review thread -> markDone -> mergedDiff captured.
test('CR2-B: markDone snapshots diff for local thread; mergedDiff persists', async () => {
  const repo = makeRepo();
  const { mgr, fakes } = makeManager(repo);
  const t = await mgr.delegate('fw-test1234', { prompt: 'local change', mode: 'local', planFirst: false });
  await tick();
  // Write a real file change in the workspace (local mode).
  fs.writeFileSync(path.join(repo, 'local-change.txt'), 'local\n');
  fakes[0].session.endTurn('done');
  await tick();
  assert.equal(readThread(repo, t.id).status, 'needs_review');

  mgr.markDone('fw-test1234', t.id);
  const afterDone = readThread(repo, t.id);
  assert.equal(afterDone.status, 'done');
  // mergedDiff must be persisted.
  assert.ok(afterDone.mergedDiff, 'mergedDiff must be set after markDone');
  assert.ok(Array.isArray(afterDone.mergedDiff.files), 'mergedDiff.files is an array');
  // local-change.txt is untracked; getThreadDiff for local mode lists untracked files.
  const paths = afterDone.mergedDiff.files.map(f => f.path);
  assert.ok(paths.some(p => p.includes('local-change.txt')), 'local-change.txt captured in mergedDiff');
});

// --- CR3: continue a finished thread (revive + reply seeded from transcript) ---

// CR3-A: continue a MERGED worktree thread -> a FRESH worktree is created, the
//        rebuilt transcript is seeded via seedPiTranscript, status running, a
//        steer event with the continue text is emitted; endTurn -> needs_review
//        with a new result.
test('CR3-A: continue a merged worktree thread creates a fresh worktree, seeds transcript, runs', async () => {
  const repo = makeRepo();
  const { mgr, fakes } = makeManager(repo);
  const t = await mgr.delegate('fw-test1234', { prompt: 'add feature', mode: 'worktree', planFirst: false });
  await tick();
  const rec = readThread(repo, t.id);
  fs.writeFileSync(path.join(rec.worktree, 'feature.txt'), 'v1\n');
  fakes[0].session.endTurn('I added feature.txt');
  await tick();
  assert.equal(readThread(repo, t.id).status, 'needs_review');
  // Merge -> worktree destroyed, thread merged.
  await mgr.merge('fw-test1234', t.id);
  assert.equal(readThread(repo, t.id).status, 'merged');
  assert.ok(!fs.existsSync(path.join(repo, '.worktrees', t.id)), 'worktree gone after merge');

  // Continue the merged thread.
  await mgr.continueThread('fw-test1234', t.id, 'now also add a test');
  await tick();
  const after = readThread(repo, t.id);
  assert.equal(after.status, 'running', 'merged thread revived to running');
  // A fresh worktree was created for the continuation.
  assert.ok(after.worktree, 'thread.worktree is set after continue');
  assert.ok(fs.existsSync(after.worktree), 'a fresh worktree exists on disk');

  // The continue session received the rebuilt transcript via seedPiTranscript.
  const contFake = fakes[fakes.length - 1];
  assert.ok(contFake.history.length >= 2, 'transcript seeded');
  assert.ok(contFake.history.some(m => m.role === 'user' && m.content.includes('add feature')),
    'seed includes the original prompt');
  assert.ok(contFake.history.some(m => m.role === 'assistant' && m.content.includes('feature.txt')),
    'seed includes the prior assistant text');
  // The new user turn was sent as the prompt.
  assert.match(contFake.session.prompts[contFake.session.prompts.length - 1], /now also add a test/);
  // A steer event with the continue text shows the user turn in the conversation.
  const events = readThreadEvents(repo, t.id);
  assert.ok(events.some(e => e.type === 'steer' && e.text === 'now also add a test'),
    'steer event emitted with continue text');

  // End the continuation turn -> needs_review again with a fresh result.
  fs.writeFileSync(path.join(after.worktree, 'feature.test.txt'), 'test\n');
  contFake.session.endTurn('added a test');
  await tick();
  const finished = readThread(repo, t.id);
  assert.equal(finished.status, 'needs_review', 'continuation ends at needs_review (git worktree)');
  assert.ok(finished.result, 'a new result was computed for the continuation turn');
});

// CR3-B: continue a DONE local thread -> cwd is ws.directory (no new worktree),
//        transcript seeded, runs, -> done again.
test('CR3-B: continue a done local thread reuses ws dir, seeds transcript, ends done', async () => {
  const ws = tmpWs(); // NOT a git repo -> local thread completes straight to done
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'do the thing', mode: 'local', planFirst: false });
  await tick();
  fakes[0].session.endTurn('did the thing');
  await tick();
  assert.equal(readThread(ws, t.id).status, 'done');

  await mgr.continueThread('fw-test1234', t.id, 'do a follow-up');
  await tick();
  assert.equal(readThread(ws, t.id).status, 'running');
  const contFake = fakes[fakes.length - 1];
  // Local mode continuation runs in the workspace dir, no worktree.
  assert.equal(contFake.cwd, ws, 'local continue runs in the workspace dir');
  assert.equal(readThread(ws, t.id).worktree, null, 'no worktree for local continue');
  assert.ok(contFake.history.some(m => m.content.includes('do the thing')), 'prompt seeded');
  assert.ok(contFake.history.some(m => m.content.includes('did the thing')), 'assistant text seeded');

  contFake.session.endTurn('follow-up done');
  await tick();
  assert.equal(readThread(ws, t.id).status, 'done', 'local continuation ends done');
});

// CR3-C: continue a needs_review thread whose worktree still exists -> reuses it
//         (no new createWorktree; cwd is the existing worktree path).
test('CR3-C: continue a needs_review thread reuses the existing worktree', async () => {
  const repo = makeRepo();
  const { mgr, fakes } = makeManager(repo);
  const t = await mgr.delegate('fw-test1234', { prompt: 'edit', mode: 'worktree', planFirst: false });
  await tick();
  const rec = readThread(repo, t.id);
  fs.writeFileSync(path.join(rec.worktree, 'x.txt'), 'x\n');
  fakes[0].session.endTurn('did x');
  await tick();
  assert.equal(readThread(repo, t.id).status, 'needs_review');
  const existingWorktree = readThread(repo, t.id).worktree;
  assert.ok(fs.existsSync(existingWorktree));

  await mgr.continueThread('fw-test1234', t.id, 'tweak it');
  await tick();
  const after = readThread(repo, t.id);
  assert.equal(after.status, 'running');
  // Worktree path unchanged -> existing worktree reused.
  assert.equal(after.worktree, existingWorktree, 'existing worktree reused (path unchanged)');
  const contFake = fakes[fakes.length - 1];
  assert.equal(contFake.cwd.replace(/\\/g, '/'), existingWorktree.replace(/\\/g, '/'),
    'continue session runs in the existing worktree');
});

// CR3-D: continueThread on a RUNNING thread -> throws (use steer for live threads).
test('CR3-D: continueThread on a running thread throws /steer/', async () => {
  const ws = tmpWs();
  const { mgr } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'long job', mode: 'local', planFirst: false });
  await tick();
  assert.equal(readThread(ws, t.id).status, 'running');
  await assert.rejects(() => mgr.continueThread('fw-test1234', t.id, 'more'), /steer/i);
});

// CR3-E: continueThread with empty text throws.
test('CR3-E: continueThread requires non-empty text', async () => {
  const ws = tmpWs();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'x', mode: 'local', planFirst: false });
  await tick();
  fakes[0].session.endTurn('done');
  await tick();
  assert.equal(readThread(ws, t.id).status, 'done');
  await assert.rejects(() => mgr.continueThread('fw-test1234', t.id, '   '), /text is required/i);
});

// CR3-RACE: two concurrent continueThread calls on the same terminal thread must
// not create two sessions. The second call must arrive while the first has NOT
// yet awaited anything (so both calls read status 'merged' before either flips
// it), which is exactly the race this test witnesses.
//
// Expect: exactly ONE session created (fakes grows by 1), exactly ONE call
// succeeds, the other rejects with /steer/, and exactly ONE steer event on disk.
//
// RED before fix: sessionFactory called TWICE (two sessions) because status was
// flipped to 'running' only AFTER the first await (_registerLiveSession), so
// the second call also passed the CONTINUABLE guard and created its own session.
test('CR3-RACE: two concurrent continueThread calls - exactly one session, one succeeds, one rejects with steer', async () => {
  const ws = tmpWs(); // NOT a git repo -> local mode (no worktree needed, simpler)
  // Build a manager where we count how many times sessionFactory is called.
  let sessionCount = 0;
  const fakes = [];
  const wsDir = ws;
  const wsObj = { id: 'fw-test1234', directory: wsDir, model: null, agent: null };
  const wsManager = { get: (id) => (id === 'fw-test1234' ? wsObj : null), list: () => [wsObj] };
  const mgr = new ThreadManager({
    wsManager,
    projectRoot: wsDir,
    sessionFactory: (cwd, thread) => {
      sessionCount++;
      const f = new FakeChatManager(cwd);
      fakes.push(f);
      return f;
    },
    settingsOverride: { max_parallel_threads: 3, chat_prompt_timeout_minutes: 0 },
  });

  // Create and complete a thread so it is in 'done' (CONTINUABLE).
  const t = await mgr.delegate('fw-test1234', { prompt: 'initial work', mode: 'local', planFirst: false });
  await tick();
  fakes[0].session.endTurn('did initial work');
  await tick();
  assert.equal(readThread(ws, t.id).status, 'done', 'setup: thread must be done before continue');
  const sessionsBefore = sessionCount; // should be 1 (the initial delegate)

  // Fire two concurrent continueThread calls WITHOUT awaiting either before
  // launching the second. This is the race: both calls read status 'done' before
  // the first flip can happen.
  const results = await Promise.allSettled([
    mgr.continueThread('fw-test1234', t.id, 'follow-up A'),
    mgr.continueThread('fw-test1234', t.id, 'follow-up B'),
  ]);

  // Wait a tick for any fire-and-forget paths to settle.
  await tick();

  const fulfilled = results.filter(r => r.status === 'fulfilled');
  const rejected = results.filter(r => r.status === 'rejected');

  // Exactly one session must have been created for the continuation (not two).
  const newSessions = sessionCount - sessionsBefore;
  assert.equal(newSessions, 1, `RED->GREEN: exactly 1 new session created (got ${newSessions})`);

  // Exactly one call succeeds and the other fails with /steer/.
  assert.equal(fulfilled.length, 1, 'exactly one continueThread call must succeed');
  assert.equal(rejected.length, 1, 'exactly one continueThread call must be rejected');
  assert.match(rejected[0].reason.message, /steer/i,
    'losing call must be rejected with the steer-for-live-thread error');

  // Exactly one steer event on disk (the winning call's text).
  const events = readThreadEvents(ws, t.id);
  const steerEvents = events.filter(e => e.type === 'steer');
  assert.equal(steerEvents.length, 1, 'exactly one steer event recorded on disk');

  // Thread status is running (the winner claimed it).
  assert.equal(readThread(ws, t.id).status, 'running', 'thread status is running after the race');
});

test('a done assistant event accumulates usage onto the thread and emits cost_update', async () => {
  const ws = tmpWs();
  const { mgr, fakes } = makeManager(ws);
  const t = await mgr.delegate('fw-test1234', { prompt: 'do it', mode: 'local', planFirst: false });
  await tick();
  const usage = { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, totalTokens: 150,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.002 } };
  fakes[0].session.emitDoneWithUsage(usage, 'done it');
  await tick();
  const after = readThread(ws, t.id);
  assert.equal(after.cost.totalTokens, 150);
  assert.equal(after.cost.turns, 1);
  assert.ok(Math.abs(after.cost.totalUsd - 0.002) < 1e-9);
  const events = readThreadEvents(ws, t.id);
  assert.ok(events.some((e) => e.type === 'cost_update' && e.cost.totalTokens === 150));
});

test('thread cost feeds daily budget and analytics stats on completion', async () => {
  const ws = tmpWs(); // non-git -> local thread completes straight to done
  const memoryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'th-mem-'));
  const { mgr, fakes } = makeManager(ws, { memoryDir });
  const t = await mgr.delegate('fw-test1234', { prompt: 'do it', mode: 'local', planFirst: false });
  await tick();
  const usage = { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, totalTokens: 150,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.002 } };
  fakes[0].session.emitDoneWithUsage(usage, 'done it');
  await tick();
  assert.equal(readThread(ws, t.id).status, 'done');
  const eventsPath = path.join(memoryDir, 'events.jsonl');
  const lines = fs.readFileSync(eventsPath, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const stats = lines.filter(e => e.type === 'stats' && e.task === `thread:${t.id}`);
  assert.equal(stats.length, 1, 'exactly one stats entry for the thread');
  assert.equal(stats[0].tokens.input, 100);
  assert.equal(stats[0].tokens.output, 50);
  assert.ok(Math.abs(stats[0].cost - 0.002) < 1e-9);
  const dailyPath = path.join(memoryDir, 'daily_cost.json');
  const daily = JSON.parse(fs.readFileSync(dailyPath, 'utf8'));
  assert.ok(Math.abs(daily.total_usd - 0.002) < 1e-9);
});

test('a zero-cost (free model) completion still logs its token usage', async () => {
  const ws = tmpWs(); // non-git -> local thread completes straight to done
  const memoryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'th-mem-'));
  const { mgr, fakes } = makeManager(ws, { memoryDir });
  const t = await mgr.delegate('fw-test1234', { prompt: 'do it', mode: 'local', planFirst: false });
  await tick();
  fakes[0].session.emitDoneWithUsage({ input: 120, output: 40, cacheRead: 0, cacheWrite: 0, totalTokens: 160,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, 'free run');
  await tick();
  assert.equal(readThread(ws, t.id).status, 'done');
  const lines = fs.readFileSync(path.join(memoryDir, 'events.jsonl'), 'utf8')
    .trim().split('\n').map(l => JSON.parse(l));
  const stats = lines.filter(e => e.type === 'stats' && e.task === `thread:${t.id}`);
  assert.equal(stats.length, 1, 'token-only stats entry logged');
  assert.equal(stats[0].tokens.input, 120);
  assert.equal(stats[0].tokens.output, 40);
  assert.equal(stats[0].cost, 0);
  assert.ok(!fs.existsSync(path.join(memoryDir, 'daily_cost.json')), 'no daily budget bump for zero USD');
});

test('re-completion logs only the cost delta (no double count in stats or daily budget)', async () => {
  const ws = tmpWs(); // non-git -> local thread completes straight to done
  const memoryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'th-mem-'));
  const { mgr, fakes } = makeManager(ws, { memoryDir });
  const t = await mgr.delegate('fw-test1234', { prompt: 'do it', mode: 'local', planFirst: false });
  await tick();
  fakes[0].session.emitDoneWithUsage({ input: 100, output: 50, cacheRead: 0, cacheWrite: 0, totalTokens: 150,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.002 } }, 'first');
  await tick();
  assert.equal(readThread(ws, t.id).status, 'done');
  // Revive the finished thread and complete a second turn (cost grows cumulatively).
  await mgr.continueThread('fw-test1234', t.id, 'keep going');
  await tick();
  fakes[1].session.emitDoneWithUsage({ input: 200, output: 80, cacheRead: 0, cacheWrite: 0, totalTokens: 280,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.003 } }, 'second');
  await tick();
  const after = readThread(ws, t.id);
  assert.equal(after.status, 'done');
  assert.ok(Math.abs(after.cost.totalUsd - 0.005) < 1e-9, 'cumulative cost on thread');
  const lines = fs.readFileSync(path.join(memoryDir, 'events.jsonl'), 'utf8')
    .trim().split('\n').map(l => JSON.parse(l));
  const stats = lines.filter(e => e.type === 'stats' && e.task === `thread:${t.id}`);
  assert.equal(stats.length, 2, 'one stats entry per completion');
  const summed = stats.reduce((s, e) => s + e.cost, 0);
  assert.ok(Math.abs(summed - 0.005) < 1e-9, 'stats deltas sum to the final total (no double count)');
  const daily = JSON.parse(fs.readFileSync(path.join(memoryDir, 'daily_cost.json'), 'utf8'));
  assert.ok(Math.abs(daily.total_usd - 0.005) < 1e-9, 'daily budget equals the final total');
  assert.ok(Math.abs(after.costLogged.totalUsd - 0.005) < 1e-9, 'watermark advanced');
});

test('a failed thread still logs its spend (status failed)', async () => {
  const ws = tmpWs();
  const memoryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'th-mem-'));
  const { mgr, fakes } = makeManager(ws, { memoryDir });
  const t = await mgr.delegate('fw-test1234', { prompt: 'do it', mode: 'local', planFirst: false });
  await tick();
  // Accrue usage WITHOUT ending the turn, then fail the thread mid-flight.
  fakes[0].session.emit({
    type: 'message_update',
    assistantMessageEvent: { type: 'done', reason: 'stop', message: { role: 'assistant',
      usage: { input: 60, output: 30, cacheRead: 0, cacheWrite: 0, totalTokens: 90,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.004 } } } },
  });
  mgr._fail('fw-test1234', t.id, new Error('boom'));
  await tick();
  assert.equal(readThread(ws, t.id).status, 'failed');
  const lines = fs.readFileSync(path.join(memoryDir, 'events.jsonl'), 'utf8')
    .trim().split('\n').map(l => JSON.parse(l));
  const stats = lines.filter(e => e.type === 'stats' && e.task === `thread:${t.id}`);
  assert.equal(stats.length, 1, 'failed run logged once');
  assert.equal(stats[0].status, 'failed');
  assert.ok(Math.abs(stats[0].cost - 0.004) < 1e-9);
  const daily = JSON.parse(fs.readFileSync(path.join(memoryDir, 'daily_cost.json'), 'utf8'));
  assert.ok(Math.abs(daily.total_usd - 0.004) < 1e-9);
});
