/**
 * Tests for the main-chat backend switcher: Pi (in-process) and Claude Code
 * (local CLI) run as TWO PERSISTENT, SIDE-BY-SIDE LANES. Switching is a warm
 * swap -- the other lane's live session keeps running and each lane keeps its
 * own conversation. A fake Claude backend + fake mcp-config writer are injected
 * so no `claude` process is spawned.
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ChatSessionManager } from '../scripts/dashboard/server/lib/agent-chat.js';
import * as chatStore from '../scripts/dashboard/server/lib/chat-store.js';

let tmp;

/** A fake Claude AgentBackend that records calls and lets the test emit events. */
function makeFakeClaude() {
  const subs = new Set();
  const calls = { prompts: [], aborted: 0, disposed: 0, models: [] };
  return {
    name: 'claude-code',
    calls,
    subscribe(h) { subs.add(h); return () => subs.delete(h); },
    async getOrCreateSession() {},
    async prompt(input) { calls.prompts.push(input); },
    abort() { calls.aborted++; },
    async setModel(s) { calls.models.push(s); },
    async dispose() { calls.disposed++; subs.clear(); },
    emit(ev) { for (const h of subs) h(ev); },
  };
}

/** Build a manager wired to a captured fake-Claude factory. */
function makeManager() {
  const captured = { deps: null, backend: null, factoryCalls: 0 };
  const claudeFactory = (deps) => {
    captured.deps = deps;
    captured.factoryCalls++;
    captured.backend = makeFakeClaude();
    return captured.backend;
  };
  const writeMcpConfig = () => path.join(tmp, '.exsecai', 'pi-mcp-config.json');
  const mgr = new ChatSessionManager(tmp, { claudeFactory, writeMcpConfig });
  return { mgr, captured };
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chatbackend-'));
  fs.mkdirSync(path.join(tmp, 'CONFIG'), { recursive: true });
});
afterEach(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* noop */ }
});

test('default backend is pi', () => {
  const { mgr } = makeManager();
  assert.equal(mgr.getActiveBackendName(), 'pi');
});

test('set_backend is a warm swap: each lane has its own chat, persists global default', async () => {
  const { mgr } = makeManager();
  const piId = mgr.getCurrentChatId();
  const res = await mgr.setBackend('claude-code');
  assert.equal(res.backend, 'claude-code');
  assert.notEqual(res.chatId, piId, 'claude lane has its own chat (not the pi chat)');
  assert.equal(mgr.getActiveBackendName(), 'claude-code');
  assert.equal(chatStore.loadChat(tmp, res.chatId).backend, 'claude-code');
  const adv = JSON.parse(fs.readFileSync(path.join(tmp, 'CONFIG', 'advanced-settings.json'), 'utf8'));
  assert.equal(adv.chat_backend, 'claude-code');
});

test('switching back to a lane resumes its SAME chat (side by side)', async () => {
  const { mgr } = makeManager();
  const piId = mgr.getCurrentChatId();
  const claudeId = (await mgr.setBackend('claude-code')).chatId;
  // back to pi -> same pi chat id
  const back = await mgr.setBackend('pi');
  assert.equal(back.chatId, piId, 'pi lane resumes its original chat');
  // back to claude -> same claude chat id
  const again = await mgr.setBackend('claude-code');
  assert.equal(again.chatId, claudeId, 'claude lane resumes its original chat');
});

test('each lane keeps its own conversation history', async () => {
  const { mgr } = makeManager();
  mgr.appendToHistory({ role: 'user', content: 'pi-msg' });   // active = pi
  await mgr.setBackend('claude-code');
  assert.equal(mgr.getMessageHistory().length, 0, 'claude lane starts empty');
  mgr.appendToHistory({ role: 'user', content: 'claude-msg' }); // active = claude
  await mgr.setBackend('pi');
  assert.deepEqual(mgr.getMessageHistory().map(m => m.content), ['pi-msg'], 'pi history intact');
  await mgr.setBackend('claude-code');
  assert.deepEqual(mgr.getMessageHistory().map(m => m.content), ['claude-msg'], 'claude history intact');
});

test('warm swap does NOT dispose the other lane (Claude child keeps running)', async () => {
  const { mgr, captured } = makeManager();
  await mgr.setBackend('claude-code');
  mgr.ensureClaude();
  const be = captured.backend;
  await mgr.setBackend('pi');           // switch away from claude
  assert.equal(be.calls.disposed, 0, 'claude child stays alive across the switch');
  await mgr.setBackend('claude-code');  // switch back
  assert.equal(captured.factoryCalls, 1, 'same claude backend reused (not rebuilt)');
  assert.equal(captured.backend, be);
});

test('appendPiHistory / appendClaudeHistory target their lane regardless of active', () => {
  const { mgr } = makeManager();
  // active = pi. Append to the claude lane explicitly.
  mgr.appendHistoryForBackend('claude-code', { role: 'assistant', content: 'c1' });
  assert.equal(mgr.getMessageHistory().length, 0, 'active (pi) lane untouched');
  // Append to the pi lane explicitly.
  mgr.appendHistoryForBackend('pi', { role: 'assistant', content: 'p1' });
  assert.deepEqual(mgr.getMessageHistory().map(m => m.content), ['p1']);
});

test('ensureClaude spawns with cwd=projectRoot, mcp config, and resume sessionId', async () => {
  const { mgr, captured } = makeManager();
  await mgr.setBackend('claude-code');
  const id = mgr.getCurrentChatId();
  chatStore.saveChat(tmp, { ...chatStore.loadChat(tmp, id), claudeSessionId: 'sid-prior' });
  await mgr.openChat(id); // reload meta so claudeSessionId is in memory
  mgr.ensureClaude();
  assert.equal(captured.deps.cwd, tmp);
  assert.equal(captured.deps.projectRoot, tmp);
  assert.equal(captured.deps.sessionId, 'sid-prior');
  assert.ok(String(captured.deps.mcpConfigPath).endsWith('pi-mcp-config.json'));
});

test('onSessionId persists claudeSessionId to the claude lane chat record', async () => {
  const { mgr, captured } = makeManager();
  await mgr.setBackend('claude-code');
  const id = mgr.getCurrentChatId();
  mgr.ensureClaude();
  captured.deps.onSessionId('sid-new');
  assert.equal(chatStore.loadChat(tmp, id).claudeSessionId, 'sid-new');
});

test('promptClaude drives the backend and events fan out via onClaudeEvent', async () => {
  const { mgr, captured } = makeManager();
  await mgr.setBackend('claude-code');
  const seen = [];
  mgr.onClaudeEvent((e) => seen.push(e));
  await mgr.promptClaude('do it', []);
  assert.deepEqual(captured.backend.calls.prompts, [{ text: 'do it', images: undefined }]);
  captured.backend.emit({ type: 'text_delta', delta: 'hi' });
  captured.backend.emit({ type: 'turn_end', text: 'done', cost: 0.01 });
  assert.deepEqual(seen.map((e) => e.type), ['text_delta', 'turn_end']);
});

test('setClaudeModel persists globally and updates the live backend', async () => {
  const { mgr, captured } = makeManager();
  await mgr.setBackend('claude-code');
  mgr.ensureClaude();
  await mgr.setClaudeModel('opus');
  assert.deepEqual(captured.backend.calls.models, ['opus']);
  const adv = JSON.parse(fs.readFileSync(path.join(tmp, 'CONFIG', 'advanced-settings.json'), 'utf8'));
  assert.equal(adv.chat_claude_model, 'opus');
  assert.equal(mgr.getActiveModelOverride(), 'opus');
});

test('New Session resets ONLY the active lane (disposes its child, other lane untouched)', async () => {
  const { mgr, captured } = makeManager();
  await mgr.setBackend('claude-code');
  mgr.ensureClaude();
  const be = captured.backend;
  await mgr.resetSession(); // active = claude
  assert.equal(be.calls.disposed, 1, 'claude child disposed on New Session in claude lane');
});

test('New Session while in Pi does NOT dispose the Claude child', async () => {
  const { mgr, captured } = makeManager();
  await mgr.setBackend('claude-code');
  mgr.ensureClaude();
  const be = captured.backend;
  await mgr.setBackend('pi');     // warm swap, claude stays alive
  await mgr.resetSession();       // resets the pi lane only
  assert.equal(be.calls.disposed, 0, 'claude child untouched by a Pi New Session');
});

test('resetPiSession resets the Pi lane even when Claude is active (Telegram /new)', async () => {
  const { mgr, captured } = makeManager();
  mgr.appendToHistory({ role: 'user', content: 'pi-msg' }); // pi lane has content
  const piId0 = mgr._lanes['pi'].chatId;
  await mgr.setBackend('claude-code');
  mgr.ensureClaude();
  const claudeBe = captured.backend;
  // Telegram /new fires while the web is viewing Claude:
  await mgr.resetPiSession();
  assert.equal(claudeBe.calls.disposed, 0, 'Claude lane is NOT disposed by a Pi reset');
  assert.equal(mgr.getActiveBackendName(), 'claude-code', 'active lane unchanged');
  // The Pi lane now has a fresh, empty chat (different id, no history).
  assert.notEqual(mgr._lanes['pi'].chatId, piId0, 'Pi lane got a fresh chat');
  assert.equal(mgr._lanes['pi'].history.length, 0, 'Pi lane history cleared');
});

test('evictChat clears a non-active lane that pointed at a deleted chat', async () => {
  const { mgr } = makeManager();
  const piId = mgr.getCurrentChatId();          // pi lane chat
  await mgr.setBackend('claude-code');          // active = claude; pi lane dormant but set
  // Simulate deleting the (non-active) Pi lane's chat from the history panel:
  // the handler deletes the file from disk, then evicts the stale lane pointer.
  chatStore.deleteChat(tmp, piId);
  const { piTornDown } = await mgr.evictChat(piId);
  assert.equal(piTornDown, false, 'no live Pi session existed to tear down');
  assert.equal(mgr._lanes['pi'].chatId, null, 'stale pi pointer cleared');
  assert.equal(mgr._lanes['pi'].history.length, 0);
  // Next Pi use re-initializes a fresh chat (not the deleted id).
  mgr.appendHistoryForBackend('pi', { role: 'user', content: 'x' });
  assert.notEqual(mgr._lanes['pi'].chatId, piId, 'fresh pi chat, not the deleted id');
});

test('new chats inherit the global backend default on boot', () => {
  const { mgr } = makeManager();
  mgr._persistAdvSetting('chat_backend', 'claude-code');
  const mgr2 = new ChatSessionManager(tmp, { claudeFactory: () => makeFakeClaude(), writeMcpConfig: () => 'x' });
  assert.equal(mgr2.getActiveBackendName(), 'claude-code', 'boots into the persisted backend');
});

// --- Claude rewind re-seed rule (ensureClaude append-file) ---
// After a rewind the chat's claudeSessionId is null but the lane still holds the
// truncated history; the next Claude turn must run in a FRESH native session
// seeded with that transcript (append-system-prompt-file), NOT --resume the old
// session. A normal reopened chat (has a session id) must NOT re-seed.

test('ensureClaude seeds the append-file when the lane has history but no claude session (post-rewind)', () => {
  const { mgr, captured } = makeManager();
  mgr._backendName = 'claude-code';
  const lane = mgr._lanes['claude-code'];
  lane.chatId = 'chat-1-aaaa';
  lane.meta = { id: 'chat-1-aaaa', claudeSessionId: null };
  lane.history = [{ role: 'user', content: 'kept question' }, { role: 'assistant', content: 'kept answer' }];
  mgr.ensureClaude();
  assert.ok(captured.deps.appendSystemPromptFile, 'a seed file is passed for a fresh post-rewind session');
  const body = fs.readFileSync(captured.deps.appendSystemPromptFile, 'utf8');
  assert.match(body, /kept question/);
  assert.match(body, /kept answer/);
  assert.equal(captured.deps.sessionId, null);
});

// A reopened chat must not have its transcript re-injected -- but that decision
// moved DOWN a layer, and deliberately. The seed is now prepared even when a
// session id exists, because if the CLI refuses that id (its transcript was
// deleted, or the directory moved and orphaned it) the backend drops the id and
// respawns, and the seed is the only thing that carries the conversation over.
// The backend's own guard is what keeps a healthy resume unseeded, and it is
// pinned by claude-backend.test.js: "append-system-prompt-file is skipped when a
// sessionId is supplied up front (already resuming)".
test('ensureClaude prepares a recovery seed alongside an existing claude session', () => {
  const { mgr, captured } = makeManager();
  mgr._backendName = 'claude-code';
  const lane = mgr._lanes['claude-code'];
  lane.chatId = 'chat-2-bbbb';
  lane.meta = { id: 'chat-2-bbbb', claudeSessionId: 'sid-existing' };
  lane.history = [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a' }];
  mgr.ensureClaude();
  assert.ok(captured.deps.appendSystemPromptFile, 'a refused --resume must have something to fall back to');
  assert.equal(captured.deps.sessionId, 'sid-existing');
  assert.equal(typeof captured.deps.onSessionLost, 'function', 'and a way to clear the dead id on disk');
});

test('ensureClaude does NOT seed a brand-new empty chat (no history)', () => {
  const { mgr, captured } = makeManager();
  mgr._backendName = 'claude-code';
  const lane = mgr._lanes['claude-code'];
  lane.chatId = 'chat-3-cccc';
  lane.meta = { id: 'chat-3-cccc', claudeSessionId: null };
  lane.history = [];
  mgr.ensureClaude();
  assert.equal(captured.deps.appendSystemPromptFile, null, 'no transcript to seed on a fresh chat');
});
