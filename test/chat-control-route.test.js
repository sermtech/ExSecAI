/**
 * The chat_control action door (POST /api/chat/control -> setupChatWebSocket's
 * chatControl): the owner asks the agent "start a fresh chat" / "rewind to my last
 * message" / "fork this", the agent's tool queues it, and it runs when THAT chat's
 * turn ends -- never mid-turn, where a rewind would tear down the turn calling it.
 * Driven through the REAL handler, pool, managers and routers (only the Pi session
 * is fake), as test/chat-socket-parallel.test.js. Spec: docs/decisions/2026-10.md.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import { setupChatWebSocket, createChatRestRouter } from '../scripts/dashboard/server/routes/realtime/chat.js';
import { MainChatPool } from '../scripts/dashboard/server/lib/main-chat-pool.js';
import * as chatStore from '../scripts/dashboard/server/lib/chat-store.js';
import { initModelCatalog, ModelNotFoundError } from '../scripts/core/model-catalog.js';
import { writePack } from './helpers/agent-pack-fixture.js';
import { loadAgentRole } from '../scripts/core/agent-role.js';

const OPEN = 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function tempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-chat-control-'));
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify({
    chat_backend: 'pi',
    chat_inactivity_timeout_minutes: 0,
    factory_enable_multiagent_injection: false,
    factory_enable_pre_execution_planning: false,
    factory_enable_evaluation: false,
    factory_enable_checkpoints: false,
    factory_enable_skill_extraction: false,
    factory_enable_model_per_role: false,
  }));
  return root;
}

function fakeSession() {
  const subs = new Set();
  const s = {
    isStreaming: false,
    model: { provider: 'fake', id: 'fake' },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    emit(e) { for (const fn of [...subs]) fn(e); },
    prompt() {
      s.isStreaming = true;
      s.emit({ type: 'agent_start' });
      return new Promise((resolve) => { s._resolve = resolve; });
    },
    say(text) { s.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } }); },
    finish(text) {
      s.say(text);
      s.emit({ type: 'turn_end' });
      s.isStreaming = false;
      s.emit({ type: 'agent_end' });
      s._resolve?.();
    },
    abort() { s.isStreaming = false; s.emit({ type: 'agent_end' }); s._resolve?.(); },
    getSessionStats() { return { cost: 0 }; },
  };
  return s;
}

function createFakeWs() {
  const handlers = {};
  return {
    readyState: OPEN,
    sent: [],
    on(event, handler) { handlers[event] = handler; },
    emit(event, ...args) { return handlers[event]?.(...args); },
    send(data) { this.sent.push(JSON.parse(data)); },
  };
}

function setup() {
  const root = tempRoot();
  const sessions = [];
  const bootOpts = [];
  const mainChats = new MainChatPool(root, {
    managerOptions: {
      bootstrap: async (_root, opts) => { bootOpts.push(opts); const session = fakeSession(); sessions.push(session); return { session }; },
      disposeSession: async () => {},
      // reloadModel's registry lookup over CATALOG (below), never the real pi registry.
      resolveModel: async (_r, _p, spec) => {
        const m = CATALOG.find((c) => `${c.provider}/${c.id}` === (spec || 'fake/fake'));
        if (!m) throw new ModelNotFoundError(spec, 'test', { getAll: () => CATALOG, find: () => null });
        return { model: m, provider: m.provider, modelId: m.id, modelRegistry: { find: (p, id) => CATALOG.find((c) => c.provider === p && c.id === id) } };
      },
    },
    reflect: null,
  });
  const { wss, chatControl } = setupChatWebSocket(root, mainChats, {});
  const connect = (chatId) => { const ws = createFakeWs(); wss.emit('connection', ws, { url: `/ws/chat?chat=${chatId}` }); return ws; };
  return { root, sessions, bootOpts, mainChats, connect, chatControl };
}

const send = (ws, m) => ws.emit('message', Buffer.from(JSON.stringify(m)), false);
const lastOf = (ws, type) => [...ws.sent].reverse().find((m) => m.type === type);
const shownChat = (ws) => lastOf(ws, 'chat_history')?.chatId;
async function until(pred, what) {
  for (let i = 0; i < 200; i++) { if (pred()) return; await sleep(10); }
  throw new Error(`timed out waiting for ${what}`);
}
const contents = (root, id) => chatStore.loadChat(root, id).messages.map((m) => m.content);

/** A chat with history, a tab on it, and a turn RUNNING (mid tool call) for `request`. */
async function running(history, request) {
  const env = setup();
  const id = chatStore.createChat(env.root, { messages: history }).id;
  const tab = env.connect(id);
  send(tab, { type: 'prompt', text: request, chatId: id });
  await until(() => env.sessions.length === 1 && env.sessions[0].isStreaming, 'the turn to run');
  env.sessions[0].say('On it. ');
  await until(() => env.mainChats.peek(id)?.manager.isRunning(), 'the lane to report running');
  return { ...env, id, tab, session: env.sessions[0] };
}

let seq = 0;
const H = (...pairs) => pairs.flatMap(([u, a]) => [
  { id: `msg-${++seq}-fixture`, role: 'user', content: u },
  { id: `msg-${++seq}-fixture`, role: 'assistant', content: a },
]);

test('new_chat waits for the turn to end, then moves the tab to a fresh chat; the old chat keeps everything', async () => {
  const { root, id, tab, session, chatControl } = await running(H(['hello', 'hi']), 'start a fresh chat');
  const r = chatControl.request({ chatId: id, action: 'new_chat' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.queued, true);
  await sleep(30);
  assert.equal(shownChat(tab), id, 'nothing moves while the turn runs');
  session.finish('Starting a fresh chat.');
  await until(() => shownChat(tab) !== id, 'the tab to move');
  const fresh = shownChat(tab);
  assert.deepEqual(contents(root, fresh), []);
  assert.deepEqual(contents(root, id), ['hello', 'hi', 'start a fresh chat', 'On it. Starting a fresh chat.']);
});

test('new_chat with a carry summary opens the fresh chat with that summary in it', async () => {
  const { root, id, tab, session, chatControl } = await running(H(['plan the trip', 'Lisbon, 3 days']), 'fresh chat but keep the gist');
  assert.equal(chatControl.request({ chatId: id, action: 'new_chat', carrySummary: 'Trip: Lisbon, 3 days.' }).status, 200);
  session.finish('Fresh chat, gist carried.');
  await until(() => shownChat(tab) !== id, 'the tab to move');
  const fresh = chatStore.loadChat(root, shownChat(tab)).messages;
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].role, 'assistant');
  assert.match(fresh[0].content, /Trip: Lisbon, 3 days\./);
  assert.equal(lastOf(tab, 'chat_history').messages.length, 1, 'the tab shows it');
});

test('rewind removes the previous exchange AND the request in place, returns the prompt, and keeps it for undo', async () => {
  const { root, id, tab, session, chatControl } = await running(H(['first', 'one'], ['second', 'two']), 'rewind to my last message');
  const r = chatControl.request({ chatId: id, action: 'rewind' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.description, /second/);
  session.finish('Rewinding.');
  await until(() => lastOf(tab, 'chat_history')?.rewoundPrompt, 'the rewind to land');
  const h = lastOf(tab, 'chat_history');
  assert.equal(h.chatId, id);
  assert.equal(h.rewoundPrompt, 'second');
  assert.deepEqual(contents(root, id), ['first', 'one']);
  assert.equal(chatStore.listChats(root).length, 1, 'no copy of the chat is made');
  assert.ok(chatStore.loadChat(root, id).rewindUndo.messages.some((m) => m.content === 'rewind to my last message'),
    'the removed request is kept on the chat for Undo');
});

test('rewind count=2 goes back two of the user\'s messages', async () => {
  const { root, id, tab, session, chatControl } = await running(H(['a', '1'], ['b', '2'], ['c', '3']), 'go back two');
  assert.equal(chatControl.request({ chatId: id, action: 'rewind', count: 2 }).status, 200);
  session.finish('Going back two.');
  await until(() => lastOf(tab, 'chat_history')?.rewoundPrompt, 'the rewind to land');
  assert.equal(lastOf(tab, 'chat_history').rewoundPrompt, 'b');
  assert.deepEqual(contents(root, id), ['a', '1']);
});

test('rewind with nothing earlier to go back to is refused up front and queues nothing', async () => {
  const { root, id, tab, session, chatControl } = await running([], 'rewind');
  const r = chatControl.request({ chatId: id, action: 'rewind' });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /nothing to rewind/i);
  session.finish('Nothing to rewind.');
  await sleep(50);
  assert.equal(shownChat(tab), id);
  assert.deepEqual(contents(root, id), ['rewind', 'On it. Nothing to rewind.']);
});

test('fork moves the tab to a copy of the whole chat; the original is untouched', async () => {
  const { root, id, tab, session, chatControl } = await running(H(['x', 'y']), 'fork this');
  assert.equal(chatControl.request({ chatId: id, action: 'fork' }).status, 200);
  session.finish('Forking.');
  await until(() => shownChat(tab) !== id, 'the tab to move');
  const fork = shownChat(tab);
  assert.deepEqual(contents(root, fork), contents(root, id));
  assert.equal(chatStore.loadChat(root, fork).parentChatId, id);
});

test('a second request while one is queued is refused; bad input is refused; nothing runs twice', async () => {
  const { root, id, chatControl, session } = await running(H(['x', 'y']), 'new chat');
  assert.equal(chatControl.request({ chatId: id, action: 'new_chat' }).status, 200);
  assert.equal(chatControl.request({ chatId: id, action: 'fork' }).status, 409);
  assert.equal(chatControl.request({ chatId: id, action: 'explode' }).status, 400);
  assert.equal(chatControl.request({ chatId: 'chat-1-nosuch', action: 'new_chat' }).status, 404);
  assert.equal(chatControl.request({ chatId: '../x', action: 'new_chat' }).status, 400);
  assert.equal(chatControl.request({ chatId: id, action: 'rewind', count: 0 }).status, 400);
  session.finish('ok');
  await sleep(600);
  // Exactly ONE fresh chat: the original plus the one the queued new_chat made.
  assert.equal(chatStore.listChats(root).length, 2);
});

test('a request for a chat with no turn running runs right away', async () => {
  const { root, connect, chatControl } = setup();
  const id = chatStore.createChat(root, { messages: H(['x', 'y']) }).id;
  const tab = connect(id);
  assert.equal(chatControl.request({ chatId: id, action: 'new_chat' }).status, 200);
  await until(() => shownChat(tab) !== id, 'the tab to move');
});

test('a channel driving the chat (Telegram) follows it to the fresh chat', async () => {
  const env = await running(H(['x', 'y']), 'new chat');
  env.mainChats._channelChats.set('telegram', env.id);
  assert.equal(env.chatControl.request({ chatId: env.id, action: 'new_chat' }).status, 200);
  env.session.finish('Fresh chat.');
  await until(() => shownChat(env.tab) !== env.id, 'the tab to move');
  assert.equal(env.mainChats.channelChatId('telegram'), shownChat(env.tab));
});

test('POST /api/chat/control reaches the same door', async () => {
  const { root, mainChats, chatControl } = setup();
  const id = chatStore.createChat(root, { messages: H(['x', 'y']) }).id;
  const app = express();
  app.use(express.json());
  app.use('/api/chat', createChatRestRouter(root, { mainChats, getChatSettingsManager: () => null, getChatControl: () => chatControl }));
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/chat/control`;
    const bad = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chatId: id }) });
    assert.equal(bad.status, 400);
    const ok = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chatId: id, action: 'fork' }) });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).queued, true);
  } finally {
    server.close();
  }
});

test('a main chat Pi session is built knowing its own chat (the tool posts it)', async () => {
  const { id, bootOpts, session } = await running(H(['x', 'y']), 'hi');
  assert.equal(bootOpts.at(-1).toolChatId, id);
  session.finish('ok');
});

// --- Review findings, 2026-10-18 ---------------------------------------------------

test('a turn whose lane never reported running (an interjection) still runs its queued action when it stops', async () => {
  const { id, tab, session, chatControl } = await running(H(['x', 'y']), 'hello');
  session.finish('Hi.');
  await sleep(50);
  // An interjection: the session streams, its deltas are withheld, so the lane row
  // never goes to running -- only the session's own flag says it is busy.
  session.isStreaming = true;
  assert.equal(chatControl.request({ chatId: id, action: 'new_chat' }).status, 200);
  await sleep(300);
  assert.equal(shownChat(tab), id, 'held while the session streams');
  session.isStreaming = false;
  await until(() => shownChat(tab) !== id, 'the queued action to run');
});

test('rewind counts back from the message that STARTED the turn, not one typed during it', async () => {
  const { root, id, tab, session, chatControl, mainChats } = await running(H(['first', 'one'], ['second', 'two']), 'rewind to my last message');
  mainChats.runtime(id).manager.appendToHistory({ id: 'msg-99-latetyped', role: 'user', content: 'typed while it worked', timestamp: Date.now() });
  const r = chatControl.request({ chatId: id, action: 'rewind' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  session.finish('Rewinding.');
  await until(() => lastOf(tab, 'chat_history')?.rewoundPrompt, 'the rewind to land');
  assert.equal(lastOf(tab, 'chat_history').rewoundPrompt, 'second');
  assert.deepEqual(contents(root, id), ['first', 'one']);
});

test('a new chat or fork made by chat_control says where the tab came from (movedFrom)', async () => {
  const a = await running(H(['x', 'y']), 'new chat');
  a.chatControl.request({ chatId: a.id, action: 'new_chat' });
  a.session.finish('Fresh.');
  await until(() => shownChat(a.tab) !== a.id, 'the move');
  assert.deepEqual(lastOf(a.tab, 'chat_history').movedFrom, { chatId: a.id, title: null, action: 'new_chat' });
  const b = await running(H(['x', 'y']), 'fork');
  b.chatControl.request({ chatId: b.id, action: 'fork' });
  b.session.finish('Forking.');
  await until(() => shownChat(b.tab) !== b.id, 'the move');
  assert.equal(lastOf(b.tab, 'chat_history').movedFrom.action, 'fork');
});

test('deleting a chat removes its per-chat MCP config file', async () => {
  const { root, mainChats } = setup();
  const id = chatStore.createChat(root, { messages: H(['x', 'y']) }).id;
  const { writePiMcpConfig } = await import('../scripts/dashboard/server/lib/backends/pi-mcp-config.js');
  const cfg = writePiMcpConfig({ projectRoot: root, capabilityTools: true, chatId: id });
  assert.ok(fs.existsSync(cfg));
  await mainChats.deleteChats([id]);
  assert.equal(fs.existsSync(cfg), false);
});

test('a workspace chat Pi session is built knowing its workspace and chat', async () => {
  const { ChatSessionManager } = await import('../scripts/dashboard/server/lib/agent-chat.js');
  const root = tempRoot();
  const bootOpts = [];
  const m = new ChatSessionManager(root, {
    capabilityTools: true,
    dataRoot: root,
    toolChat: { workspaceId: 'fw-3g701ugu', chatId: 'ac-mvgp51py-nmdt3x' },
    bootstrap: async (_root, opts) => { bootOpts.push(opts); return { session: fakeSession() }; },
    disposeSession: async () => {},
  });
  await m.getOrCreateSession();
  assert.equal(bootOpts.at(-1).toolChatId, 'ac-mvgp51py-nmdt3x');
  assert.equal(bootOpts.at(-1).toolWorkspaceId, 'fw-3g701ugu');
});

// --- harness and model (plan 2026-10-21-general-manager.md, B3) -----------------------

// The pi model catalog chat_control checks a pi model against; claude-code has none.
const CATALOG = ['zen/big-pickle', 'zen/glm-flash', 'fake/fake'].map((s) => ({ provider: s.split('/')[0], id: s.split('/')[1] }));
await initModelCatalog('unused', {
  buildInfra: async () => ({ modelRegistry: { getAll: () => CATALOG, find: (p, id) => CATALOG.find((m) => m.provider === p && m.id === id) } }),
});

/** A General chat on `backend` with history, a tab on it, no turn running (requests run at once). */
function idleChat(backend, extra = {}) {
  const env = setup();
  const id = chatStore.createChat(env.root, { backend, messages: H(['x', 'y']), ...extra }).id;
  return { ...env, id, tab: env.connect(id) };
}

test('new_chat with nothing named stays on this chat\'s harness AND model', async () => {
  const { root, id, tab, chatControl } = idleChat('claude-code', { model: 'opus' });
  const r = chatControl.request({ chatId: id, action: 'new_chat' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await until(() => shownChat(tab) !== id, 'the tab to move');
  const fresh = chatStore.loadChat(root, shownChat(tab));
  assert.deepEqual([fresh.backend, fresh.model], ['claude-code', 'opus']);
});

test('new_chat on a NAMED harness and model opens there (claude-code has no catalog, so its model is taken as named)', async () => {
  const { root, id, tab, chatControl } = idleChat('pi');
  const r = chatControl.request({ chatId: id, action: 'new_chat', harness: 'claude-code', model: 'opus' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.description, 'start a fresh chat on claude-code with opus');
  await until(() => shownChat(tab) !== id, 'the tab to move');
  const fresh = chatStore.loadChat(root, shownChat(tab));
  assert.deepEqual([fresh.backend, fresh.model], ['claude-code', 'opus']);
  assert.equal(lastOf(tab, 'chat_history').chatBackend, 'claude-code');
});

test('an unknown harness is REFUSED naming the legal list; an unknown pi model is refused with the closest names', () => {
  const { id, chatControl } = idleChat('pi');
  const h = chatControl.request({ chatId: id, action: 'new_chat', harness: 'opencode' });
  assert.equal(h.status, 400);
  assert.equal(h.body.error, 'harness must be one of "pi" or "claude-code", got "opencode"');
  const m = chatControl.request({ chatId: id, action: 'new_chat', model: 'zen/big-pickel' });
  assert.equal(m.status, 400);
  assert.match(m.body.error, /^model "zen\/big-pickel" is not in the pi model catalog; closest: zen\/big-pickle/);
  // The model is checked against the TARGET harness's catalog, not the source's.
  const onPi = idleChat('claude-code');
  assert.equal(onPi.chatControl.request({ chatId: onPi.id, action: 'fork', harness: 'pi', model: 'opus', carrySummary: 's' }).status, 400);
  assert.equal(onPi.chatControl.request({ chatId: onPi.id, action: 'set_model', model: 'zen/big-pickle' }).status, 200,
    'a claude-code chat\'s model is not checked against the pi catalog');
});

test('harness and model are refused where they do not apply; set_model needs a model', () => {
  const { id, chatControl } = idleChat('pi');
  const req = (b) => chatControl.request({ chatId: id, ...b });
  assert.match(req({ action: 'rewind', harness: 'pi' }).body.error, /harness applies to new_chat and fork only/);
  assert.match(req({ action: 'set_model', harness: 'pi', model: 'zen/big-pickle' }).body.error, /harness applies to new_chat and fork only/);
  assert.match(req({ action: 'rewind', model: 'zen/big-pickle' }).body.error, /model applies to new_chat, fork and set_model only/);
  assert.match(req({ action: 'set_model' }).body.error, /set_model needs model/);
  assert.match(req({ action: 'set_model', model: '  ' }).body.error, /non-empty model name/);
});

test('a fork onto ANOTHER harness needs a carry summary, and becomes a new chat there carrying it', async () => {
  const { root, id, tab, chatControl } = idleChat('pi');
  const bare = chatControl.request({ chatId: id, action: 'fork', harness: 'claude-code' });
  assert.equal(bare.status, 400);
  assert.match(bare.body.error, /a fork onto claude-code cannot copy this pi transcript.*carrySummary/);
  const r = chatControl.request({ chatId: id, action: 'fork', harness: 'claude-code', carrySummary: 'We chose Lisbon.' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.description, 'fork this chat on claude-code carrying a summary');
  await until(() => shownChat(tab) !== id, 'the tab to move');
  const fresh = chatStore.loadChat(root, shownChat(tab));
  assert.equal(fresh.backend, 'claude-code');
  assert.deepEqual(fresh.messages.map((m) => m.role), ['assistant']);
  assert.match(fresh.messages[0].content, /We chose Lisbon\./);
  assert.equal(lastOf(tab, 'chat_history').movedFrom.action, 'fork');
  assert.deepEqual(contents(root, id), ['x', 'y'], 'the source is untouched');
});

test('a fork keeps the agent role on BOTH paths: same harness (copied history) and another harness (role text re-applied)', async () => {
  const { root, id, tab, chatControl } = idleChat('pi', { agent: 'general-manager' });
  writePack(path.join(root, 'AGENTS'), 'general-manager', { kind: 'system', persona: 'You are the General Manager.' });
  assert.equal(chatControl.request({ chatId: id, action: 'fork' }).status, 200);
  await until(() => shownChat(tab) !== id, 'the same-harness fork');
  const same = chatStore.loadChat(root, shownChat(tab));
  assert.equal(same.agent, 'general-manager');

  assert.equal(chatControl.request({ chatId: same.id, action: 'fork', harness: 'claude-code', carrySummary: 'We chose Lisbon.' }).status, 200);
  await until(() => shownChat(tab) !== same.id, 'the cross-harness fork');
  const cross = chatStore.loadChat(root, shownChat(tab));
  assert.equal(cross.backend, 'claude-code');
  assert.equal(cross.agent, 'general-manager', 'the role is kept, as on a same-harness fork');
  // As a set_agent on that chat would read: what came before, then the role's text.
  assert.deepEqual(cross.messages.map((m) => m.role), ['assistant', 'system']);
  assert.match(cross.messages[0].content, /We chose Lisbon\./);
  assert.equal(cross.messages[1].content, `[Agent switched to general-manager]\n\n${loadAgentRole(path.join(root, 'AGENTS'), 'general-manager').body}`);
});

test('a same-harness fork keeps the chat\'s harness and model (a Claude chat used to fork into pi)', async () => {
  const { root, id, tab, chatControl } = idleChat('claude-code', { model: 'opus' });
  assert.equal(chatControl.request({ chatId: id, action: 'fork' }).status, 200);
  await until(() => shownChat(tab) !== id, 'the tab to move');
  const fork = chatStore.loadChat(root, shownChat(tab));
  assert.deepEqual([fork.backend, fork.model, fork.parentChatId], ['claude-code', 'opus', id]);
  assert.deepEqual(contents(root, fork.id), contents(root, id));
});

test('set_model changes THIS Claude chat\'s model only; its tab is re-sent the chat with the new model', async () => {
  const { root, id, tab, chatControl } = idleChat('claude-code');
  const other = chatStore.createChat(root, { backend: 'claude-code' }).id;
  const r = chatControl.request({ chatId: id, action: 'set_model', model: 'opus' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.description, 'switch this chat to opus');
  await until(() => chatStore.loadChat(root, id).model === 'opus', 'the model to land');
  assert.equal(chatStore.loadChat(root, other).model, null);
  await until(() => lastOf(tab, 'chat_history')?.chatClaudeModel === 'opus', 'the tab to show it');
  assert.equal(shownChat(tab), id, 'set_model moves no tab');
});

test('set_model on a General PI chat changes THAT chat only; the global default and other Pi chats stay (owner, 2026-10-21)', async () => {
  const { root, id, tab, chatControl } = idleChat('pi');
  const settings = path.join(root, 'CONFIG', 'advanced-settings.json');
  fs.writeFileSync(settings, JSON.stringify({ ...JSON.parse(fs.readFileSync(settings, 'utf8')), chat_model_override: 'zen/glm-flash' }));
  const other = chatStore.createChat(root, { backend: 'pi' }).id;
  const r = chatControl.request({ chatId: id, action: 'set_model', model: 'zen/big-pickle' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await until(() => chatStore.loadChat(root, id).model === 'zen/big-pickle', 'the model to land on the chat record');
  assert.equal(chatStore.loadChat(root, other).model, null, 'another Pi chat keeps following the default');
  assert.equal(JSON.parse(fs.readFileSync(settings, 'utf8')).chat_model_override, 'zen/glm-flash', 'the global default is not written');
  await until(() => lastOf(tab, 'chat_history')?.chatModel === 'zen/big-pickle', 'the tab to show it');
  assert.equal(shownChat(tab), id, 'set_model moves no tab');
  const bad = chatControl.request({ chatId: id, action: 'set_model', model: 'zen/big-pickel' });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /not in the pi model catalog; closest: zen\/big-pickle/);
});

test('new_chat from a General Manager chat (its own chat_control) makes a GM chat, so the owner keeps a manager', async () => {
  const { root, id, tab, session, chatControl } = await running(H(['status?', 'all quiet']), 'start a fresh chat');
  writePack(path.join(root, 'AGENTS'), 'general-manager', { kind: 'system', persona: 'You are the General Manager.' });
  chatStore.setAgent(root, id, 'general-manager');
  assert.equal(chatControl.request({ chatId: id, action: 'new_chat' }).status, 200);
  session.finish('Fresh manager chat.');
  await until(() => shownChat(tab) !== id, 'the tab to move');
  const fresh = chatStore.loadChat(root, shownChat(tab));
  assert.equal(fresh.agent, 'general-manager');
  assert.match(fresh.messages.at(-1).content, /^\[Agent switched to general-manager\]/);
});
