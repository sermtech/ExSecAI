/**
 * A WORKSPACE-AGENT PROMPT IS ECHOED TO EVERY SOCKET ON ITS CHAT.
 *
 * Several sockets can hold one chat: the chat panel's, the voice roster's
 * (spoken turns are sent on it), another tab or device's, and desk chat calls
 * the manager with no socket at all. Before this echo only the SENDING socket
 * showed the user's words, so a spoken or desk turn left the chat on screen
 * with no message and no working indicator while the agent ran. Mirror of the
 * main chat's `user_message_received` (test/chat-socket-parallel.test.js).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { makeFakeBackend } from '../scripts/core/agent-backend.js';
import { WorkspaceAgentManager } from '../scripts/dashboard/server/lib/workspace-agent-manager.js';
import { handleAgentConnection } from '../scripts/dashboard/server/routes/realtime/workspace-agent.js';

function makeFakeWs() {
  return {
    _sent: [],
    _handlers: {},
    readyState: 1,
    on(ev, cb) { this._handlers[ev] = cb; },
    send(s) { this._sent.push(JSON.parse(s)); },
    emit(ev, ...a) { return this._handlers[ev]?.(...a); },
  };
}

function makeManager() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-agent-echo-'));
  const manager = new WorkspaceAgentManager({
    backendFactory: () => makeFakeBackend(),
    wsManager: { get(id) { return { id, directory: dir }; } },
    threadManager: { async delegate() { return { id: 'th-fake-0001' }; } },
    memorySearch: async () => [],
    projectRoot: dir,
    readSettings: () => ({ fast_mode_enabled: false, default_model: null }),
  });
  return manager;
}

const echoes = (ws) => ws._sent.filter((m) => m.type === 'user_message_received');

test('a prompt sent on one socket reaches every socket on the chat, sender included, under the sent id', async () => {
  const manager = makeManager();
  const chat = await manager.createChat('w1', { backend: 'pi' });
  const sender = makeFakeWs();
  const watcher = makeFakeWs();
  await handleAgentConnection(sender, { workspaceId: 'w1', chatId: chat.id, manager, sttService: null, ttsService: null });
  await handleAgentConnection(watcher, { workspaceId: 'w1', chatId: chat.id, manager, sttService: null, ttsService: null });

  await sender.emit('message', JSON.stringify({ type: 'prompt', text: 'hello agent', messageId: 'msg-abc' }), false);

  for (const ws of [sender, watcher]) {
    const got = echoes(ws);
    assert.equal(got.length, 1, 'exactly one echo per socket');
    assert.equal(got[0].chatId, chat.id);
    assert.equal(got[0].message.id, 'msg-abc');
    assert.equal(got[0].message.role, 'user');
    assert.equal(got[0].message.content, 'hello agent');
  }
});

test('a prompt with no socket (desk chat) is echoed under the id it was persisted with', async () => {
  const manager = makeManager();
  const chat = await manager.createChat('w1', { backend: 'pi' });
  const watcher = makeFakeWs();
  await handleAgentConnection(watcher, { workspaceId: 'w1', chatId: chat.id, manager, sttService: null, ttsService: null });

  await manager.prompt('w1', chat.id, { text: '[desk] what is next' });

  const got = echoes(watcher);
  assert.equal(got.length, 1);
  const transcript = await manager.getTranscript('w1', chat.id);
  const persisted = transcript.find((m) => m.role === 'user');
  assert.ok(persisted, 'the user message is persisted');
  assert.equal(got[0].message.id, persisted.id, 'the echo carries the persisted id, so a snapshot dedupes it');
  assert.equal(got[0].message.content, '[desk] what is next');
});

test('a socket on ANOTHER chat of the workspace hears no echo', async () => {
  const manager = makeManager();
  const a = await manager.createChat('w1', { backend: 'pi' });
  const b = await manager.createChat('w1', { backend: 'pi' });
  const other = makeFakeWs();
  await handleAgentConnection(other, { workspaceId: 'w1', chatId: b.id, manager, sttService: null, ttsService: null });

  await manager.prompt('w1', a.id, { text: 'for chat a', messageId: 'msg-a' });

  assert.equal(echoes(other).length, 0);
});
