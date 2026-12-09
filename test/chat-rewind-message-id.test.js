/**
 * A JUST-SENT MESSAGE IS REWINDABLE WITHOUT A RELOAD -- the server half.
 *
 * The client sends its on-screen user message id as `messageId` on the prompt
 * (client half pinned in client/src/hooks/useChatSocket.test.ts). The server must
 * persist the user message under THAT id, or `rewind_to_message` with it fails
 * with "Message not found in chat" until a reload swaps in the server's ids
 * (owner report, 2026-09-28). The id is client input, so a malformed one is
 * refused and the server mints its own, as it always did.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { setupChatWebSocket } from '../scripts/dashboard/server/routes/realtime/chat.js';
import { MainChatPool } from '../scripts/dashboard/server/lib/main-chat-pool.js';
import * as chatStore from '../scripts/dashboard/server/lib/chat-store.js';

const OPEN = 1;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createFakeWs() {
  const handlers = {};
  return {
    readyState: OPEN,
    sent: [],
    on(event, handler) { handlers[event] = handler; },
    emit(event, ...args) { return handlers[event]?.(...args); },
    send(data) { this.sent.push(data); },
    frames() { return this.sent.filter((f) => typeof f === 'string').map((f) => JSON.parse(f)); },
  };
}

function fakeChannelRouter() {
  const prompts = [];
  return {
    prompts,
    registerChannel() {},
    getActivitySnapshot() { return null; },
    onResponseComplete() {},
    async prompt(channel, text) { prompts.push({ channel, text }); },
  };
}

/** Factory stages OFF: on this path they call real models (see chat-phoenix-flag.test.js). */
function tempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-rewind-id-'));
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify({
    factory_enable_multiagent_injection: false,
    factory_enable_pre_execution_planning: false,
    factory_enable_evaluation: false,
    factory_enable_checkpoints: false,
    factory_enable_skill_extraction: false,
    factory_enable_model_per_role: false,
  }, null, 2));
  return root;
}

async function connect(root) {
  const channelRouter = fakeChannelRouter();
  const { wss } = setupChatWebSocket(root, new MainChatPool(root, { createRouter: () => channelRouter, reflect: null }), {});
  const ws = createFakeWs();
  wss.emit('connection', ws);
  return { ws, channelRouter };
}

/** The chat the server says this socket shows; every prompt names it (2026-10-15). */
const shownChatOf = (ws) => [...ws.sent].map((s) => (typeof s === 'string' ? JSON.parse(s) : s))
  .reverse().find((m) => m.type === 'chat_history')?.chatId;

async function send(ws, message) {
  const named = message.type === 'prompt' ? { chatId: shownChatOf(ws), ...message } : message;
  ws.emit('message', Buffer.from(JSON.stringify(named)), false);
}

async function waitFor(pred) {
  for (let i = 0; i < 50 && !pred(); i++) await sleep(20);
  return pred();
}

/**
 * Every test here shares ONE root and finds its own message by a unique text
 * rather than by position.
 */
const ROOT = tempRoot();
function storedUser(text) {
  return chatStore.listChats(ROOT)
    .flatMap((c) => chatStore.loadChat(ROOT, c.id)?.messages ?? [])
    .filter((m) => m.role === 'user' && m.content === text);
}

test('the user message is persisted under the client messageId, and rewinding it works at once', async () => {
  const { ws, channelRouter } = await connect(ROOT);
  await send(ws, { type: 'prompt', text: 'rewind me later', messageId: 'msg-1790584428448-blhhw1' });
  assert.ok(await waitFor(() => channelRouter.prompts.length === 1), 'the prompt must reach the lane');

  assert.deepEqual(storedUser('rewind me later').map((m) => m.id), ['msg-1790584428448-blhhw1']);

  await send(ws, { type: 'rewind_to_message', messageId: 'msg-1790584428448-blhhw1' });
  // The socket also sends a chat_history on connect; wait for the REWIND's reply
  // (it carries `rewoundPrompt`) or an error.
  assert.ok(await waitFor(() => ws.frames().some((f) => (f.type === 'chat_history' && 'rewoundPrompt' in f) || f.type === 'error')));
  const errors = ws.frames().filter((f) => f.type === 'error');
  assert.deepEqual(errors, [], 'rewinding a just-sent message must not fail');
  const history = ws.frames().find((f) => f.type === 'chat_history' && 'rewoundPrompt' in f);
  assert.equal(history.rewoundPrompt, 'rewind me later');
  assert.equal('snapshotChatId' in history, false, 'a rewind makes no copy to point at');

  // Undo puts the message back in the SAME chat, and the tab is sent it.
  await send(ws, { type: 'undo_rewind' });
  const restored = (f) => f.type === 'chat_history' && f.chatId === history.chatId
    && f.messages.some((m) => m.content === 'rewind me later');
  assert.ok(await waitFor(() => ws.frames().some((f) => restored(f) || f.type === 'error')));
  assert.deepEqual(ws.frames().filter((f) => f.type === 'error'), [], 'the undo must not fail');
  assert.deepEqual(storedUser('rewind me later').map((m) => m.id), ['msg-1790584428448-blhhw1'], 'restored once, in place');
});

test('a malformed messageId is refused and the server mints its own id', async () => {
  for (const [i, bad] of ['../../etc', 'not-a-msg-id', 'msg-' + 'x'.repeat(200), 42, '', ['msg-abc']].entries()) {
    const text = `malformed id case ${i}`;
    const { ws, channelRouter } = await connect(ROOT);
    await send(ws, { type: 'prompt', text, messageId: bad });
    assert.ok(await waitFor(() => channelRouter.prompts.length === 1));
    const [stored] = storedUser(text);
    assert.notEqual(stored.id, bad, `messageId ${JSON.stringify(bad).slice(0, 30)} must not be trusted`);
    assert.match(stored.id, /^msg-\d+-[a-z0-9]+$/, 'the server must mint its own id');
  }
});

test('a prompt with no messageId still gets a server id (older clients, other callers)', async () => {
  const { ws, channelRouter } = await connect(ROOT);
  await send(ws, { type: 'prompt', text: 'no id sent' });
  assert.ok(await waitFor(() => channelRouter.prompts.length === 1));
  assert.match(storedUser('no id sent')[0].id, /^msg-\d+-[a-z0-9]+$/);
});
