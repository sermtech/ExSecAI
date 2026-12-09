/**
 * THE SPOKEN WRITE-CONFIRMATION CONTRACT, on the server side of the wire.
 *
 * A voice turn carries `{ phoenix: true }`, and `routes/realtime/chat.js` turns
 * that into `phoenixBlockOrEmpty(!!msg.phoenix)` prepended to the text the model
 * sees, so the agent PROPOSES a state-changing action and waits for a spoken yes
 * instead of just doing it (contract in `core/phoenix-contract.js`, inventory row 1
 * of docs/plans/2026-07-25-voice-phase4-phoenix-as-a-mode.md).
 *
 * Nothing pinned it. The client half was asserted against the wake agent's own
 * mock, and the server half not at all -- so deleting either line was a green,
 * silent removal of a SAFETY behaviour. The client half is pinned in
 * client/src/hooks/useChatSocket.test.ts; this is the other end.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { setupChatWebSocket } from '../scripts/dashboard/server/routes/realtime/chat.js';
import { MainChatPool } from '../scripts/dashboard/server/lib/main-chat-pool.js';
import { PHOENIX_CONFIRM_BLOCK } from '../scripts/core/phoenix-contract.js';

const OPEN = 1;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createFakeWs() {
  const handlers = {};
  return {
    readyState: OPEN,
    sent: [],
    on(event, handler) { handlers[event] = handler; },
    emit(event, ...args) { return handlers[event]?.(...args); },
    send(data) { this.sent.push(data); },
  };
}

/** Captures what the Pi lane was actually asked to say. */
function fakeChannelRouter() {
  const prompts = [];
  return {
    prompts,
    registerChannel() {},
    getActivitySnapshot() { return null; },
    onResponseComplete() {},
    async prompt(channel, text, options, meta) {
      prompts.push({ channel, text, options, meta });
    },
  };
}

/**
 * A throwaway data root: the prompt path appends to the chat store on disk.
 *
 * The factory pipeline stages default to ON, and on this path they call real
 * models -- so they are switched OFF explicitly. Without that, this test spawns
 * planning subagents and takes minutes.
 */
function tempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-phoenix-flag-'));
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'CONFIG', 'advanced-settings.json'),
    JSON.stringify({
      factory_enable_multiagent_injection: false,
      factory_enable_pre_execution_planning: false,
      factory_enable_evaluation: false,
      factory_enable_checkpoints: false,
      factory_enable_skill_extraction: false,
      factory_enable_model_per_role: false,
    }, null, 2),
  );
  return root;
}

/** The chat the server says this socket shows; every prompt names it (2026-10-15). */
const shownChatOf = (ws) => [...ws.sent].map((s) => (typeof s === 'string' ? JSON.parse(s) : s))
  .reverse().find((m) => m.type === 'chat_history')?.chatId;

async function promptOverWs(root, message) {
  const channelRouter = fakeChannelRouter();
  const { wss } = setupChatWebSocket(root, new MainChatPool(root, { createRouter: () => channelRouter, reflect: null }), {});
  const ws = createFakeWs();
  wss.emit('connection', ws);
  ws.emit('message', Buffer.from(JSON.stringify({ chatId: shownChatOf(ws), ...message })), false);
  // The handler awaits the chat store and the router; give it a few ticks.
  for (let i = 0; i < 20 && channelRouter.prompts.length === 0; i++) await sleep(20);
  return channelRouter;
}

test('a VOICE turn ({phoenix:true}) reaches the model with the write-confirmation contract', async () => {
  const root = tempRoot();
  const router = await promptOverWs(root, {
    type: 'prompt',
    text: 'delete the notes from yesterday',
    phoenix: true,
  });

  assert.equal(router.prompts.length, 1, 'the prompt must have reached the Pi lane');
  const sent = router.prompts[0].text;
  assert.ok(
    sent.includes(PHOENIX_CONFIRM_BLOCK.trim()),
    `the spoken write-confirmation contract must be injected; got: ${sent.slice(0, 200)}`,
  );
  assert.ok(sent.endsWith('delete the notes from yesterday'), 'the user text must still be the tail');
});

test('a TYPED turn is sent clean -- the contract is per-turn, not a global mode', async () => {
  const root = tempRoot();
  const router = await promptOverWs(root, {
    type: 'prompt',
    text: 'delete the notes from yesterday',
  });

  assert.equal(router.prompts.length, 1);
  assert.equal(
    router.prompts[0].text,
    'delete the notes from yesterday',
    'a typed turn must not carry the voice contract',
  );
});
