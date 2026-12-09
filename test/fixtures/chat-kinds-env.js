/**
 * Real chat-kind adapters over fakes at the BACKEND boundary only (moved here from
 * test/chat-kinds.test.js so the fleet tests drive the same setup): a fake Pi session,
 * a fake Claude backend, and makeFakeBackend for workspace chats. The pool, managers,
 * stores and adapters are the real ones, on temp roots.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { MainChatPool } from '../../scripts/dashboard/server/lib/main-chat-pool.js';
import { WorkspaceAgentManager } from '../../scripts/dashboard/server/lib/workspace-agent-manager.js';
import { createGeneralChatKind, createWorkspaceChatKind, GENERAL_PROJECT_ID } from '../../scripts/dashboard/server/lib/chat-kinds.js';
import * as chatStore from '../../scripts/dashboard/server/lib/chat-store.js';
import { makeFakeBackend } from '../../scripts/core/agent-backend.js';

export const HARNESSES = ['pi', 'claude-code'];
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(pred, what) {
  for (let i = 0; i < 300; i++) { if (pred()) return; await sleep(10); }
  throw new Error(`timed out waiting for ${what}`);
}

export function fakeSession() {
  const subs = new Set();
  const s = {
    isStreaming: false,
    prompts: [],
    model: { provider: 'fake', id: 'fake' },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    emit(e) { for (const fn of [...subs]) fn(e); },
    prompt(text) {
      s.prompts.push(text);
      s.isStreaming = true;
      s.emit({ type: 'agent_start' });
      return new Promise((resolve) => { s._resolve = resolve; });
    },
    finish(text) {
      s.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } });
      s.emit({ type: 'turn_end' });
      s.isStreaming = false;
      s.emit({ type: 'agent_end' });
      s._resolve?.();
    },
    abort() { s.isStreaming = false; s._resolve?.(); },
    getSessionStats() { return { cost: 0 }; },
  };
  return s;
}

export function fakeClaude(deps) {
  const subs = new Set();
  const calls = { prompts: [], models: [] };
  return {
    name: 'claude-code',
    deps,
    calls,
    subscribe(h) { subs.add(h); return () => subs.delete(h); },
    async getOrCreateSession() {},
    async prompt(input) { calls.prompts.push(input); },
    abort() { return Promise.resolve(); },
    async setModel(s) { calls.models.push(s); },
    async dispose() { subs.clear(); },
  };
}

export function general() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-kinds-general-'));
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify({
    chat_backend: 'pi',
    chat_claude_model: 'claude-default',
    chat_inactivity_timeout_minutes: 0,
  }));
  const sessions = [];
  const claudes = [];
  const mainChats = new MainChatPool(root, {
    managerOptions: {
      bootstrap: async () => { const session = fakeSession(); sessions.push(session); return { session }; },
      disposeSession: async () => {},
      claudeFactory: (deps) => { const b = fakeClaude(deps); claudes.push(b); return b; },
      writeMcpConfig: () => path.join(root, 'fake-mcp.json'),
    },
    reflect: null,
  });
  const kind = createGeneralChatKind({ dataRoot: root, mainChats });
  const chat = (backend, extra = {}) => chatStore.createChat(root, { backend, ...extra }).id;
  const ref = (chatId) => ({ projectId: GENERAL_PROJECT_ID, chatId });
  return { root, mainChats, sessions, claudes, kind, chat, ref };
}

/** A workspace backend that answers every prompt with one reply and ends the response. */
export const replyingBackend = (name) => makeFakeBackend({
  name,
  script: (input) => [
    { type: 'text_delta', delta: 'ok' },
    { type: 'turn_end', text: `reply to ${input.text.split('\n').at(-1)}` },
    { type: 'agent_end' },
  ],
});

export function workspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-kinds-ws-'));
  const backends = [];
  const wsManager = {
    get(id) { return id === 'ws1' ? { id, name: 'One', directory: dir } : null; },
    list() { return [{ id: 'ws1', name: 'One', directory: dir }]; },
  };
  const mgr = new WorkspaceAgentManager({
    wsManager,
    threadManager: { async delegate() { return { id: 'th-x' }; } },
    backendFactory: (_ws, chat) => { const b = replyingBackend(chat.backend); backends.push({ chatId: chat.id, backend: b }); return b; },
    memorySearch: async () => [],
    mcpConfigBuilder: async () => 'C:/fake-mcp.json',
    readSettings: () => ({}),
    projectRoot: dir,
  });
  const kind = createWorkspaceChatKind({ wsManager, agents: mgr });
  const ref = (chatId) => ({ projectId: 'ws1', chatId });
  return { dir, mgr, kind, ref, backends };
}

