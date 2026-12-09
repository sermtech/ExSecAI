import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { makeFakeBackend as makeEchoBackend } from '../scripts/core/agent-backend.js';
import { RICH_UI_BLOCK } from '../scripts/core/rich-ui.js';

// Every turn outside fast mode now starts with the Rich UI block (core/rich-ui.js), and
// the fake echoes and records the exact text it was sent. These tests are about
// context, transcripts, rewind and fork, so the fake drops the block before it echoes;
// the block's own injection is pinned in test/rich-ui.test.js.
function makeFakeBackend(options) {
  const b = makeEchoBackend(options);
  const prompt = b.prompt.bind(b);
  b.prompt = (input) => prompt({ ...input, text: input.text.replace(RICH_UI_BLOCK, '') });
  return b;
}
import { WorkspaceAgentManager } from '../scripts/dashboard/server/lib/workspace-agent-manager.js';
import { readAgentEvents, listAgentChats } from '../scripts/dashboard/server/lib/agent-store.js';

/** Let the clock move, so two chats created back to back differ in createdAt. */
const tick = () => new Promise((r) => setTimeout(r, 5));

function tmpWs() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ws-agent-'));
}

// Backend script that streams text AND a tool start/end so tool persistence is covered.
function toolScript(input) {
  return [
    { type: 'text_delta', delta: input.text },
    { type: 'tool_start', stepId: 's-0', tool: 'bash' },
    { type: 'tool_end', stepId: 's-0', outcome: 'ok' },
    { type: 'turn_end', text: `re:${input.text}` },
    // Both real backends end a response with agent_end; the manager ends the
    // turn there (Pi emits turn_end per model call).
    { type: 'agent_end' },
  ];
}

function makeDeps(dir) {
  const backends = [];
  const backendFactory = () => {
    const b = makeFakeBackend({ script: toolScript });
    backends.push(b);
    return b;
  };
  const wsManager = {
    get(id) { return { id, directory: dir }; },
  };
  const delegateCalls = [];
  const threadManager = {
    async delegate(workspaceId, args) {
      delegateCalls.push({ workspaceId, args });
      return { id: 'th-fake-0001' };
    },
  };
  // Inject a no-op memorySearch so these tests stay hermetic (never load the
  // real LanceDB-backed singleton via the manager's default wrapper).
  const memorySearch = async () => [];
  return { backendFactory, wsManager, threadManager, backends, delegateCalls, memorySearch, projectRoot: dir };
}

/** Wait for a turn started off the queue: it reads MEMORY.md from disk before the backend. */
async function until(done, ms = 2000) {
  const end = Date.now() + ms;
  while (!done() && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
}

test('prompt appends a user_message then (via subscription) an assistant_message', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  await mgr.prompt('ws1', null, { text: 'hello' });
  const entry = await mgr.getOrCreateAgent('ws1');
  const events = readAgentEvents(dir, entry.chatId);
  const types = events.map(e => e.type);
  assert.ok(types.includes('user_message'), 'user_message persisted');
  assert.ok(types.includes('assistant_message'), 'assistant_message persisted');
  assert.ok(types.includes('tool'), 'tool line persisted');
  const user = events.find(e => e.type === 'user_message');
  assert.equal(user.text, 'hello');
  const assistant = events.find(e => e.type === 'assistant_message');
  assert.equal(assistant.text, 're:hello');
});

test('subscribe receives streamed events', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  const seen = [];
  const unsub = mgr.subscribe('ws1', '*', (e) => seen.push(e.type));
  await mgr.prompt('ws1', null, { text: 'hi' });
  assert.ok(seen.includes('text_delta'));
  assert.ok(seen.includes('tool_start'));
  assert.ok(seen.includes('turn_end'));
  unsub();
});

test('a * subscriber receives a chat created after it subscribed', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  const seen = [];
  const unsub = mgr.subscribe('ws1', '*', (e) => seen.push(e.type));
  await mgr.getOrCreateAgent('ws1');
  const fresh = await mgr.createChat('ws1', { backend: 'pi' });
  seen.length = 0;
  await mgr.prompt('ws1', fresh.id, { text: 'after-create' });
  assert.ok(seen.includes('text_delta'), 'streamed events of the new chat reach the earlier subscriber');
  assert.ok(seen.includes('turn_end'));
  unsub();
});

test('createChat returns a new chat distinct from the first, and it becomes the default', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  const entry = await mgr.getOrCreateAgent('ws1');
  const firstId = entry.chatId;
  await tick(); // createdAt has millisecond resolution; newest must be unambiguous
  const created = await mgr.createChat('ws1', { backend: 'pi' });
  assert.notEqual(created.id, firstId);
  assert.equal(mgr.defaultChatId('ws1'), created.id, 'newest non-archived chat is the default');
  const after = await mgr.getOrCreateAgent('ws1');
  assert.equal(after.chatId, created.id);
});

test('the default chat skips archived chats', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  const older = (await mgr.getOrCreateAgent('ws1')).chatId;
  await tick();
  const newer = (await mgr.createChat('ws1', { backend: 'pi' })).id;
  await mgr.updateChat('ws1', newer, { archived: true });
  assert.equal(mgr.defaultChatId('ws1'), older);
});

test('the default chat is the most recently UPDATED one, not the newest created (V1, 2026-10-29)', async () => {
  const dir = tmpWs();
  const mgr = new WorkspaceAgentManager(makeDeps(dir));
  const older = (await mgr.getOrCreateAgent('ws1')).chatId;
  await tick();
  const newer = (await mgr.createChat('ws1', { backend: 'pi' })).id;
  await tick();
  await mgr.prompt('ws1', older, { text: 'the chat in use' });
  assert.equal(mgr.defaultChatId('ws1'), older, 'the chat last spoken in is the default');
  assert.deepEqual(listAgentChats(dir).map((c) => c.id), [newer, older], 'list ORDER stays newest-created');
});

test('a pinned chat stays the default over a more recently updated one', async () => {
  const dir = tmpWs();
  const mgr = new WorkspaceAgentManager(makeDeps(dir));
  const pinned = (await mgr.getOrCreateAgent('ws1')).chatId;
  await mgr.updateChat('ws1', pinned, { pinned: true });
  await tick();
  const other = (await mgr.createChat('ws1', { backend: 'pi' })).id;
  await tick();
  await mgr.prompt('ws1', other, { text: 'busier' });
  assert.equal(mgr.defaultChatId('ws1'), pinned);
});

test('getOrCreateAgent with an unknown chat id throws', async () => {
  const deps = makeDeps(tmpWs());
  const mgr = new WorkspaceAgentManager(deps);
  await assert.rejects(() => mgr.getOrCreateAgent('ws1', 'ac-missing-xyz'), /Agent chat not found/);
  await assert.rejects(() => mgr.openChat('ws1', 'ac-missing-xyz'), /Agent chat not found/);
});

test('subscribe without a chat id or * is refused (fail-fast)', () => {
  const mgr = new WorkspaceAgentManager(makeDeps(tmpWs()));
  assert.throws(() => mgr.subscribe('ws1', () => {}), /chat id or '\*'/);
});

test('openChat seeds the backend with the rebuilt transcript', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  // Build a chat with some history.
  await mgr.prompt('ws1', null, { text: 'turn one' });
  const entry = await mgr.getOrCreateAgent('ws1');
  const chatId = entry.chatId;
  // Drop its entry (as a restart would), then reopen it: openChat must rebuild
  // and seed. A chat whose entry is still live is returned as is.
  await mgr.createChat('ws1', { backend: 'pi' });
  await mgr.dispose('ws1', chatId);
  const seededBackends = [];
  // wrap seedTranscript on subsequently-built backends (patch the manager's factory)
  const origFactory = mgr.backendFactory;
  mgr.backendFactory = (...a) => {
    const b = origFactory(...a);
    const origSeed = b.seedTranscript.bind(b);
    b.seedTranscript = (msgs) => { seededBackends.push(msgs); return origSeed(msgs); };
    return b;
  };
  await mgr.openChat('ws1', chatId);
  assert.equal(seededBackends.length, 1, 'seedTranscript called once');
  assert.deepEqual(seededBackends[0].map(({ role, content }) => ({ role, content })), [
    { role: 'user', content: 'turn one' },
    { role: 'assistant', content: 're:turn one' },
  ]);
});

test('getTranscript returns the full agent-store transcript and stays current across turns', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  await mgr.prompt('ws1', null, { text: 'one' });
  assert.deepEqual((await mgr.getTranscript('ws1')).map(({ role, content }) => ({ role, content })), [
    { role: 'user', content: 'one' },
    { role: 'assistant', content: 're:one' },
  ], 'transcript reflects the first turn');
  // A second live turn must be reflected too (the source of truth is the
  // agent-store, not a stale snapshot seeded at entry-build time).
  await mgr.prompt('ws1', null, { text: 'two' });
  assert.deepEqual((await mgr.getTranscript('ws1')).map(({ role, content }) => ({ role, content })), [
    { role: 'user', content: 'one' },
    { role: 'assistant', content: 're:one' },
    { role: 'user', content: 'two' },
    { role: 'assistant', content: 're:two' },
  ], 'transcript stays current across live turns (not stale)');
});

/** Let the async Changes computation (started at agent_end) finish and emit. */
const settle = () => new Promise((r) => setTimeout(r, 15));

test('emits ONE changes event per response, computed for the workspace record', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const fakeDiff = { kind: 'code', base: 'HEAD', files: [{ path: 'x.js', added: 3, removed: 1, binary: false, patch: '@@' }] };
  const calls = [];
  deps.computeChanges = async (workspace, opts) => { calls.push({ workspace, opts }); return fakeDiff; };
  const mgr = new WorkspaceAgentManager(deps);
  const changes = [];
  mgr.subscribe('ws1', '*', (e) => { if (e.type === 'changes') changes.push(e); });
  await mgr.prompt('ws1', null, { text: 'edit a file' });
  await settle();
  assert.equal(changes.length, 1, 'exactly one changes event after the response');
  assert.deepEqual(changes[0].diff, fakeDiff);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].workspace, { id: 'ws1', directory: dir });
  assert.deepEqual(calls[0].opts, { touched: [] }, 'bash is not a write/edit tool');
});

test('a multi-step response (turn_end per model call) computes Changes ONCE, at agent_end', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  deps.backendFactory = () => makeFakeBackend({ script: (input) => [
    { type: 'turn_end', text: 'step 1' },
    { type: 'turn_end', text: 'step 2' },
    { type: 'turn_end', text: `re:${input.text}` },
    { type: 'agent_end' },
  ] });
  let calls = 0;
  deps.computeChanges = async () => { calls++; return { kind: 'code', base: 'HEAD', files: [] }; };
  const mgr = new WorkspaceAgentManager(deps);
  mgr.subscribe('ws1', '*', () => {});
  await mgr.prompt('ws1', null, { text: 'go' });
  await settle();
  assert.equal(calls, 1, 'three model calls, one response, one computation');
});

test('no live subscriber -> Changes is not computed at all', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  let calls = 0;
  deps.computeChanges = async () => { calls++; return { kind: 'code', base: 'HEAD', files: [] }; };
  const mgr = new WorkspaceAgentManager(deps);
  await mgr.prompt('ws1', null, { text: 'hi' });
  await settle();
  assert.equal(calls, 0);
});

test('changes event is emitted AFTER the turn_end (assistant first, then diff)', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  deps.computeChanges = async () => ({ kind: 'code', base: 'HEAD', files: [] });
  const mgr = new WorkspaceAgentManager(deps);
  const order = [];
  mgr.subscribe('ws1', '*', (e) => { if (e.type === 'turn_end' || e.type === 'changes') order.push(e.type); });
  await mgr.prompt('ws1', null, { text: 'hi' });
  await settle();
  assert.deepEqual(order, ['turn_end', 'changes']);
});

test('a failing computeChanges does not break the stream (logs, emits empty diff)', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  deps.computeChanges = async () => { throw new Error('git index.lock'); };
  const mgr = new WorkspaceAgentManager(deps);
  const changes = [];
  mgr.subscribe('ws1', '*', (e) => { if (e.type === 'changes') changes.push(e); });
  await mgr.prompt('ws1', null, { text: 'hi' });
  await settle();
  assert.equal(changes.length, 1);
  assert.deepEqual(changes[0].diff, { base: null, files: [] });
});

test('overlapping computations for one chat: one in flight, later requests coalesce into one', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const releases = [];
  let inFlight = 0;
  let maxInFlight = 0;
  deps.computeChanges = () => new Promise((resolve) => {
    inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
    releases.push(() => { inFlight--; resolve({ kind: 'code', base: 'HEAD', files: [] }); });
  });
  const mgr = new WorkspaceAgentManager(deps);
  const changes = [];
  mgr.subscribe('ws1', '*', (e) => { if (e.type === 'changes') changes.push(e); });
  await mgr.prompt('ws1', null, { text: 'one' });
  await mgr.prompt('ws1', null, { text: 'two' });
  await mgr.prompt('ws1', null, { text: 'three' });
  await settle();
  assert.equal(releases.length, 1, 'only the first computation started');
  releases[0]();
  await settle();
  assert.equal(releases.length, 2, 'the two later requests coalesced into ONE follow-up run');
  releases[1]();
  await settle();
  assert.equal(releases.length, 2);
  assert.equal(maxInFlight, 1);
  assert.equal(changes.length, 2);
});

test('touched paths come from write/edit tool_start inputs (pi + claude-code), deduped and workspace-relative', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  deps.backendFactory = () => makeFakeBackend({ script: (input) => input.text === 'again' ? [
    { type: 'turn_end', text: 'nothing written' },
    { type: 'agent_end' },
  ] : [
    { type: 'tool_start', stepId: '1', tool: 'write', input: { path: 'notes/a.md', content: 'x' } },
    { type: 'tool_start', stepId: '2', tool: 'edit', input: { path: 'notes/a.md', edits: [] } },
    { type: 'tool_start', stepId: '3', tool: 'Write', input: { file_path: path.join(dir, 'b.md'), content: 'x' } },
    { type: 'tool_start', stepId: '4', tool: 'Edit', input: { file_path: path.join(dir, 'sub', 'c.md') } },
    { type: 'tool_start', stepId: '5', tool: 'MultiEdit', input: { file_path: path.join(dir, 'b.md'), edits: [] } },
    { type: 'tool_start', stepId: '6', tool: 'NotebookEdit', input: { notebook_path: 'n.ipynb' } },
    { type: 'tool_start', stepId: '7', tool: 'bash', input: { command: 'echo > shell.txt' } },
    { type: 'tool_start', stepId: '8', tool: 'Write', input: null },
    { type: 'turn_end', text: 'done' },
    { type: 'agent_end' },
  ] });
  const seen = [];
  deps.computeChanges = async (_ws, opts) => { seen.push(opts.touched); return { kind: 'documents', base: null, files: [] }; };
  const mgr = new WorkspaceAgentManager(deps);
  mgr.subscribe('ws1', '*', () => {});
  await mgr.prompt('ws1', null, { text: 'go' });
  await settle();
  assert.deepEqual(seen, [['notes/a.md', 'b.md', 'sub/c.md', 'n.ipynb']]);
  // The next response starts with an empty touched list (per response, not cumulative).
  await mgr.prompt('ws1', null, { text: 'again' });
  await settle();
  assert.deepEqual(seen[1], []);
});

test('runAsTask calls threadManager.delegate with source:agent and the given mode', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  const res = await mgr.runAsTask('ws1', { prompt: 'do the thing', mode: 'local' });
  assert.equal(res.id, 'th-fake-0001');
  assert.equal(deps.delegateCalls.length, 1);
  const call = deps.delegateCalls[0];
  assert.equal(call.workspaceId, 'ws1');
  assert.equal(call.args.prompt, 'do the thing');
  assert.equal(call.args.mode, 'local');
  assert.equal(call.args.source, 'agent');
  assert.equal(call.args.planFirst, false);
});

test('runAsTask defaults mode to worktree', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  await mgr.runAsTask('ws1', { prompt: 'p' });
  assert.equal(deps.delegateCalls[0].args.mode, 'worktree');
});

test('listChats reflects created chats', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  await mgr.getOrCreateAgent('ws1');
  await mgr.createChat('ws1', { backend: 'pi' });
  const chats = await mgr.listChats('ws1');
  assert.equal(chats.length, 2);
  // The stored records, plus the two facts the history list names a chat by.
  assert.deepEqual(chats.map((c) => c.id), listAgentChats(dir).map((c) => c.id));
  for (const c of chats) assert.deepEqual(Object.keys(c).sort(), [...Object.keys(listAgentChats(dir)[0]), 'preview', 'messageCount'].sort());
});

test('listChats reports a default-titled chat as UNTITLED with its preview and count, as the main list does (CHAT-11)', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  await mgr.prompt('ws1', null, { text: 'tidy the gitignore' });
  const named = await mgr.createChat('ws1', { backend: 'pi' });
  await mgr.updateChat('ws1', named.id, { title: 'Release notes' });
  const chats = await mgr.listChats('ws1');
  const byId = Object.fromEntries(chats.map((c) => [c.id, c]));
  const defaultChat = chats.find((c) => c.id !== named.id);
  assert.equal(listAgentChats(dir).find((c) => c.id === defaultChat.id).title, 'Agent chat', 'stored with the default title');
  assert.equal(defaultChat.title, null, 'the default title is reported as untitled');
  assert.equal(defaultChat.preview, 'tidy the gitignore');
  assert.equal(defaultChat.messageCount, 2);
  assert.equal(byId[named.id].title, 'Release notes', 'a real title is kept');
  assert.equal(byId[named.id].preview, '', 'no user message yet: an empty preview (chat-store#firstUserPreview)');
  assert.equal(byId[named.id].messageCount, 0);
});

test('abort delegates to the live backend', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  await mgr.getOrCreateAgent('ws1');
  mgr.abort('ws1');
  assert.equal(deps.backends[0].aborted, true);
});

// --- Turn liveness (what a reconnecting client is told) -------------------
// The manager already tracked an in-flight turn internally (_turnActive, to let
// a merge wait for the agent). Nothing could ASK it, so a client that reopened
// a workspace mid-turn rendered an idle agent. These pin the reader.

test('isTurnActive reports an in-flight turn and clears when the turn ends', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  let activeDuringTurn = null;
  // memorySearch runs inside prompt(), after _beginTurn and before the backend
  // is driven -- the same mid-turn seam the busy-registry tests below use.
  const mgr = new WorkspaceAgentManager({
    ...deps,
    memorySearch: async () => { activeDuringTurn = mgr.isTurnActive('ws1'); return []; },
  });
  assert.equal(mgr.isTurnActive('ws1'), false, 'idle before any prompt');
  await mgr.prompt('ws1', null, { text: 'hello' });
  assert.equal(activeDuringTurn, true, 'active while the turn runs');
  assert.equal(mgr.isTurnActive('ws1'), false, 'cleared once the turn ends');
});

test('isTurnActive is per workspace: a turn in one does not mark another active', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  let otherDuringTurn = null;
  const mgr = new WorkspaceAgentManager({
    ...deps,
    memorySearch: async () => { otherDuringTurn = mgr.isTurnActive('ws2'); return []; },
  });
  await mgr.prompt('ws1', null, { text: 'hello' });
  assert.equal(otherDuringTurn, false, 'ws2 stays idle while ws1 runs a turn');
});

test('abort clears the in-flight turn even when the backend emits no terminal event', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  // A backend whose turn never ends by itself. This is the claude-backend shape,
  // not a contrivance: its abort() sets turnInFlight=false BEFORE the child
  // exits, and the exit handler's error emit is gated on that flag, so a
  // deliberate abort emits NO turn_end and NO error. Without abort() releasing
  // the turn itself, the bit latches and a reconnecting client is told the agent
  // is working forever.
  deps.backendFactory = () => makeFakeBackend({ script: () => [] });
  const mgr = new WorkspaceAgentManager(deps);
  await mgr.prompt('ws1', null, { text: 'long one' });
  assert.equal(mgr.isTurnActive('ws1'), true, 'turn still open -- no terminal event arrived');
  mgr.abort('ws1');
  assert.equal(mgr.isTurnActive('ws1'), false, 'abort releases the turn');
});

test('dispose tears down the entry', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  const { chatId } = await mgr.getOrCreateAgent('ws1');
  await mgr.dispose('ws1', chatId);
  assert.equal(mgr.live.has(`ws1/${chatId}`), false);
});

// --- Backend selection + Claude wiring (M5) ---

/**
 * Deps with a factory that captures the chat.backend it is asked to build and
 * the ctx (onSessionId, mcpConfigPath). The fake backend's name mirrors the
 * chat backend so entry.backendName is exercised end-to-end.
 */
function makeBackendCaptureDeps(dir) {
  const built = [];
  const mcpCalls = [];
  const backendFactory = (workspace, chat, ctx) => {
    const b = makeFakeBackend({
      name: chat.backend === 'claude-code' ? 'claude-code' : 'pi',
      script: (input) => [{ type: 'turn_end', text: `re:${input.text}` }, { type: 'agent_end' }],
    });
    built.push({ backend: chat.backend, ctx, fake: b });
    return b;
  };
  const wsManager = { get(id) { return { id, directory: dir }; } };
  const threadManager = { async delegate() { return { id: 'th-x' }; } };
  const memorySearch = async () => [];
  const mcpConfigBuilder = async (root) => { mcpCalls.push(root); return 'C:/fake-mcp.json'; };
  return { backendFactory, wsManager, threadManager, memorySearch, mcpConfigBuilder, built, mcpCalls, projectRoot: dir };
}

/** Create a claude-code chat in ws1 and build its entry; returns the chat id. */
async function claudeChat(mgr) {
  const chat = await mgr.createChat('ws1', { backend: 'claude-code' });
  await mgr.getOrCreateAgent('ws1', chat.id);
  return chat.id;
}

test('createChat on claude-code builds a claude entry for that chat', async () => {
  const dir = tmpWs();
  const deps = makeBackendCaptureDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  const chat = await mgr.createChat('ws1', { backend: 'claude-code' });
  assert.equal(chat.backend, 'claude-code');
  const entry = await mgr.getOrCreateAgent('ws1', chat.id);
  assert.equal(entry.backendName, 'claude-code');
  assert.equal((await mgr.listChats('ws1'))[0].backend, 'claude-code');
});

test('createChat rejects an invalid backend (fail-fast)', async () => {
  const deps = makeBackendCaptureDeps(tmpWs());
  const mgr = new WorkspaceAgentManager(deps);
  await assert.rejects(() => mgr.createChat('ws1', { backend: 'bogus' }), /Invalid backend/);
  assert.deepEqual(await mgr.listChats('ws1'), [], 'nothing written for a refused backend');
});

test('setModel forwards to the backend and persists chat.model', async () => {
  const dir = tmpWs();
  const deps = makeBackendCaptureDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  const entry = await mgr.getOrCreateAgent('ws1');
  await mgr.setModel('ws1', null, 'opus');
  assert.equal(entry.backend.model, 'opus', 'backend.setModel called');
  assert.equal(entry.model, 'opus');
  assert.equal((await mgr.listChats('ws1'))[0].model, 'opus');
});

test('onSessionId persists claudeSessionId to chat.json', async () => {
  const dir = tmpWs();
  const deps = makeBackendCaptureDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  await claudeChat(mgr);
  const claudeBuild = deps.built.find((b) => b.backend === 'claude-code');
  claudeBuild.ctx.onSessionId('sess-xyz');
  assert.equal((await mgr.listChats('ws1'))[0].claudeSessionId, 'sess-xyz');
});

test('Pi-MCP config is built only for claude-code chats', async () => {
  const dir = tmpWs();
  const deps = makeBackendCaptureDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  await mgr.getOrCreateAgent('ws1'); // default pi chat
  assert.equal(deps.mcpCalls.length, 0, 'no mcp config built for pi');
  await claudeChat(mgr);
  assert.equal(deps.mcpCalls.length, 1, 'mcp config built for claude');
  const claudeBuild = deps.built.find((b) => b.backend === 'claude-code');
  assert.equal(claudeBuild.ctx.mcpConfigPath, 'C:/fake-mcp.json');
});

test('concurrent getOrCreateAgent calls for one chat share ONE build (no orphaned backend)', async () => {
  const dir = tmpWs();
  const deps = makeBackendCaptureDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  const chat = await mgr.createChat('ws1', { backend: 'pi' });
  const [a, b] = await Promise.all([
    mgr.getOrCreateAgent('ws1', chat.id),
    mgr.getOrCreateAgent('ws1', chat.id),
  ]);
  assert.equal(a, b, 'both callers get the same entry');
  assert.equal(deps.built.length, 1, 'exactly one backend built');
});

test('getOrCreateAgent seeds the backend transcript from events.jsonl on reload', async () => {
  const dir = tmpWs();
  const deps = makeBackendCaptureDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  await mgr.prompt('ws1', null, { text: 'hello' }); // persists user_message + assistant
  await mgr.dispose('ws1', mgr.defaultChatId('ws1')); // drop the live entry (simulate a restart)
  const entry = await mgr.getOrCreateAgent('ws1');
  assert.deepEqual(entry.backend.getMessageHistory(), [
    { role: 'user', content: 'hello' },
    { role: 'assistant', content: 're:hello' },
  ]);
});

test('Pi-MCP config is built once PER CHAT: concurrent opens of one chat share it, another chat gets its own', async () => {
  const dir = tmpWs();
  const deps = makeBackendCaptureDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  const chat = await mgr.createChat('ws1', { backend: 'claude-code' });
  await Promise.all([mgr.getOrCreateAgent('ws1', chat.id), mgr.getOrCreateAgent('ws1', chat.id)]);
  assert.equal(deps.mcpCalls.length, 1, 'mcpConfigBuilder invoked once despite concurrency');
  await claudeChat(mgr);
  assert.equal(deps.mcpCalls.length, 2, 'a second chat builds its own (the config names the chat)');
});

// --- Context-injection levels (M6) ---

/** A backend that records the exact prompt input and streams a trivial turn. */
function makePromptRecordingBackend(recorded) {
  const b = makeFakeBackend({ script: (input) => {
    recorded.push(input);
    return [{ type: 'turn_end', text: `re:${input.text}` }, { type: 'agent_end' }];
  } });
  return b;
}

function makeCtxDeps(dir, { memorySearch } = {}) {
  const recorded = [];
  const backendFactory = () => makePromptRecordingBackend(recorded);
  const wsManager = { get(id) { return { id, directory: dir }; } };
  const threadManager = { async delegate() { return { id: 'th-x' }; } };
  return { backendFactory, wsManager, threadManager, memorySearch, recorded, projectRoot: dir };
}

function writeWsContext(dir, text) {
  const p = path.join(dir, '.exsecai');
  fs.mkdirSync(p, { recursive: true });
  fs.writeFileSync(path.join(p, 'context.md'), text, 'utf8');
}

test('level minimal: backend prompt text starts with the context.md block then the user text', async () => {
  const dir = tmpWs();
  writeWsContext(dir, 'CTX-BODY');
  const deps = makeCtxDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  await mgr.setContextLevel('ws1', null, 'minimal');
  await mgr.prompt('ws1', null, { text: 'user-question' });
  assert.equal(deps.recorded.length, 1);
  const sent = deps.recorded[0].text;
  assert.ok(sent.startsWith('[Workspace Context]'), 'prefix starts with context block');
  assert.ok(sent.includes('CTX-BODY'));
  assert.ok(sent.endsWith('user-question'), 'user text is appended at the end');
});

test('level none: backend gets the raw user text (no prefix)', async () => {
  const dir = tmpWs();
  writeWsContext(dir, 'CTX-BODY');
  const deps = makeCtxDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  await mgr.setContextLevel('ws1', null, 'none');
  await mgr.prompt('ws1', null, { text: 'raw-text' });
  assert.equal(deps.recorded[0].text, 'raw-text');
});

test('hasDrawingSkill: the per-turn prefix carries the drawings grounding note (skill-gated wiring)', async () => {
  const dir = tmpWs();
  const deps = makeCtxDeps(dir);
  const mgr = new WorkspaceAgentManager({ ...deps, hasDrawingSkill: true });
  await mgr.setContextLevel('ws1', null, 'minimal');
  await mgr.prompt('ws1', null, { text: 'draw the flow' });
  const sent = deps.recorded[0].text;
  assert.ok(sent.includes('.exsecai/drawings'), 'grounding present in the prompt prefix');
  assert.ok(sent.endsWith('draw the flow'), 'user text still appended');
});

test('default manager (no hasDrawingSkill) injects no drawings grounding', async () => {
  const dir = tmpWs();
  writeWsContext(dir, 'CTX');
  const deps = makeCtxDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  await mgr.setContextLevel('ws1', null, 'minimal');
  await mgr.prompt('ws1', null, { text: 'hi' });
  assert.ok(!deps.recorded[0].text.includes('.exsecai/drawings'));
});

test('persisted user_message is the ORIGINAL text, not the prefixed prompt', async () => {
  const dir = tmpWs();
  writeWsContext(dir, 'CTX-BODY');
  const deps = makeCtxDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  await mgr.setContextLevel('ws1', null, 'minimal');
  await mgr.prompt('ws1', null, { text: 'original' });
  const entry = await mgr.getOrCreateAgent('ws1');
  const events = readAgentEvents(dir, entry.chatId);
  const user = events.find(e => e.type === 'user_message');
  assert.equal(user.text, 'original');
});

test('setContextLevel changes the level used by prompt (standard injects memory)', async () => {
  const dir = tmpWs();
  writeWsContext(dir, 'CTX-BODY');
  const memCalls = [];
  const memorySearch = async (q, opts) => { memCalls.push({ q, opts }); return [{ text: 'MEM-HIT' }]; };
  const deps = makeCtxDeps(dir, { memorySearch });
  const mgr = new WorkspaceAgentManager(deps);

  // none -> no memory lookup, raw text
  await mgr.setContextLevel('ws1', null, 'none');
  await mgr.prompt('ws1', null, { text: 'a' });
  assert.equal(memCalls.length, 0);
  assert.equal(deps.recorded[0].text, 'a');

  // standard -> memory block injected
  await mgr.setContextLevel('ws1', null, 'standard');
  await mgr.prompt('ws1', null, { text: 'b' });
  assert.equal(memCalls.length, 1);
  assert.equal(memCalls[0].opts.full, false);
  const sent = deps.recorded[1].text;
  assert.ok(sent.includes('[Relevant memory]'));
  assert.ok(sent.includes('MEM-HIT'));
  assert.ok(sent.includes('CTX-BODY'));
  assert.ok(sent.endsWith('b'));
});

test('setContextLevel rejects an invalid level (fail-fast)', async () => {
  const dir = tmpWs();
  const deps = makeCtxDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  await assert.rejects(() => mgr.setContextLevel('ws1', null, 'bogus'), /Invalid context level/);
});

// --- M7: per-session cost + merge collision queue ---

import { WorkspaceBusyRegistry } from '../scripts/dashboard/server/lib/workspace-busy.js';

// Backend whose turn carries a USD cost (Claude-style turn_end.cost).
function costScript(input) {
  return [
    { type: 'text_delta', delta: input.text },
    { type: 'turn_end', text: `re:${input.text}`, cost: 0.01 },
    { type: 'agent_end' },
  ];
}

test('accumulates per-session cost and emits a cost event with a running total', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  deps.backendFactory = () => makeFakeBackend({ script: costScript });
  const mgr = new WorkspaceAgentManager(deps);
  const costs = [];
  mgr.subscribe('ws1', '*', (e) => { if (e.type === 'cost') costs.push(e); });
  await mgr.prompt('ws1', null, { text: 'a' });
  await mgr.prompt('ws1', null, { text: 'b' });
  assert.equal(costs.length, 2);
  assert.ok(Math.abs(costs[0].total - 0.01) < 1e-9);
  assert.ok(Math.abs(costs[1].total - 0.02) < 1e-9, 'total accumulates across turns');
  assert.ok(Math.abs(costs[1].lastTurn - 0.01) < 1e-9);
});

test('no cost event when the backend reports no cost (Pi degrades gracefully)', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir); // toolScript: turn_end has no cost
  const mgr = new WorkspaceAgentManager(deps);
  const costs = [];
  mgr.subscribe('ws1', '*', (e) => { if (e.type === 'cost') costs.push(e); });
  await mgr.prompt('ws1', null, { text: 'a' });
  assert.equal(costs.length, 0);
});

test('prompt is queued while merging, then auto-fires when the merge clears', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const busyRegistry = new WorkspaceBusyRegistry();
  deps.busyRegistry = busyRegistry;
  const mgr = new WorkspaceAgentManager(deps);
  // Realize the entry first so backends[0] is the live backend.
  await mgr.getOrCreateAgent('ws1');

  busyRegistry.beginMerge('ws1');
  await mgr.prompt('ws1', null, { text: 'held' });
  // Nothing should have been sent to the backend yet.
  assert.equal(deps.backends[0].prompts.length, 0, 'prompt held during merge');
  const events = readAgentEvents(dir, (await mgr.getOrCreateAgent('ws1')).chatId);
  assert.equal(events.filter(e => e.type === 'user_message').length, 0, 'no user_message persisted yet');

  busyRegistry.endMerge('ws1');
  await until(() => deps.backends[0].prompts.length === 1);
  assert.equal(deps.backends[0].prompts.length, 1, 'queued prompt fired after merge cleared');
  assert.ok(deps.backends[0].prompts[0].text.includes('held'));
});

test('workspace_busy event is emitted on merge enter/exit (merge transitions only)', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const busyRegistry = new WorkspaceBusyRegistry();
  deps.busyRegistry = busyRegistry;
  const mgr = new WorkspaceAgentManager(deps);
  const busy = [];
  mgr.subscribe('ws1', '*', (e) => { if (e.type === 'workspace_busy') busy.push(e.merging); });
  busyRegistry.beginMerge('ws1');
  busyRegistry.endMerge('ws1');
  assert.deepEqual(busy, [true, false]);
});

test('a turn marks the workspace busy so a merge waits, then clears on turn_end', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const busyRegistry = new WorkspaceBusyRegistry();
  deps.busyRegistry = busyRegistry;
  const mgr = new WorkspaceAgentManager(deps);
  // toolScript completes synchronously, so after prompt() resolves the turn is over.
  await mgr.prompt('ws1', null, { text: 'x' });
  assert.equal(busyRegistry.isTurnActive('ws1'), false, 'turn released after completion');
});

test('turn is marked active BEFORE the context-prefix await (merge-race guard)', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const busyRegistry = new WorkspaceBusyRegistry();
  deps.busyRegistry = busyRegistry;
  let activeDuringMemorySearch = null;
  // The memory search runs inside buildAgentContextPrefix, i.e. after the first
  // awaits but before backend.prompt. If _beginTurn were placed after the awaits
  // (the bug), this would observe false.
  deps.memorySearch = async () => {
    activeDuringMemorySearch = busyRegistry.isTurnActive('ws1');
    return [{ text: 'MEM' }];
  };
  const mgr = new WorkspaceAgentManager(deps);
  await mgr.setContextLevel('ws1', null, 'standard');
  await mgr.prompt('ws1', null, { text: 'hi' });
  assert.equal(activeDuringMemorySearch, true, 'turn active before backend.prompt');
  assert.equal(busyRegistry.isTurnActive('ws1'), false, 'turn released after completion');
});

// --- Rewind / fork parity (workspace agent) ---
import { buildAgentTranscript, readAgentChat, updateAgentChat } from '../scripts/dashboard/server/lib/agent-store.js';

test('rewind truncates the live chat IN PLACE, returns the rewound prompt, makes no other chat', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  await mgr.prompt('ws1', null, { text: 'one' });
  await mgr.prompt('ws1', null, { text: 'two' });
  const chatId = (await mgr.getOrCreateAgent('ws1')).chatId;
  const secondUser = buildAgentTranscript(dir, chatId).find(m => m.content === 'two');

  const res = await mgr.rewind('ws1', null, secondUser.id);
  assert.deepEqual(res, { rewoundPrompt: 'two' });

  // The live chat now holds only the first turn.
  assert.deepEqual(buildAgentTranscript(dir, chatId).map(m => ({ role: m.role, content: m.content })), [
    { role: 'user', content: 'one' },
    { role: 'assistant', content: 're:one' },
  ]);
  // No copy: the workspace still has exactly one chat.
  assert.equal((await mgr.listChats('ws1')).length, 1);
});

test('undoRewind puts the rewound turn back in the same chat and re-seeds the backend with it', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  await mgr.prompt('ws1', null, { text: 'one' });
  await mgr.prompt('ws1', null, { text: 'two' });
  const chatId = (await mgr.getOrCreateAgent('ws1')).chatId;
  const secondUser = buildAgentTranscript(dir, chatId).find(m => m.content === 'two');
  await mgr.rewind('ws1', chatId, secondUser.id);

  await mgr.undoRewind('ws1', chatId);

  const full = ['one', 're:one', 'two', 're:two'];
  assert.deepEqual(buildAgentTranscript(dir, chatId).map(m => m.content), full);
  const entry = await mgr.getOrCreateAgent('ws1', chatId);
  assert.deepEqual(entry.backend.getMessageHistory().map(m => m.content), full, 'the rebuilt backend sees the restored transcript');
  assert.equal((await mgr.listChats('ws1')).length, 1);
  await assert.rejects(() => mgr.undoRewind('ws1', chatId), /nothing to undo/i);
});

test('a rewind and its undo tell EVERY socket on the chat (chat_rewritten), so no tab keeps a stale transcript', async () => {
  // A voice Undo rewinds through the roster host's socket while the chat panel
  // shows the same chat on ANOTHER socket (2026-10-29). Only the requester got
  // the new history, so the panel kept the removed message and its reply.
  const dir = tmpWs();
  const mgr = new WorkspaceAgentManager(makeDeps(dir));
  await mgr.prompt('ws1', null, { text: 'one' });
  await mgr.prompt('ws1', null, { text: 'two' });
  const chatId = (await mgr.getOrCreateAgent('ws1')).chatId;
  const other = (await mgr.createChat('ws1', { backend: 'pi' })).id;
  const seen = [];
  const seenOther = [];
  const unsub = mgr.subscribe('ws1', chatId, (e) => seen.push(e));
  const unsubOther = mgr.subscribe('ws1', other, (e) => seenOther.push(e));
  const secondUser = buildAgentTranscript(dir, chatId).find(m => m.content === 'two');
  await mgr.rewind('ws1', chatId, secondUser.id);
  assert.equal(seen.filter((e) => e.type === 'chat_rewritten').length, 1);
  assert.equal(seen.find((e) => e.type === 'chat_rewritten').chatId, chatId);
  await mgr.undoRewind('ws1', chatId);
  assert.equal(seen.filter((e) => e.type === 'chat_rewritten').length, 2);
  assert.equal(seenOther.filter((e) => e.type === 'chat_rewritten').length, 0, 'another chat hears nothing');
  unsub();
  unsubOther();
});

test('rewind re-seeds the rebuilt Pi backend with the TRUNCATED transcript', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  await mgr.prompt('ws1', null, { text: 'one' });
  await mgr.prompt('ws1', null, { text: 'two' });
  const chatId = (await mgr.getOrCreateAgent('ws1')).chatId;
  const secondUser = buildAgentTranscript(dir, chatId).find(m => m.content === 'two');
  await mgr.rewind('ws1', chatId, secondUser.id);
  const entry = await mgr.getOrCreateAgent('ws1', chatId);
  assert.deepEqual(entry.backend.getMessageHistory(), [
    { role: 'user', content: 'one' },
    { role: 'assistant', content: 're:one' },
  ], 'the fresh backend context is the truncated transcript, not the full one');
});

test('rewind on a claude chat nulls claudeSessionId and re-seeds via a one-shot append-file', async () => {
  const dir = tmpWs();
  const deps = makeBackendCaptureDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  const chatId = await claudeChat(mgr);
  // Simulate the native session id being captured on the first turn.
  deps.built.find(b => b.backend === 'claude-code').ctx.onSessionId('sess-1');
  await mgr.prompt('ws1', chatId, { text: 'first' });
  await mgr.prompt('ws1', chatId, { text: 'second' });
  const secondUser = buildAgentTranscript(dir, chatId).find(m => m.content === 'second');

  await mgr.rewind('ws1', chatId, secondUser.id);

  assert.equal(readAgentChat(dir, chatId).claudeSessionId, null, 'native session id cleared');
  const lastClaude = deps.built.filter(b => b.backend === 'claude-code').pop();
  assert.ok(lastClaude.ctx.appendSystemPromptFile, 'the rebuilt claude backend seeds a fresh session via append-file');
});

test('prompt persists the user_message with a client-provided id so a live message is rewindable', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  await mgr.prompt('ws1', null, { text: 'hello', messageId: 'am-client-123' });
  const chatId = (await mgr.getOrCreateAgent('ws1')).chatId;
  const user = readAgentEvents(dir, chatId).find(e => e.type === 'user_message');
  assert.equal(user.id, 'am-client-123', 'the on-screen id is the persisted id -> rewind targets it directly');
  // And it is immediately rewindable by that id.
  const res = await mgr.rewind('ws1', null, 'am-client-123');
  assert.equal(res.rewoundPrompt, 'hello');
});

test('a prompt whose entry is torn down mid-preparation does not drive the disposed backend', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  // Park the turn inside buildAgentContextPrefix (memory search) so we can tear
  // the entry down (as rewind/deleteChat/dispose all do) while prompt() is awaiting.
  let release;
  deps.memorySearch = () => new Promise((r) => { release = () => r([{ text: 'M' }]); });
  const mgr = new WorkspaceAgentManager(deps);
  await mgr.setContextLevel('ws1', null, 'standard');
  const { chatId } = await mgr.getOrCreateAgent('ws1');
  const original = deps.backends[0];

  const p = mgr.prompt('ws1', chatId, { text: 'hi' });   // parks on the gated memorySearch
  await new Promise((r) => setTimeout(r, 10));      // let it reach the await
  await mgr.dispose('ws1', chatId);                 // tear the live entry down mid-prep
  release();                                        // resume the parked prompt
  await assert.doesNotReject(() => p);

  assert.equal(original.prompts.length, 0, 'the disposed backend was never driven (no lost turn / orphaned child)');
});

test('rewind is rejected while a merge is in progress', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const busyRegistry = new WorkspaceBusyRegistry();
  deps.busyRegistry = busyRegistry;
  const mgr = new WorkspaceAgentManager(deps);
  await mgr.prompt('ws1', null, { text: 'one' });
  const chatId = (await mgr.getOrCreateAgent('ws1')).chatId;
  const u = buildAgentTranscript(dir, chatId)[0];
  busyRegistry.beginMerge('ws1');
  await assert.rejects(() => mgr.rewind('ws1', null, u.id), /merge/i);
});

test('fork opens a new chat holding events up to and including the target', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  await mgr.prompt('ws1', null, { text: 'one' });
  await mgr.prompt('ws1', null, { text: 'two' });
  const chatId = (await mgr.getOrCreateAgent('ws1')).chatId;
  const firstAssistant = buildAgentTranscript(dir, chatId).find(m => m.content === 're:one');
  const res = await mgr.fork('ws1', chatId, firstAssistant.id);
  assert.notEqual(res.forkChatId, chatId);
  assert.ok(mgr.live.has(`ws1/${res.forkChatId}`), 'the fork has its own live entry');
  assert.ok(mgr.live.has(`ws1/${chatId}`), 'the source chat is still live');
  assert.deepEqual(buildAgentTranscript(dir, res.forkChatId).map(m => m.content), ['one', 're:one']);
});

// --- Phase 3: chat CRUD ------------------------------------------------------

test('updateChat renames, pins and archives through the store', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  const entry = await mgr.getOrCreateAgent('w1');

  await mgr.updateChat('w1', entry.chatId, { title: 'Renamed' });
  await mgr.updateChat('w1', entry.chatId, { pinned: true });
  const [chat] = await mgr.listChats('w1');
  assert.equal(chat.title, 'Renamed');
  assert.equal(chat.pinned, true);
  assert.equal(chat.archived, false);
});

test('deleteChat removes a NON-active chat and leaves the live one alone', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  const first = await mgr.getOrCreateAgent('w1');
  const other = await mgr.createChat('w1', { backend: 'pi' });
  const active = await mgr.getOrCreateAgent('w1', other.id);
  await mgr.dispose('w1', first.chatId); // first is on disk but has no live entry

  const res = await mgr.deleteChat('w1', first.chatId);
  assert.equal(res.removed, true);
  assert.equal(res.wasActive, false);
  assert.equal(mgr.live.get(`w1/${active.chatId}`), active, 'the live entry must not be rebuilt');
  assert.deepEqual((await mgr.listChats('w1')).map(c => c.id), [active.chatId]);
});

/**
 * The case with teeth. The live backend is seeded from a transcript that is
 * about to be deleted; if it were left running it would keep answering from a
 * conversation with no record, and its next persisted event would recreate the
 * directory that was just removed.
 */
test('deleteChat on a LIVE chat disposes it instead of leaving it answering', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  const active = await mgr.getOrCreateAgent('w1');

  const res = await mgr.deleteChat('w1', active.chatId);
  assert.equal(res.removed, true);
  assert.equal(res.wasActive, true);
  assert.equal(mgr.live.has(`w1/${active.chatId}`), false, 'its entry is gone');
  assert.equal(deps.backends[0].started, false, 'its backend was disposed');

  // The next default-chat caller gets a fresh chat, and the deleted one is not
  // recreated by it.
  const next = await mgr.getOrCreateAgent('w1');
  assert.notEqual(next.chatId, active.chatId);
  const listed = await mgr.listChats('w1');
  assert.deepEqual(listed.map(c => c.id), [next.chatId],
    'the deleted chat must not be recreated');
});

test('deleteChat reports false for an id that is already gone', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  await mgr.getOrCreateAgent('w1');
  const res = await mgr.deleteChat('w1', 'ac-missing-xyz');
  assert.equal(res.removed, false);
  assert.equal(res.wasActive, false);
});

// --- Phase 3: fast mode ------------------------------------------------------

/** The text the backend was actually driven with, for the first prompt. */
function promptedText(deps) {
  const calls = deps.backends[0]?.calls?.prompt ?? deps.backends[0]?.prompts ?? [];
  return calls[0]?.text ?? calls[0]?.[0]?.text ?? '';
}

test('fast mode OFF injects nothing, so a turn is byte-identical to before', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const mgr = new WorkspaceAgentManager({ ...deps, readSettings: () => ({ fast_mode_enabled: false }) });
  await mgr.getOrCreateAgent('w1');
  await mgr.prompt('w1', null, { text: 'hello' });
  assert.ok(!promptedText(deps).includes('FAST MODE (active)'), promptedText(deps).slice(0, 200));
});

test('the GLOBAL fast setting reaches the turn', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const mgr = new WorkspaceAgentManager({ ...deps, readSettings: () => ({ fast_mode_enabled: true }) });
  await mgr.getOrCreateAgent('w1');
  await mgr.prompt('w1', null, { text: 'hello' });
  assert.match(promptedText(deps), /FAST MODE \(active\)/);
});

/**
 * The per-chat override is the whole reason this is injected PER TURN rather
 * than at session bootstrap: agent-bootstrap excludes long-lived chat sessions
 * for exactly this reason, and the workspace agent is equally long-lived. A
 * bootstrap-time injection would only take effect on the next session rebuild.
 */
test('a per-chat override of OFF beats a global ON, immediately', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const mgr = new WorkspaceAgentManager({ ...deps, readSettings: () => ({ fast_mode_enabled: true }) });
  const entry = await mgr.getOrCreateAgent('w1');
  await mgr.setFastOverride('w1', null, false);
  await mgr.prompt('w1', null, { text: 'hello' });
  assert.ok(!promptedText(deps).includes('FAST MODE (active)'));
  assert.equal((await mgr.listChats('w1')).find(c => c.id === entry.chatId).fastOverride, false);
});

test('a per-chat override of ON beats a global OFF', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const mgr = new WorkspaceAgentManager({ ...deps, readSettings: () => ({ fast_mode_enabled: false }) });
  await mgr.getOrCreateAgent('w1');
  await mgr.setFastOverride('w1', null, true);
  await mgr.prompt('w1', null, { text: 'hello' });
  assert.match(promptedText(deps), /FAST MODE \(active\)/);
});

test('setFastOverride(null) returns the chat to following the global', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  const mgr = new WorkspaceAgentManager({ ...deps, readSettings: () => ({ fast_mode_enabled: true }) });
  const entry = await mgr.getOrCreateAgent('w1');
  await mgr.setFastOverride('w1', null, false);
  await mgr.setFastOverride('w1', null, null);
  assert.equal((await mgr.listChats('w1')).find(c => c.id === entry.chatId).fastOverride, null);
  await mgr.prompt('w1', null, { text: 'hello' });
  assert.match(promptedText(deps), /FAST MODE \(active\)/);
});

// Incident 2026-10-17: a failed turn left only an empty assistant_message on
// disk, and the transient error vanished on reload. The error is persisted and
// replays in the DISPLAYED history as a system row -- but never re-enters the
// transcript that seeds the next model session.
test('a backend error is persisted and shown in history, and is not seeded to the model', async () => {
  const dir = tmpWs();
  const deps = makeDeps(dir);
  deps.backendFactory = () => makeFakeBackend({ script: () => [
    { type: 'error', error: 'Model "hub/x" is not in the model registry' },
  ] });
  const mgr = new WorkspaceAgentManager(deps);
  mgr.subscribe('ws1', '*', () => {});
  await mgr.prompt('ws1', null, { text: 'go' }).catch(() => {});
  await settle();
  const entry = await mgr.getOrCreateAgent('ws1');
  const events = readAgentEvents(dir, entry.chatId);
  assert.ok(events.some((e) => e.type === 'error' && /hub\/x/.test(e.text)), 'error persisted');
  assert.ok(!events.some((e) => e.type === 'assistant_message'), 'no empty assistant reply');
  const shown = await mgr.getTranscript('ws1');
  assert.deepEqual(shown.map(({ role, content }) => ({ role, content })), [
    { role: 'user', content: 'go' },
    { role: 'system', content: 'Model "hub/x" is not in the model registry' },
  ]);
  assert.deepEqual(buildAgentTranscript(dir, entry.chatId).map((m) => m.role), ['user']);
});

// Bug (2026-10-18): setModel built the chat's session FIRST, from the model the
// chat already had. A chat whose saved model had gone from the registry threw
// ModelNotFoundError before the new pick was applied, so it could never be
// repaired from the picker. A pick changes the model WITHOUT building a session.
test('setModel repairs a chat whose saved model no longer builds, without building the old session', async () => {
  const dir = tmpWs();
  const deps = makeBackendCaptureDeps(dir);
  const builtWith = [];
  deps.backendFactory = (workspace, chat) => {
    builtWith.push(chat.model);
    const b = makeFakeBackend({ script: () => [{ type: 'turn_end', text: 'ok' }, { type: 'agent_end' }] });
    if (chat.model === 'hub/gone') {
      b.getOrCreateSession = async () => { throw new Error('Model "hub/gone" is not in the model registry.'); };
    }
    return b;
  };
  const mgr = new WorkspaceAgentManager(deps);
  const chat = await mgr.createChat('ws1', { backend: 'pi' });
  updateAgentChat(dir, chat.id, { model: 'hub/gone' });
  await assert.rejects(mgr.getOrCreateAgent('ws1', chat.id), /hub\/gone/, 'the chat is broken until repaired');

  await mgr.setModel('ws1', chat.id, 'hub/ok');
  assert.equal(readAgentChat(dir, chat.id).model, 'hub/ok');
  const entry = await mgr.getOrCreateAgent('ws1', chat.id);
  assert.equal(entry.model, 'hub/ok');
  assert.deepEqual(builtWith, ['hub/gone', 'hub/ok'], 'the pick itself built nothing');
});

test('setModel refuses a spec the live backend rejects and leaves the entry and record untouched', async () => {
  const dir = tmpWs();
  const deps = makeBackendCaptureDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  const entry = await mgr.getOrCreateAgent('ws1');
  await mgr.setModel('ws1', null, 'hub/ok');
  entry.backend.setModel = async () => { throw new Error('Model "hub/gone" is not in the model registry.'); };
  await assert.rejects(mgr.setModel('ws1', null, 'hub/gone'), /hub\/gone/);
  assert.equal(entry.model, 'hub/ok');
  assert.equal((await mgr.listChats('ws1'))[0].model, 'hub/ok');
});

// --- Stop (2026-10-18) -------------------------------------------------------
// Stop used to leave the client spinning on claude (no terminal event reached
// the socket) and a held prompt restarted the agent a moment later (abort ->
// _endTurn -> _drainQueue). These pin the harness-agnostic stop contract.

/**
 * A backend whose turn never ends by itself and whose events the test fires by
 * hand. `abortResult` is what abort() returns (a never-settling promise models
 * a harness that ignores the stop).
 */
function makeManualBackend({ abortResult = Promise.resolve(), capabilities = {} } = {}) {
  const subscribers = new Set();
  const b = makeFakeBackend({ script: () => [], capabilities });
  b.prompted = [];
  b.disposed = false;
  b.abortCalls = 0;
  const prompt = b.prompt.bind(b);
  b.prompt = async (input) => { b.prompted.push(input.text); return prompt(input); };
  b.subscribe = (h) => { subscribers.add(h); return () => subscribers.delete(h); };
  b.fire = (event) => { for (const h of subscribers) h(event); };
  b.abort = () => { b.abortCalls++; return abortResult; };
  b.dispose = async () => { b.disposed = true; };
  return b;
}

function stopDeps(dir, opts) {
  const deps = makeDeps(dir);
  deps.backendFactory = () => {
    const b = makeManualBackend(opts);
    deps.backends.push(b);
    return b;
  };
  return deps;
}

test('stop answers turn_stopped and returns held prompts instead of running them', async () => {
  const dir = tmpWs();
  const deps = stopDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  const { chatId } = await mgr.getOrCreateAgent('ws1');
  const seen = [];
  mgr.subscribe('ws1', chatId, (e) => seen.push(e));
  await mgr.prompt('ws1', chatId, { text: 'first', messageId: 'm1' });
  await mgr.prompt('ws1', chatId, { text: 'second', messageId: 'm2' });
  await mgr.abort('ws1', chatId);
  await tick();
  const stopped = seen.filter((e) => e.type === 'turn_stopped');
  assert.equal(stopped.length, 1, 'exactly one turn_stopped');
  assert.deepEqual(stopped[0].restored, [{ messageId: 'm2', text: 'second' }]);
  assert.equal(stopped[0].cancelled, 0);
  assert.equal(deps.backends[0].prompted.length, 1, 'the held prompt never reached the backend');
  assert.equal(mgr.isTurnActive('ws1', chatId), false);
  const users = readAgentEvents(dir, chatId).filter((e) => e.type === 'user_message').map((e) => e.text);
  assert.deepEqual(users, ['first'], 'a restored prompt was never persisted');
});

test('stop on an idle chat still answers turn_stopped, so the client always settles', async () => {
  const dir = tmpWs();
  const deps = stopDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  const { chatId } = await mgr.getOrCreateAgent('ws1');
  const seen = [];
  mgr.subscribe('ws1', chatId, (e) => seen.push(e));
  await mgr.abort('ws1', chatId);
  assert.deepEqual(seen.filter((e) => e.type === 'turn_stopped').map((e) => e.restored), [[]]);
});

test('a mid-turn prompt is held by the manager whatever the harness says about followUp', async () => {
  const dir = tmpWs();
  const deps = stopDeps(dir, { capabilities: { followUp: true } });
  const mgr = new WorkspaceAgentManager(deps);
  const { chatId } = await mgr.getOrCreateAgent('ws1');
  await mgr.prompt('ws1', chatId, { text: 'first' });
  await mgr.prompt('ws1', chatId, { text: 'second' });
  assert.deepEqual(deps.backends[0].prompted.map((t) => t.endsWith('first')), [true],
    'one queue, ours: the harness never receives a prompt mid-turn');
});

test('a stopped run\'s late agent_end is not forwarded and does not end the next turn', async () => {
  const dir = tmpWs();
  const deps = stopDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  const { chatId } = await mgr.getOrCreateAgent('ws1');
  const seen = [];
  mgr.subscribe('ws1', chatId, (e) => seen.push(e.type));
  await mgr.prompt('ws1', chatId, { text: 'first' });
  await mgr.abort('ws1', chatId);
  deps.backends[0].fire({ type: 'agent_end' });
  assert.equal(seen.includes('agent_end'), false, 'no completion chime for a stopped run');
  await mgr.prompt('ws1', chatId, { text: 'next' });
  assert.equal(mgr.isTurnActive('ws1', chatId), true, 'the new turn is running');
  deps.backends[0].fire({ type: 'agent_end' });
  assert.equal(mgr.isTurnActive('ws1', chatId), false, 'the new turn ends on its OWN agent_end');
  assert.equal(seen.filter((t) => t === 'agent_end').length, 1);
});

test('force stop disposes the backend and the next prompt builds a fresh one', async () => {
  const dir = tmpWs();
  const deps = stopDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  const { chatId } = await mgr.getOrCreateAgent('ws1');
  await mgr.prompt('ws1', chatId, { text: 'first' });
  await mgr.abort('ws1', chatId, { force: true });
  assert.equal(deps.backends[0].disposed, true);
  await mgr.prompt('ws1', chatId, { text: 'again' });
  assert.equal(deps.backends.length, 2, 'rebuilt');
  assert.equal(deps.backends[1].prompted.length, 1);
});

test('a stop the harness never confirms is escalated to a dispose after the grace period', async () => {
  const dir = tmpWs();
  const deps = stopDeps(dir, { abortResult: new Promise(() => {}) });
  const mgr = new WorkspaceAgentManager({ ...deps, stopGraceMs: 20 });
  const { chatId } = await mgr.getOrCreateAgent('ws1');
  await mgr.prompt('ws1', chatId, { text: 'first' });
  await mgr.abort('ws1', chatId);
  assert.equal(deps.backends[0].disposed, true, 'escalated to dispose');
});

test('subscriberCount counts the sockets on ONE chat, not the workspace-wide ones (desk chat one-speaker rule)', () => {
  const dir = tmpWs();
  const mgr = new WorkspaceAgentManager(makeDeps(dir));
  assert.equal(mgr.subscriberCount('ws1', 'c1'), 0);
  const off1 = mgr.subscribe('ws1', 'c1', () => {});
  mgr.subscribe('ws1', 'c1', () => {});
  mgr.subscribe('ws1', '*', () => {});
  mgr.subscribe('ws1', 'c2', () => {});
  assert.equal(mgr.subscriberCount('ws1', 'c1'), 2);
  off1();
  assert.equal(mgr.subscriberCount('ws1', 'c1'), 1);
  assert.equal(mgr.subscriberCount('ws-none', 'c1'), 0);
});

test('project MEMORY.md: its block rides the turn when the project has one, is read fresh, and is absent when not', async () => {
  const dir = tmpWs();
  const deps = makeCtxDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  await mgr.setContextLevel('ws1', null, 'minimal');
  await mgr.prompt('ws1', null, { text: 'q1' });
  assert.doesNotMatch(deps.recorded[0].text, /Your memory/, 'no MEMORY.md: nothing added');
  assert.equal(deps.recorded[0].text, 'q1');

  fs.writeFileSync(path.join(dir, 'MEMORY.md'), 'PROJ-MEM-V1');
  await mgr.prompt('ws1', null, { text: 'q2' });
  const second = deps.recorded[1].text;
  assert.match(second, /--- Your memory \(project MEMORY\.md\) ---\nPROJ-MEM-V1\n--- End memory ---/);
  assert.ok(second.endsWith('q2'), 'user text still last');

  fs.writeFileSync(path.join(dir, 'MEMORY.md'), 'PROJ-MEM-V2');
  await mgr.prompt('ws1', null, { text: 'q3' });
  assert.match(deps.recorded[2].text, /PROJ-MEM-V2/);
  assert.doesNotMatch(deps.recorded[2].text, /PROJ-MEM-V1/);
});

test('project MEMORY.md: context level none injects nothing, this block included', async () => {
  const dir = tmpWs();
  fs.writeFileSync(path.join(dir, 'MEMORY.md'), 'PROJ-MEM');
  const deps = makeCtxDeps(dir);
  const mgr = new WorkspaceAgentManager(deps);
  await mgr.setContextLevel('ws1', null, 'none');
  await mgr.prompt('ws1', null, { text: 'raw' });
  assert.equal(deps.recorded[0].text, 'raw');
});
