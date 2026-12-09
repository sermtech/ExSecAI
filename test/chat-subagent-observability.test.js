import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { ChatSessionManager } from '../scripts/dashboard/server/lib/agent-chat.js';
import { createSharedAgentTools } from '../scripts/supervisor/shared-agent-tools.js';

/**
 * Chat subagents were spawned with a null trace logger and a null registry, so
 * the three things that already existed to watch them -- SubagentPanel, the
 * `subtask_*` trace events it derives from, and POST /api/tasks/subagents/:id/kill
 * -- saw nothing from chat. Nobody could tell how far a chat subagent had got,
 * what it was doing, or stop it; the runId needed for the kill appeared only in
 * the server console.
 *
 * What is pinned here is the WIRING, not spawnSubagent itself: that the manager
 * hands the spawn primitive a real trace logger and a real registry, and that
 * the events reach a subscriber in the envelope the client already renders. The
 * spawn function is injected, matching how task-planning/multi-agent/evaluation
 * all take it -- a real one would need a live Pi session and a model.
 */

function freshRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'chat-subagent-'));
}

/**
 * Drive the manager's bound spawn function and capture the arguments it passes
 * through to the spawn primitive. Returns { args, events, root }.
 */
async function runSpawn(overrides = {}) {
  const root = freshRoot();
  let args = null;
  const mgr = new ChatSessionManager(root, {
    spawnSubagent: (...a) => { args = a; return Promise.resolve('summary text'); },
    ...overrides,
  });
  const events = [];
  mgr.onSubagentEvent((e) => events.push(e));

  const opts = mgr._buildSubagentOptions();
  const result = await opts.spawnSubagentFn('do the thing', 'some context', 12, null, null);
  return { args, events, root, opts, result, mgr };
}

/** spawnSubagent's positional signature -- see scripts/supervisor/subagent.js. */
const ARG = { memoryDir: 6, registry: 7, getAdvancedSetting: 8, traceLogger: 9, modelOverride: 10, roots: 12 };

// 2026-10-17: the subagent got its folders from process.cwd() (the repo, inside
// the dashboard), and a workspace chat banked subagent spend into
// <workspace>/MEMORY. The chat now hands the primitive explicit roots.
describe('chat subagent roots', () => {
  it('a main chat passes its own root as both workDir and dataRoot', async () => {
    const { args, root } = await runSpawn();
    assert.deepEqual(args[ARG.roots], { workDir: root, dataRoot: root });
  });

  it('a workspace chat works in its folder but banks and registers in the data root', async () => {
    const dataRoot = freshRoot();
    const { args, root } = await runSpawn({ dataRoot });
    assert.deepEqual(args[ARG.roots], { workDir: root, dataRoot });
    assert.equal(args[ARG.memoryDir], path.join(dataRoot, 'MEMORY'));
    assert.equal(args[ARG.registry].storePath, path.join(dataRoot, 'MEMORY', 'subagent-registry.json'));
  });

  it('honours subagents_use_parent_model (the chat copy used to ignore it)', async () => {
    const root = freshRoot();
    fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
    fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify({ subagents_use_parent_model: false }));
    let args = null;
    const mgr = new ChatSessionManager(root, { spawnSubagent: (...a) => { args = a; return Promise.resolve('ok'); } });
    await mgr._buildSubagentOptions().spawnSubagentFn('g', 'c', 3, null, { provider: 'hub', id: 'parent' });
    assert.equal(args[ARG.modelOverride], null);
  });
});

// 2026-10-18: `subagents_use_parent_model` (default on) never did anything: no
// spawner told the shared tool which model the CALLING session runs, so the
// parent branch of resolveSubagentModel was dead. These drive the real chain:
// the manager's options -> the shared spawn_subagent tool -> the spawn primitive.
describe('chat subagent parent model', () => {
  const PARENT = { provider: 'hub', id: 'x/y' }; // ids can contain slashes

  /** Run spawn_subagent from a chat whose live session runs `liveModel`; return the tier the primitive got. */
  async function spawnFromChat({ settings = {}, liveModel = PARENT, toolArgs = {}, beforeSpawn = null } = {}) {
    const root = freshRoot();
    fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
    fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'),
      JSON.stringify({ subagents_enabled: true, subagents_in_chat: true, ...settings }));
    let args = null;
    const mgr = new ChatSessionManager(root, { spawnSubagent: (...a) => { args = a; return Promise.resolve('ok'); } });
    mgr._agentSession = { model: liveModel };
    const opts = mgr._buildSubagentOptions();
    const tools = createSharedAgentTools(root, { env: opts.env, spawnSubagentFn: opts.spawnSubagentFn, getParentModel: opts.getParentModel });
    const tool = tools.find((t) => t.name === 'spawn_subagent');
    assert.ok(tool, 'spawn_subagent must be offered');
    if (beforeSpawn) beforeSpawn(mgr);
    await tool.execute('call-1', { goal: 'g', context: 'c', ...toolArgs });
    return args[ARG.modelOverride];
  }

  it('setting on: a subagent without a model argument runs on the live session model', async () => {
    const tier = await spawnFromChat();
    assert.equal(tier.spec, 'hub/x/y');
    assert.match(tier.source, /subagents_use_parent_model/);
  });

  it('setting off: the parent model is ignored', async () => {
    assert.equal(await spawnFromChat({ settings: { subagents_use_parent_model: false } }), null);
  });

  it('an explicit model argument still wins over the parent model', async () => {
    const tier = await spawnFromChat({ toolArgs: { model: 'hub/explicit' } });
    assert.equal(tier.spec, 'hub/explicit');
  });

  it('reads the model AT SPAWN TIME: a mid-conversation switch is honoured', async () => {
    const tier = await spawnFromChat({ beforeSpawn: (mgr) => { mgr._agentSession = { model: { provider: 'hub', id: 'switched' } }; } });
    assert.equal(tier.spec, 'hub/switched');
  });

  it('no live session: no parent model (the cascade decides)', async () => {
    assert.equal(await spawnFromChat({ beforeSpawn: (mgr) => { mgr._agentSession = null; } }), null);
  });
});

describe('chat subagent observability', () => {
  it('declares the chat environment so the settings gate can find subagents_in_chat', async () => {
    const { opts } = await runSpawn();
    assert.equal(opts.env, 'chat');
  });

  it('passes a trace logger to the spawn primitive instead of null', async () => {
    const { args } = await runSpawn();
    assert.ok(args, 'the injected spawn function must have been called');
    assert.ok(args[ARG.traceLogger], 'chat spawned a subagent with no trace logger');
    assert.equal(typeof args[ARG.traceLogger].logEvent, 'function');
  });

  it('passes a subagent registry to the spawn primitive instead of null', async () => {
    const { args } = await runSpawn();
    assert.ok(args[ARG.registry], 'chat spawned a subagent with no registry');
    assert.equal(typeof args[ARG.registry].register, 'function');
  });

  it('passes the chat MEMORY dir so the subagent ledger writes have a directory', async () => {
    const { args, root } = await runSpawn();
    assert.equal(args[ARG.memoryDir], path.join(root, 'MEMORY'));
  });

  it('points the registry at the same MEMORY ledger the supervisor writes', async () => {
    const { args, root } = await runSpawn();
    assert.equal(args[ARG.registry].storePath, path.join(root, 'MEMORY', 'subagent-registry.json'));
  });

  it('delivers trace events to subscribers in the envelope the client renders', async () => {
    const { args, events } = await runSpawn();
    const trace = args[ARG.traceLogger];

    trace.logEvent('subtask_spawn', { subagentId: 'sub-1', goal: 'g', maxSteps: 12, depth: 0 });

    assert.equal(events.length, 1);
    const evt = events[0];
    assert.equal(evt.type, 'subtask_spawn');
    assert.equal(evt.subagentId, 'sub-1');
    assert.equal(evt.task, 'chat');
    assert.equal(evt.seq, 0);
    assert.equal(typeof evt.ts, 'string');
    assert.equal(typeof evt.elapsedMs, 'number');
  });

  it('stops delivering after unsubscribe', async () => {
    const { args, mgr } = await runSpawn();
    const seen = [];
    const off = mgr.onSubagentEvent((e) => seen.push(e));
    args[ARG.traceLogger].logEvent('subtask_activity', { subagentId: 'sub-1', step: 1 });
    off();
    args[ARG.traceLogger].logEvent('subtask_activity', { subagentId: 'sub-1', step: 2 });
    assert.equal(seen.length, 1);
  });

  it('a throwing subscriber cannot break the subagent it is only watching', async () => {
    const { args, mgr } = await runSpawn();
    mgr.onSubagentEvent(() => { throw new Error('subscriber blew up'); });
    assert.doesNotThrow(() => {
      args[ARG.traceLogger].logEvent('subtask_complete', { subagentId: 'sub-1', outcome: 'completed' });
    });
  });

  it('still returns the subagent summary to the caller', async () => {
    const { result } = await runSpawn();
    assert.equal(result, 'summary text');
  });
});
