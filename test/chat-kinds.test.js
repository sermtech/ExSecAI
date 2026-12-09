/**
 * lib/chat-kinds.js -- the chat-kind adapters (plan docs/plans/2026-10-21-general-manager.md,
 * step B2): `general` over the main chat pool, `workspace` over the workspace agent
 * manager. Every behaviour is driven for a Pi chat AND a Claude Code chat in each kind,
 * because "organise by kind, never by harness" is only true if both harnesses pass the
 * same assertions.
 *
 * Faked at the backend boundary only, as the existing suites do: a fake Pi session
 * (test/chat-control-route.test.js), a fake Claude backend (test/chat-backend-switch.test.js)
 * and makeFakeBackend for workspace chats (test/workspace-chat-control.test.js). The pool,
 * managers, routers, stores and the chat socket are the real ones. The setup lives in
 * test/fixtures/chat-kinds-env.js, shared with the fleet tests.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { setupChatWebSocket } from '../scripts/dashboard/server/routes/realtime/chat.js';
import {
  GENERAL_PROJECT_ID, TAIL_MAX_LAST, TAIL_MAX_CHARS, ChatNotFoundError, carryExcerpt,
} from '../scripts/dashboard/server/lib/chat-kinds.js';
import * as chatStore from '../scripts/dashboard/server/lib/chat-store.js';
import { createAgentChat, readAgentChat, buildAgentTranscript, appendAgentEvent } from '../scripts/dashboard/server/lib/agent-store.js';
import { HARNESSES, sleep, until, general, workspace } from './fixtures/chat-kinds-env.js';
import { initModelCatalog, ModelNotFoundError } from '../scripts/core/model-catalog.js';

/** `n` user/assistant exchanges plus one system line in the middle. */
function exchanges(n) {
  const out = [];
  for (let i = 1; i <= n; i++) {
    out.push({ id: `msg-u${i}-x`, role: 'user', content: `question ${i}` });
    if (i === 2) out.push({ id: `sys-${i}`, role: 'system', content: 'a system line' });
    out.push({ id: `msg-a${i}-x`, role: 'assistant', content: `answer ${i} `.repeat(20) });
  }
  return out;
}

test('general list: one General project; each chat row carries its backend and its OWN model', async () => {
  const g = general();
  const pi = g.chat('pi');
  const claude = g.chat('claude-code', { model: 'opus' });
  const [project, ...rest] = await g.kind.list({ costTotals: new Map([[`chat:general/${claude}`, 0.25]]) });
  assert.equal(rest.length, 0);
  assert.deepEqual([project.id, project.kind, project.directory], [GENERAL_PROJECT_ID, 'general', g.root]);
  const rows = Object.fromEntries(project.chats.map((c) => [c.id, c]));
  assert.deepEqual([rows[pi].backend, rows[pi].model, rows[pi].costUsd], ['pi', null, null]);
  assert.deepEqual([rows[claude].backend, rows[claude].model, rows[claude].costUsd], ['claude-code', 'opus', 0.25]);
});

for (const harness of HARNESSES) {
  test(`general tail (${harness}): the last N said, cut to maxChars, bounds refused`, () => {
    const g = general();
    const id = g.chat(harness, { messages: exchanges(10) });
    const t = g.kind.tail(g.ref(id));
    assert.equal(t.harness, harness);
    assert.equal(t.messages.length, 6, 'default 6');
    assert.equal(t.omitted, 14, '20 said, system lines are not counted');
    assert.deepEqual(t.messages.map((m) => m.role), ['user', 'assistant', 'user', 'assistant', 'user', 'assistant']);
    assert.equal(t.messages.at(-1).id, 'msg-a10-x');
    assert.ok(t.messages.every((m) => m.content.length <= 400));
    const short = g.kind.tail(g.ref(id), { last: 2, maxChars: 5 });
    assert.deepEqual(short.messages, [
      { id: 'msg-u10-x', role: 'user', content: 'quest', truncated: true },
      { id: 'msg-a10-x', role: 'assistant', content: 'answe', truncated: true },
    ]);
    assert.throws(() => g.kind.tail(g.ref(id), { last: TAIL_MAX_LAST + 1 }), RangeError);
    assert.throws(() => g.kind.tail(g.ref(id), { last: 0 }), RangeError);
    assert.throws(() => g.kind.tail(g.ref(id), { maxChars: TAIL_MAX_CHARS + 1 }), RangeError);
    assert.throws(() => g.kind.tail(g.ref('chat-1-nosuch')), /not found/);
  });
}

test('general newChat with nothing named stays on the source harness AND model', async () => {
  const g = general();
  const claude = g.chat('claude-code', { model: 'opus', messages: exchanges(1) });
  const fromClaude = await g.kind.newChat(g.ref(claude));
  assert.deepEqual([fromClaude.harness, fromClaude.model], ['claude-code', 'opus']);
  assert.deepEqual([chatStore.loadChat(g.root, fromClaude.chatId).backend, chatStore.loadChat(g.root, fromClaude.chatId).model], ['claude-code', 'opus']);
  const pi = g.chat('pi', { messages: exchanges(1) });
  const fromPi = await g.kind.newChat(g.ref(pi));
  assert.deepEqual([fromPi.harness, fromPi.model, chatStore.loadChat(g.root, fromPi.chatId).backend], ['pi', null, 'pi']);
});

test('general newChat on a NAMED harness: the source model does not travel; a named model does; a summary is carried', async () => {
  const g = general();
  const claude = g.chat('claude-code', { model: 'opus', title: 'Trip', messages: exchanges(1) });
  const onPi = await g.kind.newChat(g.ref(claude), { harness: 'pi', carrySummary: 'Lisbon, 3 days.' });
  assert.deepEqual([onPi.harness, onPi.model], ['pi', null]);
  const fresh = chatStore.loadChat(g.root, onPi.chatId);
  assert.equal(fresh.backend, 'pi');
  assert.deepEqual(fresh.messages.map((m) => [m.role, m.content]), [['assistant', 'Carried over from "Trip":\n\nLisbon, 3 days.']]);
  const pi = g.chat('pi', { messages: exchanges(1) });
  const onClaude = await g.kind.newChat(g.ref(pi), { harness: 'claude-code', model: 'sonnet' });
  assert.deepEqual([chatStore.loadChat(g.root, onClaude.chatId).backend, chatStore.loadChat(g.root, onClaude.chatId).model], ['claude-code', 'sonnet']);
  await assert.rejects(() => g.kind.newChat(g.ref(pi), { harness: 'claude' }), /Invalid backend: claude \(expected "pi" or "claude-code"\)/);
});

test('general setModel on a Claude chat is PER CHAT: X changes, Y does not, and only X\'s live child is retuned', async () => {
  const g = general();
  const x = g.chat('claude-code');
  const y = g.chat('claude-code');
  const bx = g.mainChats.runtime(x).manager.ensureClaude();
  const by = g.mainChats.runtime(y).manager.ensureClaude();
  assert.equal(bx.deps.model, 'claude-default', 'a chat with no model runs the global default');
  await g.kind.setModel(g.ref(x), 'opus');
  assert.equal(chatStore.loadChat(g.root, x).model, 'opus');
  assert.equal(chatStore.loadChat(g.root, y).model, null);
  assert.deepEqual(bx.calls.models, ['opus']);
  assert.deepEqual(by.calls.models, []);
  assert.equal(g.mainChats.runtime(x).manager.getActiveModelOverride(), 'opus');
  assert.equal(g.mainChats.runtime(y).manager.getActiveModelOverride(), 'claude-default');
  // The global setting is untouched by a per-chat pick ...
  assert.equal(JSON.parse(fs.readFileSync(path.join(g.root, 'CONFIG', 'advanced-settings.json'), 'utf8')).chat_claude_model, 'claude-default');
  // ... and a new DEFAULT retunes only the chats that follow it.
  await g.mainChats.setDefaultClaudeModel('haiku');
  assert.deepEqual(bx.calls.models, ['opus']);
  assert.deepEqual(by.calls.models, ['haiku']);
  // Clearing X's own model hands it back to the default.
  await g.kind.setModel(g.ref(x), null);
  assert.deepEqual(bx.calls.models, ['opus', 'haiku']);
  // A Pi chat has no Claude model of its own to set.
  await assert.rejects(() => g.mainChats.setClaudeModel(g.chat('pi'), 'opus'), /is a pi chat; it has no Claude model/);
});

test('the header picker (reload_model) on a Claude chat sets the VIEWED chat only and tells only its tabs', async () => {
  const g = general();
  const x = g.chat('claude-code');
  const y = g.chat('claude-code');
  const { wss } = setupChatWebSocket(g.root, g.mainChats, {});
  const tab = (id) => {
    const handlers = {};
    const ws = { readyState: 1, sent: [], on(e, h) { handlers[e] = h; }, emit(e, ...a) { return handlers[e]?.(...a); }, send(d) { this.sent.push(JSON.parse(d)); } };
    wss.emit('connection', ws, { url: `/ws/chat?chat=${id}` });
    return ws;
  };
  const tx = tab(x);
  const ty = tab(y);
  tx.emit('message', Buffer.from(JSON.stringify({ type: 'reload_model', modelSpec: 'opus' })), false);
  await until(() => tx.sent.some((m) => m.type === 'model_changed'), 'model_changed on X');
  assert.equal(chatStore.loadChat(g.root, x).model, 'opus');
  assert.equal(chatStore.loadChat(g.root, y).model, null);
  assert.equal(ty.sent.some((m) => m.type === 'model_changed'), false, 'a tab on Y is not told');
});

for (const harness of HARNESSES) {
  test(`general deliver (${harness}): waits out the running turn, then persists the TAGGED user message and runs it on the chat's own lane`, async () => {
    const g = general();
    const id = g.chat(harness, { messages: exchanges(1) });
    const mgr = g.mainChats.runtime(id).manager;
    // A turn is running: Pi's prompt call is in flight (every pi turn of a main chat is
    // dispatched through MainChatPool#track or #submit, which is what the chat's
    // prompt queue waits on); Claude's lane reports a run.
    let release;
    if (harness === 'pi') {
      await mgr.getOrCreateSession();
      g.sessions[0].isStreaming = true;
      g.mainChats.track(id, () => new Promise((resolve) => {
        release = () => { g.sessions[0].isStreaming = false; resolve(); };
      }));
    } else {
      mgr.reportLaneEvent('claude-code', { type: 'text_delta', delta: 'working' });
      release = () => mgr.reportLaneEvent('claude-code', { type: 'agent_end' });
    }
    assert.equal(mgr.isRunning(), true);
    const delivering = g.kind.deliver(g.ref(id), { text: 'please summarise', tag: '[From Chief]' });
    await sleep(300);
    assert.equal(chatStore.loadChat(g.root, id).messages.length, 2, 'nothing lands mid-turn');
    release();
    const tagged = '[From Chief]\nplease summarise';
    if (harness === 'pi') {
      await until(() => g.sessions[0].prompts.length === 1, 'the pi prompt');
      assert.match(g.sessions[0].prompts[0], /\[From Chief\]\nplease summarise$/);
      g.sessions[0].finish('Summary.');
    } else {
      await until(() => g.claudes.length === 1 && g.claudes[0].calls.prompts.length === 1, 'the claude prompt');
      assert.equal(g.claudes[0].calls.prompts[0].text, tagged);
    }
    const { messageId } = await delivering;
    const persisted = chatStore.loadChat(g.root, id).messages.find((m) => m.id === messageId);
    assert.deepEqual([persisted.role, persisted.content], ['user', tagged]);
    assert.equal(g.claudes.length, harness === 'pi' ? 0 : 1, 'only the chat\'s own lane ran');
  });
}

test('general deliver refuses an empty text or a missing tag', async () => {
  const g = general();
  const id = g.chat('pi');
  await assert.rejects(() => g.kind.deliver(g.ref(id), { text: '  ', tag: '[x]' }), /non-empty text/);
  await assert.rejects(() => g.kind.deliver(g.ref(id), { text: 'hi' }), /needs a tag/);
});

// --- Workspace -------------------------------------------------------------------------

test('workspace list: one project per workspace, each chat row with its backend and model', async () => {
  const w = workspace();
  const pi = createAgentChat(w.dir, { backend: 'pi' });
  const claude = createAgentChat(w.dir, { backend: 'claude-code', model: 'opus' });
  const [project] = await w.kind.list({ costTotals: new Map() });
  assert.deepEqual([project.id, project.kind, project.directory], ['ws1', 'workspace', w.dir]);
  const rows = Object.fromEntries(project.chats.map((c) => [c.id, c]));
  assert.deepEqual([rows[pi.id].backend, rows[pi.id].model, rows[pi.id].title], ['pi', null, null]);
  assert.deepEqual([rows[claude.id].backend, rows[claude.id].model], ['claude-code', 'opus']);
});

test('workspace tail: buildAgentTranscript gives a Claude Code chat EXACTLY the shape a Pi chat has (open question 1)', async () => {
  const w = workspace();
  const tails = {};
  for (const harness of HARNESSES) {
    const chat = createAgentChat(w.dir, { backend: harness });
    await w.mgr.prompt('ws1', chat.id, { text: 'hello' });
    await until(() => !w.mgr.isTurnActive('ws1', chat.id) && buildAgentTranscript(w.dir, chat.id).length === 2, `${harness} reply persisted`);
    tails[harness] = w.kind.tail(w.ref(chat.id));
  }
  const shape = (t) => t.messages.map((m) => [Object.keys(m).sort().join(','), m.role, m.content, typeof m.id]);
  assert.deepEqual(shape(tails['claude-code']), shape(tails.pi));
  assert.deepEqual(shape(tails.pi), [['content,id,role', 'user', 'hello', 'string'], ['content,id,role', 'assistant', 'reply to hello', 'string']]);
  assert.deepEqual([tails.pi.harness, tails['claude-code'].harness], HARNESSES);
});

for (const harness of HARNESSES) {
  test(`workspace tail (${harness}): bounded the same way`, () => {
    const w = workspace();
    const chat = createAgentChat(w.dir, { backend: harness });
    for (let i = 1; i <= 10; i++) {
      appendAgentEvent(w.dir, chat.id, { type: 'user_message', text: `question ${i}` });
      appendAgentEvent(w.dir, chat.id, { type: 'assistant_message', text: `answer ${i} `.repeat(60) });
    }
    const t = w.kind.tail(w.ref(chat.id));
    assert.equal(t.messages.length, 6);
    assert.equal(t.omitted, 14);
    assert.ok(t.messages.at(-1).truncated && t.messages.at(-1).content.length === 400);
    assert.throws(() => w.kind.tail(w.ref(chat.id), { last: TAIL_MAX_LAST + 1 }), RangeError);
  });
}

test('workspace newChat: default = source harness and model; a named harness drops the source model; summary carried', async () => {
  const w = workspace();
  const claude = createAgentChat(w.dir, { backend: 'claude-code', model: 'opus' });
  const same = await w.kind.newChat(w.ref(claude.id));
  assert.deepEqual([readAgentChat(w.dir, same.chatId).backend, readAgentChat(w.dir, same.chatId).model], ['claude-code', 'opus']);
  const onPi = await w.kind.newChat(w.ref(claude.id), { harness: 'pi', carrySummary: 'the gist' });
  assert.deepEqual([readAgentChat(w.dir, onPi.chatId).backend, readAgentChat(w.dir, onPi.chatId).model], ['pi', null]);
  assert.deepEqual(buildAgentTranscript(w.dir, onPi.chatId).map((m) => [m.role, m.content]),
    [['assistant', 'Carried over from "New chat":\n\nthe gist']]);
  const pi = createAgentChat(w.dir, { backend: 'pi' });
  const named = await w.kind.newChat(w.ref(pi.id), { harness: 'claude-code', model: 'sonnet' });
  assert.deepEqual([readAgentChat(w.dir, named.chatId).backend, readAgentChat(w.dir, named.chatId).model], ['claude-code', 'sonnet']);
  await assert.rejects(() => w.kind.newChat(w.ref(pi.id), { harness: 'claude' }), /Invalid backend: claude/);
});

test('workspace setModel is per chat on both harnesses, and retunes a live entry', async () => {
  const w = workspace();
  const a = createAgentChat(w.dir, { backend: 'pi' });
  const b = createAgentChat(w.dir, { backend: 'claude-code' });
  const c = createAgentChat(w.dir, { backend: 'claude-code' });
  await w.mgr.getOrCreateAgent('ws1', b.id);
  await w.kind.setModel(w.ref(a.id), 'zen/big-pickle');
  await w.kind.setModel(w.ref(b.id), 'opus');
  assert.deepEqual([a, b, c].map((x) => readAgentChat(w.dir, x.id).model), ['zen/big-pickle', 'opus', null]);
  assert.equal(w.backends.find((x) => x.chatId === b.id).backend.model, 'opus', 'the live Claude entry got it');
});

for (const harness of HARNESSES) {
  test(`workspace deliver (${harness}): the tagged message is persisted and answered`, async () => {
    const w = workspace();
    const chat = createAgentChat(w.dir, { backend: harness });
    const { messageId } = await w.kind.deliver(w.ref(chat.id), { text: 'status?', tag: '[From Chief]' });
    await until(() => buildAgentTranscript(w.dir, chat.id).length === 2, 'the reply');
    const [user, reply] = buildAgentTranscript(w.dir, chat.id);
    assert.deepEqual([user.id, user.role, user.content], [messageId, 'user', '[From Chief]\nstatus?']);
    assert.equal(reply.content, 'reply to status?');
  });
}

// --- info, keepEnd, a new chat with no source, not-found (General Manager, A2-A3) ---------

test('info names a chat in either kind; archived is reported', async () => {
  const g = general();
  const gid = g.chat('claude-code', { model: 'opus', title: 'Trip' });
  chatStore.setArchived(g.root, gid, true);
  assert.deepEqual(g.kind.info(g.ref(gid)), { chatId: gid, title: 'Trip', harness: 'claude-code', model: 'opus', archived: true, projectName: 'General', agent: null });
  const w = workspace();
  const chat = createAgentChat(w.dir, { backend: 'pi' });
  assert.deepEqual(w.kind.info(w.ref(chat.id)), { chatId: chat.id, title: null, harness: 'pi', model: null, archived: false, projectName: 'One' });
});

test('tail keepEnd keeps the END of a long message (where the question is)', () => {
  const g = general();
  const id = g.chat('pi', { messages: [{ id: 'a', role: 'assistant', content: `${'x'.repeat(500)} Shall I deploy?` }] });
  const [m] = g.kind.tail(g.ref(id), { last: 1, maxChars: 20, keepEnd: true }).messages;
  assert.deepEqual([m.content, m.truncated], ['xxxx Shall I deploy?', true]);
});

test('a ref naming no chat, a wrong project or no workspace is ChatNotFoundError (404) in both kinds', () => {
  const g = general();
  const id = g.chat('pi');
  for (const bad of [{ projectId: GENERAL_PROJECT_ID, chatId: 'chat-1-nosuch' }, { projectId: 'ws1', chatId: id }, { projectId: GENERAL_PROJECT_ID, chatId: '../x' }]) {
    assert.throws(() => g.kind.info(bad), (e) => e instanceof ChatNotFoundError && e.status === 404, JSON.stringify(bad));
  }
  const w = workspace();
  for (const bad of [{ projectId: 'ws1', chatId: 'ac-nosuch-0000' }, { projectId: 'nows', chatId: 'ac-x-0000' }, { projectId: 'ws1', chatId: '..' }]) {
    assert.throws(() => w.kind.info(bad), (e) => e instanceof ChatNotFoundError && e.status === 404, JSON.stringify(bad));
  }
});

for (const harness of HARNESSES) {
  test(`newChat with NO source chat (${harness}): needs a harness, takes a model, refuses a summary`, async () => {
    const g = general();
    const made = await g.kind.newChat({ projectId: GENERAL_PROJECT_ID }, { harness, model: harness === 'pi' ? undefined : 'opus' });
    const rec = chatStore.loadChat(g.root, made.chatId);
    assert.deepEqual([rec.backend, rec.model ?? null], [harness, harness === 'pi' ? null : 'opus']);
    await assert.rejects(() => g.kind.newChat({ projectId: GENERAL_PROJECT_ID }, {}), /needs a harness/);
    await assert.rejects(() => g.kind.newChat({ projectId: GENERAL_PROJECT_ID }, { harness, carrySummary: 's' }), /needs a source chat/);
    await assert.rejects(() => g.kind.newChat({ projectId: 'ws1' }, { harness }), ChatNotFoundError);
    const w = workspace();
    const wmade = await w.kind.newChat({ projectId: 'ws1' }, { harness, model: 'm1' });
    assert.deepEqual([readAgentChat(w.dir, wmade.chatId).backend, readAgentChat(w.dir, wmade.chatId).model], [harness, 'm1']);
    await assert.rejects(() => w.kind.newChat({ projectId: 'nows' }, { harness }), ChatNotFoundError);
  });
}

// --- per-chat PI model in General chats (owner, 2026-10-21) ---------------------------
// The Pi lane follows the Claude lane's rule: `model` on the chat record, the global
// `chat_model_override` only the default for a chat with none. The pi registry is faked
// at the resolve seam (ChatSessionManager `resolveModel`), the catalog at initModelCatalog.

const PI_MODELS = ['zen/big-pickle', 'zen/glm-flash', 'fake/fake'].map((s) => ({ provider: s.split('/')[0], id: s.split('/')[1] }));
const PI_REGISTRY = { getAll: () => PI_MODELS, find: (p, id) => PI_MODELS.find((m) => m.provider === p && m.id === id) };
await initModelCatalog('unused', { buildInfra: async () => ({ modelRegistry: PI_REGISTRY }) });

const settingsFile = (root) => path.join(root, 'CONFIG', 'advanced-settings.json');
const readSettings = (root) => JSON.parse(fs.readFileSync(settingsFile(root), 'utf8'));
const writeSetting = (root, key, value) => fs.writeFileSync(settingsFile(root), JSON.stringify({ ...readSettings(root), [key]: value }));

/** resolveDefaultModel's contract over PI_REGISTRY: the spec, else default_model, else fake/fake. */
async function fakeResolve(_root, _prefix, spec, _opts, dataRoot) {
  const s = spec || readSettings(dataRoot).default_model || 'fake/fake';
  const model = PI_REGISTRY.find(s.split('/')[0], s.split('/')[1]);
  if (!model) throw new ModelNotFoundError(s, "this chat's model override", PI_REGISTRY);
  return { model, provider: model.provider, modelId: model.id, modelRegistry: PI_REGISTRY };
}

/**
 * general() with the fake pi registry, and Pi sessions that record their model: built on
 * the spec the bootstrap is handed, retuned by setModel. Patched before any runtime exists
 * (the pool hands `_managerOptions` to each manager it builds).
 */
function piGeneral() {
  const g = general();
  const bootOpts = [];
  const boot = g.mainChats._managerOptions.bootstrap;
  g.mainChats._managerOptions.resolveModel = fakeResolve;
  g.mainChats._managerOptions.bootstrap = async (root, opts) => {
    bootOpts.push(opts);
    const spec = opts.modelSpec || 'fake/fake';
    if (!PI_REGISTRY.find(spec.split('/')[0], spec.split('/')[1])) throw new ModelNotFoundError(spec, "this chat's model override", PI_REGISTRY);
    const out = await boot(root, opts);
    const [provider, id] = spec.split('/');
    out.session.model = { provider, id };
    out.session.retuned = [];
    out.session.setModel = async (m) => { out.session.model = m; out.session.retuned.push(`${m.provider}/${m.id}`); };
    return out;
  };
  const live = async (chatId) => { await g.mainChats.runtime(chatId).manager.getOrCreateSession(); return g.mainChats.runtime(chatId).manager.getSession(); };
  const own = (chatId) => g.mainChats.runtime(chatId).manager.getActiveModelOverride();
  return { ...g, bootOpts, live, own };
}

test('general setModel on a Pi chat is PER CHAT: X changes, Y does not, and only X\'s live session is retuned', async () => {
  const g = piGeneral();
  writeSetting(g.root, 'chat_model_override', 'zen/glm-flash');
  const x = g.chat('pi');
  const y = g.chat('pi');
  const sx = await g.live(x);
  const sy = await g.live(y);
  await g.kind.setModel(g.ref(x), 'zen/big-pickle');
  assert.equal(chatStore.loadChat(g.root, x).model, 'zen/big-pickle');
  assert.equal(chatStore.loadChat(g.root, y).model, null);
  assert.deepEqual(sx.retuned, ['zen/big-pickle']);
  assert.deepEqual(sy.retuned, [], 'Y\'s live session is not retuned');
  assert.equal(g.own(x), 'zen/big-pickle');
  assert.equal(g.own(y), 'zen/glm-flash', 'Y still follows the global default');
  assert.equal(readSettings(g.root).chat_model_override, 'zen/glm-flash', 'a per-chat pick never writes the global setting');
  // A new DEFAULT retunes only the chats that follow it.
  await g.mainChats.setDefaultPiModel('fake/fake');
  assert.equal(readSettings(g.root).chat_model_override, 'fake/fake');
  assert.deepEqual(sx.retuned, ['zen/big-pickle']);
  assert.deepEqual(sy.retuned, ['fake/fake']);
  // Clearing X's own model hands it back to the default.
  await g.kind.setModel(g.ref(x), null);
  assert.equal(chatStore.loadChat(g.root, x).model, null);
  assert.deepEqual(sx.retuned, ['zen/big-pickle', 'fake/fake']);
  // An unknown model is refused on both doors, and nothing is written.
  await assert.rejects(() => g.kind.setModel(g.ref(x), 'zen/big-pickel'), /"zen\/big-pickel".*not in the model registry.*Closest available: zen\/big-pickle/);
  await assert.rejects(() => g.mainChats.setDefaultPiModel('zen/big-pickel'), /not in the pi model catalog; closest: zen\/big-pickle/);
  assert.equal(chatStore.loadChat(g.root, x).model, null);
  assert.equal(readSettings(g.root).chat_model_override, 'fake/fake');
});

test('a General Pi chat with NO model of its own (every chat from before) follows chat_model_override, and is built on it', async () => {
  const g = piGeneral();
  writeSetting(g.root, 'chat_model_override', 'zen/glm-flash');
  const old = chatStore.createChat(g.root, { backend: 'pi' }).id; // as on disk before 2026-10-21
  assert.equal(chatStore.loadChat(g.root, old).model, null);
  const s = await g.live(old);
  assert.equal(g.bootOpts.at(-1).modelSpec, 'zen/glm-flash', 'the session is built on the global default');
  // Moving the default moves it; nothing is written to its record.
  await g.mainChats.setDefaultPiModel('zen/big-pickle');
  assert.deepEqual(s.retuned, ['zen/big-pickle']);
  assert.equal(chatStore.loadChat(g.root, old).model, null);
  // A chat with a model of its own is built on THAT.
  const mine = g.chat('pi', { model: 'fake/fake' });
  await g.live(mine);
  assert.equal(g.bootOpts.at(-1).modelSpec, 'fake/fake');
});

test('a new DEFAULT model writes no chat record that follows it (no sidebar jump, no false "active"), on either lane', async () => {
  const g = piGeneral();
  writeSetting(g.root, 'chat_model_override', 'zen/glm-flash');
  const pi = g.chat('pi', { messages: exchanges(1) });
  const claude = g.chat('claude-code', { messages: exchanges(1) });
  await g.live(pi);
  await g.mainChats.runtime(claude).manager.promptClaude('warm'); // a live Claude child
  const before = { pi: chatStore.loadChat(g.root, pi), claude: chatStore.loadChat(g.root, claude) };
  await sleep(5); // a write would carry a later updatedAt
  await g.mainChats.setDefaultPiModel('zen/big-pickle');
  await g.mainChats.setDefaultClaudeModel('claude-other');
  assert.equal(g.own(pi), 'zen/big-pickle', 'the Pi chat is retuned');
  assert.deepEqual(g.claudes.at(-1).calls.models.at(-1), 'claude-other', 'the Claude chat is retuned');
  assert.deepEqual(chatStore.loadChat(g.root, pi), before.pi, 'the Pi chat record is untouched (updatedAt too)');
  assert.deepEqual(chatStore.loadChat(g.root, claude), before.claude, 'the Claude chat record is untouched (updatedAt too)');
});

test('general newChat on the Pi lane: a named model lands on the fresh chat only; with nothing named the source\'s own model travels', async () => {
  const g = piGeneral();
  writeSetting(g.root, 'chat_model_override', 'zen/glm-flash');
  const src = g.chat('pi', { messages: exchanges(1) });
  const named = await g.kind.newChat(g.ref(src), { model: 'zen/big-pickle' });
  assert.deepEqual([named.harness, named.model], ['pi', 'zen/big-pickle']);
  assert.equal(chatStore.loadChat(g.root, named.chatId).model, 'zen/big-pickle');
  assert.equal(chatStore.loadChat(g.root, src).model, null, 'the source chat keeps following the default');
  assert.equal(readSettings(g.root).chat_model_override, 'zen/glm-flash', 'the global default is untouched');
  // The fresh chat now has a model of its own; a new chat from IT keeps it.
  chatStore.saveChat(g.root, { ...chatStore.loadChat(g.root, named.chatId), messages: exchanges(1) });
  const kept = await g.kind.newChat(g.ref(named.chatId));
  assert.equal(chatStore.loadChat(g.root, kept.chatId).model, 'zen/big-pickle');
  await assert.rejects(() => g.kind.newChat(g.ref(src), { model: 'zen/nope' }), /not in the model registry/);
});

test('a Pi chat whose own model left the registry is repaired from the picker without building a session', async () => {
  const g = piGeneral();
  const x = g.chat('pi', { model: 'gone/model' });
  await assert.rejects(() => g.live(x), /"gone\/model"/, 'precondition: it cannot build on its stored model');
  const builds = g.bootOpts.length;
  await g.kind.setModel(g.ref(x), 'zen/big-pickle');
  assert.equal(chatStore.loadChat(g.root, x).model, 'zen/big-pickle');
  assert.equal(g.bootOpts.length, builds, 'the pick builds no session');
  await g.live(x);
  assert.equal(g.bootOpts.at(-1).modelSpec, 'zen/big-pickle');
});

test('the header picker (reload_model) on a Pi chat sets the VIEWED chat only, tells only its tabs, and each tab is shown its own chat\'s model', async () => {
  const g = piGeneral();
  writeSetting(g.root, 'chat_model_override', 'zen/glm-flash');
  const x = g.chat('pi');
  const y = g.chat('pi');
  const { wss } = setupChatWebSocket(g.root, g.mainChats, {});
  const tab = (id) => {
    const handlers = {};
    const ws = { readyState: 1, sent: [], on(e, h) { handlers[e] = h; }, emit(e, ...a) { return handlers[e]?.(...a); }, send(d) { this.sent.push(JSON.parse(d)); } };
    wss.emit('connection', ws, { url: `/ws/chat?chat=${id}` });
    return ws;
  };
  const tx = tab(x);
  const ty = tab(y);
  tx.emit('message', Buffer.from(JSON.stringify({ type: 'reload_model', modelSpec: 'zen/big-pickle' })), false);
  await until(() => tx.sent.some((m) => m.type === 'model_changed'), 'model_changed on X');
  assert.equal(chatStore.loadChat(g.root, x).model, 'zen/big-pickle');
  assert.equal(chatStore.loadChat(g.root, y).model, null);
  assert.equal(ty.sent.some((m) => m.type === 'model_changed'), false, 'a tab on Y is not told');
  assert.equal(readSettings(g.root).chat_model_override, 'zen/glm-flash');
  // A fresh tab on each chat is handed that chat's model.
  assert.equal(tab(x).sent.find((m) => m.type === 'chat_history').chatModel, 'zen/big-pickle');
  assert.equal(tab(y).sent.find((m) => m.type === 'chat_history').chatModel, 'zen/glm-flash');
  // An unknown model is refused to the asking tab, and nothing is written.
  tx.emit('message', Buffer.from(JSON.stringify({ type: 'reload_model', modelSpec: 'zen/nope' })), false);
  await until(() => tx.sent.some((m) => m.type === 'error'), 'the refusal');
  assert.match(tx.sent.find((m) => m.type === 'error').error, /"zen\/nope".*not in the model registry/);
  assert.equal(chatStore.loadChat(g.root, x).model, 'zen/big-pickle');
});

// --- The harness-switch carry (chat UX plan E, 2026-10-29): ONE excerpt for both kinds ---

test('carryExcerpt: the last 6 things said, each cut to 400 characters, as User/Assistant lines; no system lines; bounded', () => {
  const long = 'x'.repeat(1000);
  const msgs = [];
  for (let i = 1; i <= 5; i++) {
    msgs.push({ role: 'user', content: `q${i} ${long}` });
    msgs.push({ role: 'system', content: 'never carried' });
    msgs.push({ role: 'assistant', content: `a${i} ${long}` });
  }
  const text = carryExcerpt(msgs);
  const lines = text.split('\n\n');
  assert.equal(lines.length, 6, 'six messages');
  assert.ok(lines[0].startsWith('User: q3 '), 'starting at the sixth from the end');
  assert.ok(lines[5].startsWith('Assistant: a5 '));
  assert.ok(lines.every((l) => /^(User|Assistant): /.test(l)));
  assert.ok(!text.includes('never carried'));
  assert.ok(lines.every((l) => l.length <= 'Assistant: '.length + 400 + ' ...'.length), 'each cut to 400');
  assert.ok(lines[0].endsWith(' ...'), 'a cut message says so');
  assert.ok(text.length <= 3000, `total ${text.length} <= 3000`);
  assert.equal(carryExcerpt([{ role: 'user', content: 'hi' }]), 'User: hi');
  assert.equal(carryExcerpt([]), '', 'nothing said, nothing carried');
});

test('workspace switchBackend on a USED chat: a new chat on that harness carrying the excerpt, and it names the chat it continues', async () => {
  const w = workspace();
  const pi = createAgentChat(w.dir, { backend: 'pi' });
  appendAgentEvent(w.dir, pi.id, { type: 'user_message', text: 'plan a trip' });
  appendAgentEvent(w.dir, pi.id, { type: 'assistant_message', text: 'Lisbon it is.' });
  const { chat, created, continuedFrom } = await w.mgr.switchBackend('ws1', pi.id, 'claude-code');
  assert.equal(created, true);
  assert.notEqual(chat.id, pi.id);
  assert.equal(chat.backend, 'claude-code');
  assert.deepEqual(continuedFrom, { chatId: pi.id, title: null }, 'an untitled chat is named by no title (agentChatTitle)');
  assert.deepEqual(buildAgentTranscript(w.dir, chat.id).map((m) => [m.role, m.content]),
    [['assistant', 'Carried over from "New chat":\n\nUser: plan a trip\n\nAssistant: Lisbon it is.']]);
  assert.equal(readAgentChat(w.dir, pi.id).backend, 'pi', 'the old chat keeps its harness');
});

test('workspace switchBackend on an EMPTY chat converts it in place and continues nothing', async () => {
  const w = workspace();
  const pi = createAgentChat(w.dir, { backend: 'pi' });
  const result = await w.mgr.switchBackend('ws1', pi.id, 'claude-code');
  assert.equal(result.created, false);
  assert.equal(result.chat.id, pi.id);
  assert.equal(result.chat.backend, 'claude-code');
  assert.equal(result.continuedFrom, undefined);
});

// Chat navigator findability (docs/plans/2026-11-06-chat-nav-findability.md AC1): the
// project header is tinted with the workspace's own saved colour, so the list carries it.
test('list carries each project colour: a workspace its saved #rrggbb, one without a colour null, General null', async () => {
  const { createWorkspaceChatKind } = await import('../scripts/dashboard/server/lib/chat-kinds.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-kinds-color-'));
  const wsManager = {
    get: () => null,
    list: () => [
      { id: 'wa', name: 'A', directory: dir, color: '#06b6d4' },
      { id: 'wb', name: 'B', directory: dir },
      { id: 'wc', name: 'C', directory: dir, color: 'red; background:url(x)' },
    ],
  };
  const kind = createWorkspaceChatKind({ wsManager, agents: {} });
  const projects = await kind.list({ costTotals: new Map() });
  assert.deepEqual(projects.map((p) => p.color), ['#06b6d4', null, null]);
  const [gp] = await general().kind.list({ costTotals: new Map() });
  assert.equal(gp.color, null);
});
