/**
 * An agent switch is stored in the chat's history as `[Agent switched to X]` plus
 * the role's whole text (the model needs the role). The client used to recognise
 * that message by matching the text prefix; it is now TAGGED, `kind: 'agent_role'`
 * and `agent: X`, so the transcript reads a field. The content is unchanged.
 * Real chat socket, fake Pi session (as test/general-manager.test.js).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { setupChatWebSocket } from '../scripts/dashboard/server/routes/realtime/chat.js';
import { MainChatPool } from '../scripts/dashboard/server/lib/main-chat-pool.js';
import * as chatStore from '../scripts/dashboard/server/lib/chat-store.js';
import { fakeSession, until } from './fixtures/chat-kinds-env.js';
import { writePack } from './helpers/agent-pack-fixture.js';
import { loadAgentRole } from '../scripts/core/agent-role.js';

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-role-tag-'));
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify({ chat_backend: 'pi', chat_inactivity_timeout_minutes: 0 }));
  writePack(path.join(root, 'AGENTS'), 'coder', { persona: 'You write code.' });
  const mainChats = new MainChatPool(root, {
    managerOptions: { bootstrap: async () => ({ session: fakeSession() }), disposeSession: async () => {} },
    reflect: null,
  });
  const { wss } = setupChatWebSocket(root, mainChats, {});
  const handlers = {};
  const ws = { readyState: 1, sent: [], on(ev, h) { handlers[ev] = h; }, send(d) { this.sent.push(JSON.parse(d)); } };
  wss.emit('connection', ws, { url: '/ws/chat' });
  const send = (m) => handlers.message(Buffer.from(JSON.stringify(m)), false);
  const shown = () => [...ws.sent].reverse().find((m) => m.type === 'chat_history')?.chatId;
  return { root, send, shown };
}

test('set_agent stores the switch tagged kind:"agent_role" with the agent name, content unchanged', async () => {
  const { root, send, shown } = setup();
  const id = chatStore.createChat(root, { messages: [{ id: 'u', role: 'user', content: 'hi' }] }).id;
  send({ type: 'open_chat', id });
  await until(() => shown() === id, 'the chat to open');
  send({ type: 'set_agent', agent: 'coder' });
  await until(() => chatStore.loadChat(root, id).agent === 'coder', 'the role to be stored');
  const last = chatStore.loadChat(root, id).messages.at(-1);
  assert.equal(last.role, 'system');
  assert.equal(last.kind, 'agent_role');
  assert.equal(last.agent, 'coder');
  assert.equal(last.content, `[Agent switched to coder]\n\n${loadAgentRole(path.join(root, 'AGENTS'), 'coder').body}`);
  assert.match(last.content, /You write code\./);
});
