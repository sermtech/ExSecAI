/**
 * How a chat becomes the General Manager (lib/general-manager.js): `set_agent` on the
 * REAL chat socket persists the role on the chat record, and that record is the one
 * place the rule reads. Only the Pi session is fake.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { setupChatWebSocket } from '../scripts/dashboard/server/routes/realtime/chat.js';
import { MainChatPool } from '../scripts/dashboard/server/lib/main-chat-pool.js';
import * as chatStore from '../scripts/dashboard/server/lib/chat-store.js';
import {
  GENERAL_MANAGER_AGENT, isGeneralManagerChat, activeGeneralManagerChatId, spendNeedsConfirmCard,
} from '../scripts/dashboard/server/lib/general-manager.js';
import { fakeSession, until } from './fixtures/chat-kinds-env.js';
import { writePack } from './helpers/agent-pack-fixture.js';

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-gm-'));
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify({ chat_backend: 'pi', chat_inactivity_timeout_minutes: 0 }));
  writePack(path.join(root, 'AGENTS'), GENERAL_MANAGER_AGENT, { kind: 'system', persona: 'You are the General Manager.' });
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
  return { root, ws, send, shown };
}

test('set_agent persists the role on the chat; that record is what makes a chat the General Manager', async () => {
  const { root, ws, send, shown } = setup();
  const before = chatStore.createChat(root, { messages: [{ id: 'u', role: 'user', content: 'earlier work' }] }).id;
  send({ type: 'open_chat', id: before });
  await until(() => shown() === before, 'the earlier chat to open');

  // "Ask manager" with no GM chat: a new chat, then the role and a pin in one step.
  send({ type: 'new_session', requestId: 'r1' });
  send({ type: 'set_agent', agent: GENERAL_MANAGER_AGENT, pin: true });
  await until(() => ws.sent.some((m) => m.type === 'agent_changed'), 'the agent change');
  const gm = shown();
  assert.notEqual(gm, before);
  const rec = chatStore.loadChat(root, gm);
  assert.equal(rec.agent, GENERAL_MANAGER_AGENT);
  assert.equal(rec.pinned, true);
  assert.ok(isGeneralManagerChat(rec));
  assert.match(rec.messages.at(-1).content, /^\[Agent switched to general-manager\]\n\n# Agent: [\s\S]*You are the General Manager\./);
  assert.equal(chatStore.loadChat(root, before).agent, null, 'the chat on screen before is untouched');
  assert.equal(await activeGeneralManagerChatId(root), gm);
  assert.equal((await chatStore.listChatsAsync(root)).find((c) => c.id === gm).agent, GENERAL_MANAGER_AGENT, 'the list carries it');

  // Another role replaces it (and is not pinned without asking); an archived GM gets nothing.
  send({ type: 'set_agent', agent: 'coder' });
  await until(() => chatStore.loadChat(root, gm).agent === 'coder', 'the role to change');
  assert.equal(await activeGeneralManagerChatId(root), null);
  send({ type: 'set_agent', agent: GENERAL_MANAGER_AGENT });
  await until(() => chatStore.loadChat(root, gm).agent === GENERAL_MANAGER_AGENT, 'the role back');
  chatStore.setArchived(root, gm, true);
  assert.equal(await activeGeneralManagerChatId(root), null);
});

test('a new chat started from the GM window with keepRole IS a GM; the navigator "+" (no keepRole) and a plain chat are not', async () => {
  const { root, ws, send, shown } = setup();
  const gm = chatStore.createChat(root, { agent: GENERAL_MANAGER_AGENT, messages: [{ id: 'u', role: 'user', content: 'status?' }] }).id;
  send({ type: 'open_chat', id: gm });
  await until(() => shown() === gm, 'the GM to open');

  // The header's New chat / "Discard and start new" in the GM window.
  send({ type: 'new_session', keepRole: true, requestId: 'k1' });
  await until(() => shown() !== gm && ws.sent.some((m) => m.requestId === 'k1'), 'the new chat');
  const fresh = shown();
  const rec = chatStore.loadChat(root, fresh);
  assert.equal(rec.agent, GENERAL_MANAGER_AGENT, 'the new chat carries the role');
  assert.match(rec.messages.at(-1).content, /^\[Agent switched to general-manager\]\n\n# Agent: [\s\S]*You are the General Manager\./);

  // The navigator "+" while the GM is on screen: a plain chat, never a second GM.
  send({ type: 'open_chat', id: gm });
  await until(() => shown() === gm, 'back to the GM');
  send({ type: 'new_session', requestId: 'p1' });
  await until(() => ws.sent.some((m) => m.requestId === 'p1'), 'the plain chat');
  assert.equal(chatStore.loadChat(root, shown()).agent, null, 'no keepRole, no role');

  // keepRole from an ORDINARY chat changes nothing.
  const plain = chatStore.createChat(root, { messages: [{ id: 'u', role: 'user', content: 'hi' }] }).id;
  send({ type: 'open_chat', id: plain });
  await until(() => shown() === plain, 'the plain chat to open');
  send({ type: 'new_session', keepRole: true, requestId: 'k2' });
  await until(() => ws.sent.some((m) => m.requestId === 'k2'), 'its new chat');
  assert.equal(chatStore.loadChat(root, shown()).agent, null, 'only a GM role is kept');
});

test('the ACTIVE General Manager is ONE chat: the most recently updated non-archived one', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-gm-active-'));
  assert.equal(await activeGeneralManagerChatId(root), null, 'none');
  const older = chatStore.createChat(root, { agent: GENERAL_MANAGER_AGENT }).id;
  await new Promise((r) => setTimeout(r, 5));
  const newer = chatStore.createChat(root, { agent: GENERAL_MANAGER_AGENT }).id;
  await new Promise((r) => setTimeout(r, 5));
  chatStore.createChat(root, { agent: 'coder' }); // newest of all, not a GM
  assert.equal(await activeGeneralManagerChatId(root), newer, 'two GM chats (a double click, a fork): only the newest');
  await new Promise((r) => setTimeout(r, 5));
  chatStore.saveChat(root, { ...chatStore.loadChat(root, older), title: 'touched' });
  assert.equal(await activeGeneralManagerChatId(root), older, 'activity moves it');
  chatStore.setArchived(root, older, true);
  assert.equal(await activeGeneralManagerChatId(root), newer, 'an archived GM is never the active one');
});

test('a fork keeps the role (its history carries the role text)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-gm-fork-'));
  const id = chatStore.createChat(root, { agent: GENERAL_MANAGER_AGENT, messages: [{ id: 'm1', role: 'user', content: 'hi' }] }).id;
  const { fork } = chatStore.forkChat(root, id, 'm1');
  assert.equal(fork.agent, GENERAL_MANAGER_AGENT);
});

test('an unknown role is refused and nothing is saved', async () => {
  const { root, ws, send, shown } = setup();
  const id = chatStore.createChat(root, {}).id;
  send({ type: 'open_chat', id });
  await until(() => shown() === id, 'the chat to open');
  send({ type: 'set_agent', agent: 'no-such-role' });
  await until(() => ws.sent.some((m) => m.type === 'error'), 'the refusal');
  assert.equal(chatStore.loadChat(root, id).agent, null);
});

test('spendNeedsConfirmCard: ONLY a General Manager chat skips the card, and only while gm_confirm_cards is not true', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-gm-card-'));
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  const settings = (v) => fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify(v));
  const gm = chatStore.createChat(root, { backend: 'pi' }).id;
  chatStore.setAgent(root, gm, GENERAL_MANAGER_AGENT);
  const plain = chatStore.createChat(root, { backend: 'pi' }).id;
  const coder = chatStore.createChat(root, { backend: 'pi' }).id;
  chatStore.setAgent(root, coder, 'coder');

  settings({});
  assert.equal(await spendNeedsConfirmCard(root, path.join(root, 'CONFIG'), `general/${gm}`), false, 'the GM, setting absent (default off)');
  assert.equal(await spendNeedsConfirmCard(root, path.join(root, 'CONFIG'), `general/${plain}`), true, 'a plain General chat');
  assert.equal(await spendNeedsConfirmCard(root, path.join(root, 'CONFIG'), `general/${coder}`), true, 'a General chat with another role');
  assert.equal(await spendNeedsConfirmCard(root, path.join(root, 'CONFIG'), `ws1/${gm}`), true, 'a GM chat id under a workspace key is not the GM');
  assert.equal(await spendNeedsConfirmCard(root, path.join(root, 'CONFIG'), 'general/chat-missing'), true, 'an unknown chat');
  assert.equal(await spendNeedsConfirmCard(root, path.join(root, 'CONFIG'), null), true, 'no caller (the CLI, a confirmed card)');
  settings({ gm_confirm_cards: true });
  assert.equal(await spendNeedsConfirmCard(root, path.join(root, 'CONFIG'), `general/${gm}`), true, 'the switch turned on');
});

// The harness belongs to the chat, for EVERY agent (owner 2026-11-17): the harness
// picked at the "+" rides set_agent and is kept, for Chief and any other agent alike.
test('set_agent keeps the picked harness for Chief AND for any other agent', async () => {
  const { root, ws, send, shown } = setup();
  send({ type: 'new_session', requestId: 'n1' });
  send({ type: 'set_agent', agent: GENERAL_MANAGER_AGENT, pin: true, harness: 'claude-code' });
  await until(() => ws.sent.some((m) => m.type === 'agent_changed'), 'the agent change');
  const chief = chatStore.loadChat(root, shown());
  assert.equal(chief.agent, GENERAL_MANAGER_AGENT);
  assert.equal(chief.backend, 'claude-code', 'Chief runs on the harness picked at its +');

  ws.sent.length = 0;
  send({ type: 'new_session', requestId: 'n2' });
  send({ type: 'set_agent', agent: 'coder', harness: 'claude-code' });
  await until(() => ws.sent.some((m) => m.type === 'agent_changed'), 'the second agent change');
  const coder = chatStore.loadChat(root, shown());
  assert.equal(coder.agent, 'coder');
  assert.equal(coder.backend, 'claude-code', 'any agent runs on the harness picked for its chat');
});

test('set_agent with no harness keeps the chat on its own harness', async () => {
  const { root, ws, send, shown } = setup();
  send({ type: 'new_session', requestId: 'n1' });
  send({ type: 'set_agent', agent: 'coder' });
  await until(() => ws.sent.some((m) => m.type === 'agent_changed'), 'the agent change');
  assert.equal(chatStore.loadChat(root, shown()).backend, 'pi');
});
