/**
 * A workspace chat WORKS in the workspace folder but reads the app's settings,
 * memory and channels from the DATA root.
 *
 * Incident 2026-10-01: the pi lane built `new ChatSessionManager(workspace.directory)`,
 * so the shared tools resolved CONFIG/ and MEMORY/ inside the workspace. `notify`
 * read `<workspace>/CONFIG/channels-config.json`, found nothing, and returned
 * `telegram-disabled` -- every Telegram send from a workspace chat failed silently,
 * and the agent went hunting the disk for a bot token for hours.
 *
 * `projectRoot` keeps meaning the chat's own home (its CHAT-SESSIONS store and the
 * agent's working directory); `dataRoot` is the separate, explicit data root.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ChatSessionManager } from '../scripts/dashboard/server/lib/agent-chat.js';
import { defaultBackendFactory } from '../scripts/dashboard/server/lib/workspace-agent-manager.js';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const fakeSession = { model: null, subscribe: () => () => {}, getSessionStats: () => ({ cost: 0 }) };

function recordingBootstrap() {
  const calls = [];
  const bootstrap = async (root, opts) => { calls.push({ root, opts }); return { session: fakeSession }; };
  return { bootstrap, calls };
}

test('ChatSessionManager forwards dataRoot to the bootstrap; the session still works in projectRoot', async () => {
  const wsDir = tmp('ws-chat-');
  const dataRoot = tmp('ws-data-');
  const b = recordingBootstrap();
  const mgr = new ChatSessionManager(wsDir, { dataRoot, bootstrap: b.bootstrap, disposeSession: async () => {} });
  await mgr.getOrCreateSession();
  assert.equal(b.calls.length, 1);
  assert.equal(b.calls[0].root, wsDir, 'the session works in the workspace');
  assert.equal(b.calls[0].opts.dataRoot, dataRoot, 'settings, memory and channels come from the data root');
});

test('ChatSessionManager without dataRoot passes NO dataRoot key (every other caller is unchanged)', async () => {
  const root = tmp('main-chat-');
  const b = recordingBootstrap();
  const mgr = new ChatSessionManager(root, { bootstrap: b.bootstrap, disposeSession: async () => {} });
  await mgr.getOrCreateSession();
  assert.equal('dataRoot' in b.calls[0].opts, false);
});

test('defaultBackendFactory: the pi lane refuses to build without the data root', () => {
  const workspace = { id: 'w1', directory: tmp('ws-dir-') };
  assert.throws(() => defaultBackendFactory(workspace, { backend: 'pi' }, {}), /projectRoot/);
});

// A workspace/thread chat must not read or write the MAIN chat's global
// `chat_model_override`: its model belongs to its own record (chat.model), so
// a pick in one workspace must never retune the main chat, and the record's
// model must reach the bootstrap after a restart.
test('a dataRoot chat takes its model from opts.modelSpec and never touches any CONFIG override', async () => {
  const wsDir = tmp('ws-chat-');
  const dataRoot = tmp('ws-data-');
  fs.mkdirSync(path.join(dataRoot, 'CONFIG'));
  const globalFile = path.join(dataRoot, 'CONFIG', 'advanced-settings.json');
  fs.writeFileSync(globalFile, JSON.stringify({ chat_model_override: 'main/chat-pick' }));
  const b = recordingBootstrap();
  const mgr = new ChatSessionManager(wsDir, { dataRoot, modelSpec: 'ws/own-pick', bootstrap: b.bootstrap, disposeSession: async () => {} });
  await mgr.getOrCreateSession();
  assert.equal(b.calls[0].opts.modelSpec, 'ws/own-pick');
  mgr._persistChatModelOverride('ws/next-pick');
  assert.equal(mgr._readChatModelOverride(), 'ws/next-pick');
  assert.equal(JSON.parse(fs.readFileSync(globalFile, 'utf8')).chat_model_override, 'main/chat-pick');
  assert.equal(fs.existsSync(path.join(wsDir, 'CONFIG')), false);
});

