/**
 * Tests for the /ws/workspace-agent per-connection handler.
 *
 * Exercises handleAgentConnection against a fake ws + fake manager so the wire
 * contract (subscribe -> agent_history, prompt -> manager.prompt, manager events
 * -> verbatim safeSend, reset/run_as_task replies, binary no-op, close cleanup)
 * is verified without any real Pi/STT/TTS infrastructure.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleAgentConnection, setupWorkspaceAgentWebSocket } from '../scripts/dashboard/server/routes/realtime/workspace-agent.js';

/** A fake ws that records what safeSend(ws) sends and lets the test fire events. */
function makeFakeWs() {
  return {
    _sent: [],
    _handlers: {},
    readyState: 1, // WebSocket.OPEN
    on(ev, cb) { this._handlers[ev] = cb; },
    send(s) { this._sent.push(JSON.parse(s)); },
    emit(ev, ...a) { return this._handlers[ev]?.(...a); },
  };
}

/**
 * A fake manager recording calls and capturing the subscribe handler. Every
 * chat-scoped method takes the chat id explicitly (one live runtime per chat);
 * every test connects BOUND to 'ac-1' (see `connect`).
 */
function makeFakeManager() {
  return {
    _capturedHandler: null,
    _subscribedTo: null,
    _unsubCalled: false,
    calls: { cancelQueued: [], markRead: [], prompt: [], createChat: [], abort: [], runAsTask: [], openChat: [], setContextLevel: [], setModel: [], rewind: [], undoRewind: [], fork: [], getOrCreateAgent: [], listChats: 0, getTranscript: [], updateChat: [], deleteChat: [], isTurnActive: [] },
    subscribe(workspaceId, chatId, handler) {
      this._subscribedTo = chatId;
      this._capturedHandler = handler;
      return () => { this._unsubCalled = true; };
    },
    markRead(workspaceId, chatId) { this.calls.markRead.push([workspaceId, chatId]); },
    _queued: [],
    getQueued(workspaceId, chatId) { return this._queued.map((q) => ({ ...q, chatIdAsked: chatId })); },
    _cancelResult: null,
    cancelQueued(workspaceId, chatId, messageId) { this.calls.cancelQueued.push([workspaceId, chatId, messageId]); return this._cancelResult; },
    getActivity(workspaceId, chatId) { return { workspaceId, chatId, state: 'idle' }; },
    _streamText: '',
    getStreamText(workspaceId, chatId) { return this._streamText; },
    _activity: null,
    getActivitySnapshot(workspaceId, chatId) { return this._activity; },
    // The route must NEVER pick a chat for a socket: every socket is bound.
    defaultChatId() { throw new Error('the route consulted defaultChatId'); },
    _turnActive: false,
    isTurnActive(workspaceId, chatId) { this.calls.isTurnActive.push([workspaceId, chatId]); return this._turnActive; },
    async getOrCreateAgent(workspaceId, chatId) {
      this.calls.getOrCreateAgent.push([workspaceId, chatId]);
      return { backend: { getMessageHistory: () => [] }, backendName: 'pi', model: null, chatId };
    },
    // Display history comes from the agent-store (source of truth), surfaced by
    // the manager, NOT from the backend's internal session state.
    async getTranscript(workspaceId, chatId) { this.calls.getTranscript.push([workspaceId, chatId]); return [{ role: 'user', content: 'prior' }]; },
    listChats(workspaceId) { this.calls.listChats++; return [{ id: 'ac-1' }, { id: 'ac-2' }]; },
    async prompt(workspaceId, chatId, payload) { this.calls.prompt.push([workspaceId, chatId, payload]); },
    abort(workspaceId, chatId) { this.calls.abort.push([workspaceId, chatId]); },
    async createChat(workspaceId, { backend }) { this.calls.createChat.push([workspaceId, backend]); return { id: 'chat-123', backend }; },
    async switchBackend(workspaceId, chatId, backend) {
      this.calls.createChat.push([workspaceId, backend]);
      return { chat: { id: 'chat-123', backend }, created: true };
    },
    async openChat(workspaceId, chatId) {
      this.calls.openChat.push([workspaceId, chatId]);
      return { backend: { getMessageHistory: () => [{ role: 'user', content: 'prior' }] }, backendName: 'pi', model: null, chatId };
    },
    async updateChat(workspaceId, chatId, patch) { this.calls.updateChat.push([workspaceId, chatId, patch]); },
    async deleteChat(workspaceId, chatId) { this.calls.deleteChat.push([workspaceId, chatId]); return { removed: true, wasActive: false }; },
    async setContextLevel(workspaceId, chatId, level) { this.calls.setContextLevel.push([workspaceId, chatId, level]); },
    async setModel(workspaceId, chatId, spec) { this.calls.setModel.push([workspaceId, chatId, spec]); },
    async runAsTask(workspaceId, payload) {
      this.calls.runAsTask.push([workspaceId, payload]);
      return { id: 't-1', source: 'agent' };
    },
    async rewind(workspaceId, chatId, messageId) {
      this.calls.rewind.push([workspaceId, chatId, messageId]);
      return { rewoundPrompt: 'the rewound prompt' };
    },
    async undoRewind(workspaceId, chatId) {
      this.calls.undoRewind.push([workspaceId, chatId]);
    },
    async fork(workspaceId, chatId, messageId) {
      this.calls.fork.push([workspaceId, chatId, messageId]);
      return { forkChatId: 'ac-fork-1' };
    },
  };
}


/** Connect a fake ws BOUND to `chatId` (every socket is bound since 2026-10-15). */
function connect(ws, manager, chatId = 'ac-1') {
  return handleAgentConnection(ws, { workspaceId: 'w1', chatId, manager, sttService: null, ttsService: null });
}

/** Drive one message through a fresh bound connection and hand back the fake manager. */
async function sendMsg(msg) {
  const ws = makeFakeWs();
  const manager = makeFakeManager();
  await connect(ws, manager);
  await ws.emit('message', JSON.stringify(msg));
  return { ws, manager };
}

// --- Routing: a socket IS one chat, and nothing else picks the target ----------
// Regression for the owner's report (2026-10-15): switching quickly between two
// chats of one project, a typed message landed in the OTHER chat. The unbound
// socket routed `prompt` to a mutable per-socket view that concurrent
// `open_chat` handlers could leave on a chat the screen was not showing, and a
// reconnect's bare `subscribe` fell back to the workspace's default chat.

test('routing: a connection without &chat= is refused and closed', () => {
  const manager = makeFakeManager();
  const { wss } = setupWorkspaceAgentWebSocket('/proj', {
    wsManager: {}, threadManager: {}, sttService: null, ttsService: null, manager,
  });
  const ws = { ...makeFakeWs(), closed: false, close() { this.closed = true; } };
  wss.emit('connection', ws, { url: '/ws/workspace-agent?ws=w1' });
  const err = ws._sent.find((m) => m.type === 'error');
  assert.ok(err, 'expected an error reply');
  assert.match(err.error, /chat=/);
  assert.match(err.error, /reload/i, 'an old bundle is told how to recover');
  assert.equal(ws.closed, true);
  assert.equal(manager._subscribedTo, null, 'nothing was subscribed');
});

test('routing: handleAgentConnection refuses to run without a chat id', async () => {
  await assert.rejects(
    handleAgentConnection(makeFakeWs(), { workspaceId: 'w1', manager: makeFakeManager() }),
    /chat/,
  );
});

test("routing: a reconnect's subscribe answers the BOUND chat, never a default", async () => {
  const ws = makeFakeWs();
  const manager = makeFakeManager();
  await connect(ws, manager, 'ac-2');
  await ws.emit('message', JSON.stringify({ type: 'subscribe' }));
  const history = ws._sent.find((m) => m.type === 'agent_history');
  assert.equal(history.chatId, 'ac-2');
  assert.deepEqual(manager.calls.getTranscript, [['w1', 'ac-2']]);
});

test('routing: open_chat no longer exists -- changing chats is a new socket', async () => {
  const { ws, manager } = await sendMsg({ type: 'open_chat', chatId: 'ac-2' });
  assert.match(ws._sent.find((m) => m.type === 'error').error, /unknown message: open_chat/);
  assert.deepEqual(manager.calls.openChat, []);
  assert.equal(manager._subscribedTo, 'ac-1', 'still subscribed to its own chat');
});

test('routing: every chat-scoped message names the bound chat and none consults defaultChatId', async () => {
  const msgs = [
    { type: 'subscribe' }, { type: 'prompt', text: 'p' }, { type: 'abort' },
    { type: 'set_context_level', level: 'full' }, { type: 'set_model', modelSpec: 'm' },
    { type: 'rewind_to_message', messageId: 'am-1' }, { type: 'fork_from_message', messageId: 'am-1' },
    { type: 'reset' }, { type: 'create_chat', backend: 'pi' }, { type: 'set_backend', backend: 'claude-code' },
    { type: 'rename_chat', chatId: 'ac-1', title: 't' }, { type: 'delete_chat', chatId: 'ac-2' },
  ];
  const ws = makeFakeWs();
  const manager = makeFakeManager();
  await connect(ws, manager, 'ac-7');
  for (const m of msgs) await ws.emit('message', JSON.stringify(m));
  const errors = ws._sent.filter((m) => m.type === 'error');
  assert.deepEqual(errors, [], 'no message failed (defaultChatId throws if consulted)');
  for (const name of ['prompt', 'abort', 'setContextLevel', 'setModel', 'rewind', 'fork', 'getTranscript', 'isTurnActive']) {
    assert.ok(manager.calls[name].length > 0, `${name} was called`);
    assert.ok(manager.calls[name].every((c) => c[1] === 'ac-7'), `${name} named the bound chat`);
  }
  assert.ok(ws._sent.filter((m) => m.type === 'agent_history').every((h) => h.chatId === 'ac-7'));
  assert.equal(ws._sent.some((m) => m.type === 'agent_reset'), false, 'agent_reset is gone');
});

test('routing: a slow build of chat A cannot redirect a prompt sent on chat B', async () => {
  const manager = makeFakeManager();
  const realGet = manager.getOrCreateAgent.bind(manager);
  manager.getOrCreateAgent = async (w, c) => {
    if (c === 'A') await new Promise((r) => setTimeout(r, 50));
    return realGet(w, c);
  };
  const wsA = makeFakeWs();
  const wsB = makeFakeWs();
  await connect(wsA, manager, 'A');
  await connect(wsB, manager, 'B');
  const slow = wsA.emit('message', JSON.stringify({ type: 'subscribe' }));
  await wsB.emit('message', JSON.stringify({ type: 'subscribe' }));
  await wsB.emit('message', JSON.stringify({ type: 'prompt', text: 'for B' }));
  await slow;
  assert.deepEqual(manager.calls.prompt.map((c) => [c[1], c[2].text]), [['B', 'for B']]);
});

// --- agent_history ---------------------------------------------------------

test('subscribe sends agent_history with chats + messages', async () => {
  const { ws } = await sendMsg({ type: 'subscribe' });
  const history = ws._sent.find((m) => m.type === 'agent_history');
  assert.ok(history, 'expected an agent_history message');
  assert.ok(Array.isArray(history.chats), 'chats should be an array');
  assert.ok(Array.isArray(history.messages), 'messages should be an array');
});

// agent_history is the ONLY snapshot a reconnecting client gets. Without a turn
// liveness bit it renders an idle agent over a turn that is still running --
// the state is already on the manager, it was just never put on the wire.
test('agent_history carries turnActive:true while a turn is in flight', async () => {
  const ws = makeFakeWs();
  const manager = makeFakeManager();
  manager._turnActive = true;
  await connect(ws, manager);
  await ws.emit('message', JSON.stringify({ type: 'subscribe' }), false);
  assert.equal(ws._sent.find((m) => m.type === 'agent_history').turnActive, true);
});

// The panel mounts only the active tab's view, so returning to a running chat
// opens a fresh socket mid-answer. agent_history is all it gets, so it must carry
// the text already streamed -- or the answer's first half never reaches the screen.
test('agent_history carries the in-flight turn streamText', async () => {
  const ws = makeFakeWs();
  const manager = makeFakeManager();
  manager._turnActive = true;
  manager._streamText = 'half an answer';
  await connect(ws, manager);
  await ws.emit('message', JSON.stringify({ type: 'subscribe' }), false);
  assert.equal(ws._sent.find((m) => m.type === 'agent_history').streamText, 'half an answer');
});

// The in-flight activity record (thinking, tools) rides the same seed, so a tab
// switched back to mid-run shows the steps already taken (plan 2026-09-28-agent-activity).
test('agent_history carries the in-flight activity record as runActivity, null when idle', async () => {
  const record = { v: 1, harness: 'pi', reported: {}, items: [{ kind: 'tool', stepId: 's', tool: 'ls', input: null, status: 'running', startedAt: 1 }] };
  for (const [snapshot, expected] of [[record, record], [null, null]]) {
    const ws = makeFakeWs();
    const manager = makeFakeManager();
    manager._activity = snapshot;
    await connect(ws, manager);
    await ws.emit('message', JSON.stringify({ type: 'subscribe' }), false);
    const history = ws._sent.find((m) => m.type === 'agent_history');
    assert.ok('runActivity' in history, 'the field is always present');
    assert.deepEqual(history.runActivity, expected);
    assert.equal(history.activity.state, 'idle', 'the chat-activity row keeps its own key');
  }
});

test('agent_history carries turnActive:false when the agent is idle', async () => {
  const { ws } = await sendMsg({ type: 'subscribe' });
  assert.equal(ws._sent.find((m) => m.type === 'agent_history').turnActive, false);
});

// Every mutating case answers with a fresh agent_history (see routes/AGENTS.md).
// They all go through the one sendHistory, so the field must ride all of them --
// otherwise a mutation mid-turn would silently blank the indicator.
test('agent_history from a mutating case (set_model) also carries turnActive', async () => {
  const ws = makeFakeWs();
  const manager = makeFakeManager();
  manager._turnActive = true;
  await connect(ws, manager);
  await ws.emit('message', JSON.stringify({ type: 'set_model', modelSpec: 'opus' }), false);
  assert.equal(ws._sent.find((m) => m.type === 'agent_history').turnActive, true);
});

test('agent_history.messages come from manager.getTranscript (source of truth), not backend.getMessageHistory', async () => {
  const ws = makeFakeWs();
  const manager = makeFakeManager();
  manager.getTranscript = async () => [{ role: 'user', content: 'from-transcript' }];
  // The backend's own history is intentionally different -- it must NOT be used.
  manager.getOrCreateAgent = async () => ({
    backend: { getMessageHistory: () => [{ role: 'user', content: 'from-backend' }] },
    backendName: 'pi', model: null,
  });
  await connect(ws, manager);
  await ws.emit('message', JSON.stringify({ type: 'subscribe' }), false);
  assert.deepEqual(ws._sent.find((m) => m.type === 'agent_history').messages, [{ role: 'user', content: 'from-transcript' }]);
});

test('subscribe reply carries the active backend + model', async () => {
  const { ws } = await sendMsg({ type: 'subscribe' });
  const history = ws._sent.find((m) => m.type === 'agent_history');
  assert.equal(history.backend, 'pi');
  assert.equal(history.model, null);
});

test('agent_history messages carry ids from the transcript', async () => {
  const ws = makeFakeWs();
  const manager = makeFakeManager();
  manager.getTranscript = async () => [{ id: 'am-42', role: 'user', content: 'q' }];
  await connect(ws, manager);
  await ws.emit('message', JSON.stringify({ type: 'subscribe' }), false);
  assert.equal(ws._sent.find((m) => m.type === 'agent_history').messages[0].id, 'am-42');
});

test("agent_history carries the bound chat's activity row", async () => {
  const ws = makeFakeWs();
  const manager = makeFakeManager();
  await connect(ws, manager, 'ac-2');
  await ws.emit('message', JSON.stringify({ type: 'subscribe' }));
  assert.deepEqual(ws._sent.find((m) => m.type === 'agent_history').activity, { workspaceId: 'w1', chatId: 'ac-2', state: 'idle' });
});

// --- Queued messages (chat UX plan L, 2026-10-29) --------------------------

test('agent_history carries the bound chat\'s HELD prompts as `queued`', async () => {
  const ws = makeFakeWs();
  const manager = makeFakeManager();
  manager._queued = [{ messageId: 'msg-1-a', text: 'later', position: 1 }];
  await connect(ws, manager, 'ac-2');
  await ws.emit('message', JSON.stringify({ type: 'subscribe' }));
  assert.deepEqual(ws._sent.find((m) => m.type === 'agent_history').queued,
    [{ messageId: 'msg-1-a', text: 'later', position: 1, chatIdAsked: 'ac-2' }]);
});

test('cancel_queued takes the held prompt back on the BOUND chat; the manager tells every socket', async () => {
  const ws = makeFakeWs();
  const manager = makeFakeManager();
  manager._cancelResult = { messageId: 'msg-1-a', text: 'later' };
  await connect(ws, manager, 'ac-2');
  await ws.emit('message', JSON.stringify({ type: 'cancel_queued', messageId: 'msg-1-a' }));
  assert.deepEqual(manager.calls.cancelQueued, [['w1', 'ac-2', 'msg-1-a']]);
  assert.equal(ws._sent.filter((m) => m.type === 'prompt_dequeued').length, 0, 'no second answer from the route');
});

test('cancel_queued for a prompt that is not held answers this socket alone, cancelled:false', async () => {
  const { ws, manager } = await sendMsg({ type: 'cancel_queued', messageId: 'msg-9-z' });
  assert.deepEqual(manager.calls.cancelQueued, [['w1', 'ac-1', 'msg-9-z']]);
  assert.deepEqual(ws._sent.find((m) => m.type === 'prompt_dequeued'),
    { type: 'prompt_dequeued', chatId: 'ac-1', messageId: 'msg-9-z', cancelled: false });
});

// --- The wire -------------------------------------------------------------

test('prompt forwards to manager.prompt with workspaceId, the bound chat and the text', async () => {
  const { manager } = await sendMsg({ type: 'prompt', text: 'hi' });
  assert.equal(manager.calls.prompt.length, 1);
  const [wsId, chatId, payload] = manager.calls.prompt[0];
  assert.equal(wsId, 'w1');
  assert.equal(chatId, 'ac-1');
  assert.equal(payload.text, 'hi');
});

test('connecting subscribes to exactly the bound chat but does NOT read it; manager events are forwarded verbatim', async () => {
  const ws = makeFakeWs();
  const manager = makeFakeManager();
  await connect(ws, manager, 'ac-2');
  assert.equal(manager._subscribedTo, 'ac-2');
  assert.deepEqual(manager.calls.markRead, [], 'a socket is not a person: only `watch` reads the chat');
  const event = { type: 'text_delta', delta: 'abc', chatId: 'ac-2' };
  manager._capturedHandler(event);
  assert.deepEqual(ws._sent.find((m) => m.type === 'text_delta'), event);
});

test("reset creates a chat on the bound chat's backend and answers chat_created; the socket stays", async () => {
  const { ws, manager } = await sendMsg({ type: 'reset' });
  assert.deepEqual(manager.calls.createChat, [['w1', 'pi']]);
  const created = ws._sent.find((m) => m.type === 'chat_created');
  assert.equal(created.chatId, 'chat-123');
  // Regression: a browser probe found three new sessions in a row still showed
  // ONE in the history panel, because the reply carried no chats[].
  assert.deepEqual(created.chats.map((c) => c.id), ['ac-1', 'ac-2']);
  await ws.emit('message', JSON.stringify({ type: 'prompt', text: 'next' }));
  assert.equal(manager.calls.prompt[0][1], 'ac-1', 'the next prompt still goes to the bound chat');
});

test('run_as_task calls manager.runAsTask and replies with task_spawned', async () => {
  const { ws, manager } = await sendMsg({ type: 'run_as_task', prompt: 'do x', mode: 'worktree' });
  assert.equal(manager.calls.runAsTask.length, 1);
  const [wsId, payload] = manager.calls.runAsTask[0];
  assert.equal(wsId, 'w1');
  assert.equal(payload.prompt, 'do x');
  assert.equal(payload.mode, 'worktree');
  assert.equal(ws._sent.find((m) => m.type === 'task_spawned').thread.id, 't-1');
});

test('binary frame does not throw (av no-op with null sttService)', async () => {
  const ws = makeFakeWs();
  await connect(ws, makeFakeManager());
  await assert.doesNotReject(async () => { await ws.emit('message', Buffer.from('audio'), true); });
});

test('close calls unsub and does not throw', async () => {
  const ws = makeFakeWs();
  const manager = makeFakeManager();
  await connect(ws, manager);
  await assert.doesNotReject(async () => { await ws.emit('close'); });
  assert.equal(manager._unsubCalled, true, 'unsub should have been called on close');
});

test('unknown message type replies with an error', async () => {
  const { ws } = await sendMsg({ type: 'nonsense' });
  assert.match(ws._sent.find((m) => m.type === 'error').error, /unknown message/);
});

test('set_backend that creates a chat answers chat_created and keeps the socket on its chat', async () => {
  const { ws, manager } = await sendMsg({ type: 'set_backend', backend: 'claude-code' });
  assert.deepEqual(manager.calls.createChat, [['w1', 'claude-code']]);
  assert.equal(ws._sent.find((m) => m.type === 'chat_created').chatId, 'chat-123');
  assert.equal(ws._sent.some((m) => m.type === 'agent_history'), false);
});

test('set_model forwards to manager.setModel and replies with agent_history', async () => {
  const { ws, manager } = await sendMsg({ type: 'set_model', modelSpec: 'opus' });
  assert.deepEqual(manager.calls.setModel, [['w1', 'ac-1', 'opus']]);
  assert.ok(ws._sent.find((m) => m.type === 'agent_history'), 'expected an agent_history reply');
});

test('set_context_level forwards to manager.setContextLevel with the level', async () => {
  const { manager } = await sendMsg({ type: 'set_context_level', level: 'full' });
  assert.deepEqual(manager.calls.setContextLevel, [['w1', 'ac-1', 'full']]);
});

test('rewind_to_message calls manager.rewind and replies with agent_history + rewoundPrompt', async () => {
  const ws = makeFakeWs();
  const manager = makeFakeManager();
  manager.getTranscript = async () => [{ id: 'am-1', role: 'user', content: 'kept' }];
  await connect(ws, manager);
  await ws.emit('message', JSON.stringify({ type: 'rewind_to_message', messageId: 'am-7' }), false);
  assert.deepEqual(manager.calls.rewind, [['w1', 'ac-1', 'am-7']]);
  const reply = ws._sent.find((m) => m.type === 'agent_history');
  assert.equal(reply.rewoundPrompt, 'the rewound prompt');
  assert.equal('snapshotChatId' in reply, false, 'a rewind makes no copy to point at');
  // The truncated transcript carries stable ids so the client stops inventing them.
  assert.deepEqual(reply.messages, [{ id: 'am-1', role: 'user', content: 'kept' }]);
});

test('undo_rewind calls manager.undoRewind on the bound chat and replies with agent_history', async () => {
  const { ws, manager } = await sendMsg({ type: 'undo_rewind' });
  assert.deepEqual(manager.calls.undoRewind, [['w1', 'ac-1']]);
  assert.ok(ws._sent.find((m) => m.type === 'agent_history'), 'expected an agent_history reply');
});

test('fork_from_message forks the bound chat and answers chat_created naming the source', async () => {
  const { ws, manager } = await sendMsg({ type: 'fork_from_message', messageId: 'am-3' });
  assert.deepEqual(manager.calls.fork, [['w1', 'ac-1', 'am-3']]);
  const created = ws._sent.find((m) => m.type === 'chat_created');
  assert.equal(created.chatId, 'ac-fork-1');
  assert.equal(created.forkedFromChatId, 'ac-1');
});

test('setupWorkspaceAgentWebSocket returns a wss', () => {
  const { wss } = setupWorkspaceAgentWebSocket('/proj', {
    wsManager: {}, threadManager: {}, sttService: null, ttsService: null, manager: makeFakeManager(),
  });
  assert.ok(wss, 'expected a wss');
  assert.equal(typeof wss.on, 'function');
});

// --- Chat CRUD over the wire --------------------------------------------------

test('rename_chat patches the title and answers with fresh history', async () => {
  const { ws, manager } = await sendMsg({ type: 'rename_chat', chatId: 'ac-1', title: '  Renamed  ' });
  assert.deepEqual(manager.calls.updateChat, [['w1', 'ac-1', { title: 'Renamed' }]]);
  assert.ok(ws._sent.some(m => m.type === 'agent_history'), 'the panel must be told, or its list stays stale');
});

test('set_pinned and set_archived coerce to booleans', async () => {
  const pin = await sendMsg({ type: 'set_pinned', chatId: 'ac-1', pinned: 'yes' });
  assert.deepEqual(pin.manager.calls.updateChat, [['w1', 'ac-1', { pinned: true }]]);
  const arch = await sendMsg({ type: 'set_archived', chatId: 'ac-1' });
  assert.deepEqual(arch.manager.calls.updateChat, [['w1', 'ac-1', { archived: false }]]);
});

test("delete_chat of ANOTHER chat removes it and answers with the bound chat's history", async () => {
  const { ws, manager } = await sendMsg({ type: 'delete_chat', chatId: 'ac-2' });
  assert.deepEqual(manager.calls.deleteChat, [['w1', 'ac-2']]);
  assert.equal(ws._sent.find(m => m.type === 'agent_history').chatId, 'ac-1');
});

test('delete_chat of the BOUND chat answers chat_deleted', async () => {
  const { ws } = await sendMsg({ type: 'delete_chat', chatId: 'ac-1' });
  const deleted = ws._sent.find(m => m.type === 'chat_deleted');
  assert.equal(deleted.chatId, 'ac-1');
  assert.ok(Array.isArray(deleted.chats));
});

// --- Task 1.4: a socket BOUND to one chat (`&chat=<id>`) -----------------------
// Bound sockets let the panel keep one socket per open chat tab, so several
// chats of one workspace stream side by side. These use the REAL manager with
// fake backends: the property under test is that two sockets on one manager
// do not cross-talk, which a fake manager cannot show.

import fs from 'fs';
import os from 'os';
import path from 'path';
import { makeFakeBackend } from '../scripts/core/agent-backend.js';
import { WorkspaceAgentManager } from '../scripts/dashboard/server/lib/workspace-agent-manager.js';

function makeRealManager() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-bound-'));
  const mgr = new WorkspaceAgentManager({
    backendFactory: (w, chat) => makeFakeBackend({
      name: chat.backend,
      script: (input) => [
        { type: 'text_delta', delta: `delta:${input.text.split('\n').pop()}` },
        { type: 'turn_end', text: 'ok' },
        { type: 'agent_end' },
      ],
    }),
    wsManager: { get(id) { return { id, directory: dir }; } },
    projectRoot: dir,
    threadManager: { async delegate() { return {}; } },
    memorySearch: async () => [],
    computeChanges: () => ({ base: null, files: [] }),
    readSettings: () => ({ max_parallel_chats: 4, fast_mode_enabled: false }),
  });
  return mgr;
}

const deltasOf = (ws) => ws._sent.filter(m => m.type === 'text_delta').map(m => m.delta);

test('bound: two sockets bound to two chats of one workspace stream independently', async () => {
  const mgr = makeRealManager();
  const a = await mgr.createChat('w1', { backend: 'pi' });
  const b = await mgr.createChat('w1', { backend: 'pi' });
  const wsA = makeFakeWs();
  const wsB = makeFakeWs();
  await handleAgentConnection(wsA, { workspaceId: 'w1', chatId: a.id, manager: mgr });
  await handleAgentConnection(wsB, { workspaceId: 'w1', chatId: b.id, manager: mgr });

  await wsA.emit('message', JSON.stringify({ type: 'prompt', text: 'for-A' }));
  await wsB.emit('message', JSON.stringify({ type: 'prompt', text: 'for-B' }));

  assert.deepEqual(deltasOf(wsA), ['delta:for-A']);
  assert.deepEqual(deltasOf(wsB), ['delta:for-B']);
  assert.ok(wsA._sent.filter(m => m.chatId).every(m => m.chatId === a.id), "A never sees B's events");
});

test('bound: watching reads the chat, and agent_history carries chatId, turnActive and activity', async () => {
  const mgr = makeRealManager();
  const a = await mgr.createChat('w1', { backend: 'pi' });
  await mgr.prompt('w1', a.id, { text: 'hi' }); // ends unread: nobody viewing
  assert.equal(mgr.getActivity('w1', a.id).state, 'unread');
  const ws = makeFakeWs();
  await handleAgentConnection(ws, { workspaceId: 'w1', chatId: a.id, manager: mgr });
  await ws.emit('message', JSON.stringify({ type: 'watch', watching: true }));
  assert.equal(mgr.getActivity('w1', a.id).state, 'idle', 'watch = read');
  await ws.emit('message', JSON.stringify({ type: 'subscribe' }));
  const h = ws._sent.find(m => m.type === 'agent_history');
  assert.equal(h.chatId, a.id);
  assert.equal(h.turnActive, false);
  assert.equal(h.activity.state, 'idle');
});

test('bound: an unknown chat id fails loudly, and a prompt to it is refused, not redirected', async () => {
  const mgr = makeRealManager();
  await mgr.createChat('w1', { backend: 'pi' });
  const ws = makeFakeWs();
  await handleAgentConnection(ws, { workspaceId: 'w1', chatId: 'ac-nope-000000', manager: mgr });
  await ws.emit('message', JSON.stringify({ type: 'subscribe' }));
  assert.match(ws._sent.find(m => m.type === 'error').error, /not found/);
  await ws.emit('message', JSON.stringify({ type: 'prompt', text: 'x' }));
  assert.equal(ws._sent.filter(m => m.type === 'error').length, 2);
  assert.deepEqual(deltasOf(ws), []);
  assert.equal((await mgr.listChats('w1')).length, 1, 'no chat was created for it');
});

test('create_chat answers chat_created with chats[], and the socket stays on its chat', async () => {
  const mgr = makeRealManager();
  const a = await mgr.createChat('w1', { backend: 'pi' });
  const ws = makeFakeWs();
  await handleAgentConnection(ws, { workspaceId: 'w1', chatId: a.id, manager: mgr });
  await ws.emit('message', JSON.stringify({ type: 'create_chat', backend: 'claude-code' }));
  const created = ws._sent.find(m => m.type === 'chat_created');
  assert.ok(created, 'answers chat_created');
  assert.ok(created.chats.some(c => c.id === created.chatId && c.backend === 'claude-code'));
  await ws.emit('message', JSON.stringify({ type: 'prompt', text: 'x' }));
  assert.ok(deltasOf(ws).includes('delta:x'), 'the prompt ran on the bound chat');
  assert.ok(ws._sent.filter(m => m.type === 'text_delta').every(m => m.chatId === a.id));
});

test('set_backend on an EMPTY chat keeps its id and rewrites its backend', async () => {
  const mgr = makeRealManager();
  const a = await mgr.createChat('w1', { backend: 'pi' });
  const ws = makeFakeWs();
  await handleAgentConnection(ws, { workspaceId: 'w1', chatId: a.id, manager: mgr });
  await ws.emit('message', JSON.stringify({ type: 'subscribe' })); // builds a pi runtime
  await ws.emit('message', JSON.stringify({ type: 'set_backend', backend: 'claude-code' }));
  const h = ws._sent.filter(m => m.type === 'agent_history').at(-1);
  assert.equal(h.chatId, a.id, 'same chat');
  assert.equal(h.backend, 'claude-code', 'rebuilt on the new backend');
  assert.equal((await mgr.listChats('w1')).length, 1, 'no new chat');
});

test('set_backend on a chat WITH messages creates a new chat and answers chat_created', async () => {
  const mgr = makeRealManager();
  const a = await mgr.createChat('w1', { backend: 'pi' });
  const ws = makeFakeWs();
  await handleAgentConnection(ws, { workspaceId: 'w1', chatId: a.id, manager: mgr });
  await ws.emit('message', JSON.stringify({ type: 'prompt', text: 'hello' }));
  await ws.emit('message', JSON.stringify({ type: 'set_backend', backend: 'claude-code' }));
  const created = ws._sent.find(m => m.type === 'chat_created');
  assert.notEqual(created.chatId, a.id);
  assert.equal(created.backend, 'claude-code');
  // The one harness rule (chat UX plan E): the new chat CONTINUES this one, and says so.
  assert.deepEqual(created.continuedFrom, { chatId: a.id, title: null });
  assert.equal((await mgr.listChats('w1')).length, 2);
});
