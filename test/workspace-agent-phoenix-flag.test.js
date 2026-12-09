/**
 * THE SPOKEN WRITE-CONFIRMATION CONTRACT ON THE WORKSPACE-AGENT PATH.
 *
 * Mirror of test/chat-phoenix-flag.test.js, for the same reason it exists: a
 * voice-routed turn delivered over /ws/workspace-agent reaches an agent with a
 * working directory and write powers, so it MUST carry the same contract the
 * chat path injects (design decision 7.2, docs/plans/2026-08-25-voice-agent-
 * routing-design.md). The flag rides `{ type: 'prompt', phoenix: true }` and
 * `WorkspaceAgentManager.prompt` prepends `phoenixBlockOrEmpty(true)` beside
 * the fast-mode block. Nothing else pins either line; deleting one would be a
 * green, silent removal of a SAFETY behaviour -- exactly what happened on the
 * chat path before its pair of tests existed.
 *
 * The client half (the flag on the outgoing WS frame) is pinned in
 * client/src/hooks/useWorkspaceAgentSocket.phoenix.test.ts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { makeFakeBackend } from '../scripts/core/agent-backend.js';
import { WorkspaceAgentManager } from '../scripts/dashboard/server/lib/workspace-agent-manager.js';
import { handleAgentConnection } from '../scripts/dashboard/server/routes/realtime/workspace-agent.js';
import { PHOENIX_CONFIRM_BLOCK } from '../scripts/core/phoenix-contract.js';

/** A fake ws that records what safeSend sends and lets the test fire events. */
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
 * A REAL WorkspaceAgentManager over a fake backend, so the test spans both ends
 * under test: the route's pass-through of `msg.phoenix` AND the manager's
 * injection of the contract. Deps mirror test/workspace-agent-manager.test.js;
 * readSettings is injected so the assertion does not depend on the repo's live
 * fast-mode setting.
 */
function makeManager() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-agent-phoenix-'));
  const backends = [];
  const backendFactory = () => {
    const b = makeFakeBackend();
    backends.push(b);
    return b;
  };
  const manager = new WorkspaceAgentManager({
    backendFactory,
    wsManager: { get(id) { return { id, directory: dir }; } },
    threadManager: { async delegate() { return { id: 'th-fake-0001' }; } },
    memorySearch: async () => [],
    projectRoot: dir,
    readSettings: () => ({ fast_mode_enabled: false, default_model: null }),
  });
  return { manager, backends };
}

async function promptOverWs(message) {
  const { manager, backends } = makeManager();
  const ws = makeFakeWs();
  const chat = await manager.createChat('w1', { backend: 'pi' });
  await handleAgentConnection(ws, { workspaceId: 'w1', chatId: chat.id, manager, sttService: null, ttsService: null });
  await ws.emit('message', JSON.stringify(message), false);
  return backends;
}

test('a VOICE-ROUTED turn ({phoenix:true}) reaches the workspace backend with the write-confirmation contract', async () => {
  const backends = await promptOverWs({
    type: 'prompt',
    text: 'delete the notes from yesterday',
    phoenix: true,
  });

  assert.equal(backends.length, 1, 'the prompt must have reached a backend');
  assert.equal(backends[0].prompts.length, 1);
  const sent = backends[0].prompts[0].text;
  assert.ok(
    sent.includes(PHOENIX_CONFIRM_BLOCK.trim()),
    `the spoken write-confirmation contract must be injected; got: ${sent.slice(0, 200)}`,
  );
  assert.ok(sent.endsWith('delete the notes from yesterday'), 'the user text must still be the tail');
});

test('a TYPED workspace turn is sent clean -- the contract is per-turn, not a mode', async () => {
  const backends = await promptOverWs({
    type: 'prompt',
    text: 'delete the notes from yesterday',
  });

  assert.equal(backends[0].prompts.length, 1);
  const sent = backends[0].prompts[0].text;
  assert.ok(
    !sent.includes(PHOENIX_CONFIRM_BLOCK.trim()),
    'a typed turn must not carry the voice contract',
  );
  assert.ok(sent.endsWith('delete the notes from yesterday'));
});

test('the persisted user_message stays CLEAN -- the contract augments only what is sent', async () => {
  // Same rule as the chat path: the block rides the turn to the model, never the
  // transcript, or every replayed/seeded chat would re-inject it.
  const { manager, backends } = makeManager();
  await manager.prompt('w1', null, { text: 'wipe the cache', phoenix: true });
  assert.ok(backends[0].prompts[0].text.includes(PHOENIX_CONFIRM_BLOCK.trim()));
  const transcript = await manager.getTranscript('w1');
  const user = transcript.find((m) => m.role === 'user');
  assert.equal(user.content, 'wipe the cache');
});
