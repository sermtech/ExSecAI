// CODE-01 (root): a thread's ChatSessionManager must not keep a chat store in
// the thread's cwd. Its conversation is owned by the thread record
// (.exsecai/threads/<id>/events.jsonl); a free manager otherwise creates -- or
// RESUMES -- `<cwd>/CHAT-SESSIONS/chat-*.json`, which is how a transcript ended
// up in a merge commit. Uses a REAL ChatSessionManager; only the Pi SDK
// bootstrap is faked.
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { ThreadManager } from '../scripts/dashboard/server/lib/thread-manager.js';
import { ChatSessionManager } from '../scripts/dashboard/server/lib/agent-chat.js';
import { createThread, appendThreadEvent, updateThread, buildTranscript } from '../scripts/dashboard/server/lib/thread-store.js';

class FakeSession {
  constructor() { this.subscribers = []; this.prompts = []; this.isStreaming = false; }
  subscribe(cb) { this.subscribers.push(cb); return () => { this.subscribers = this.subscribers.filter(s => s !== cb); }; }
  prompt(text) { this.prompts.push(text); return new Promise(() => {}); }
  abort() {}
  getActiveToolNames() { return []; }
  setActiveToolsByName() {}
}

function setup() {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'th-nochat-ws-'));
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'th-nochat-data-'));
  const ws = { id: 'fw-test1234', directory: wsDir, model: null, agent: null };
  const boots = [];
  const managers = [];
  const mgr = new ThreadManager({
    wsManager: { get: (id) => (id === ws.id ? ws : null), list: () => [ws] },
    projectRoot: dataRoot,
    sessionFactory: (cwd, thread) => {
      const m = new ChatSessionManager(cwd, {
        dataRoot, modelSpec: thread.model || null,
        bootstrap: async (_root, opts) => { boots.push(opts); return { session: new FakeSession() }; },
      });
      managers.push(m);
      return m;
    },
    settingsOverride: { max_parallel_threads: 3, chat_prompt_timeout_minutes: 0 },
  });
  return { mgr, ws, wsDir, dataRoot, boots, managers };
}

const waitFor = async (pred, ms = 3000) => {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise(r => setTimeout(r, 10));
  }
};

test('a running thread writes no CHAT-SESSIONS/ into its working directory', async () => {
  const { mgr, ws, wsDir, dataRoot, boots } = setup();
  await mgr.delegate(ws.id, { prompt: 'make a file', mode: 'local', planFirst: false });
  await waitFor(() => boots.length === 1);
  assert.ok(!fs.existsSync(path.join(wsDir, 'CHAT-SESSIONS')), 'no chat store in the thread cwd');
  assert.ok(!fs.existsSync(path.join(dataRoot, 'CHAT-SESSIONS')), 'and none in the data root either');
});

test('a thread never resumes a chat it finds in its cwd', async () => {
  const { mgr, ws, wsDir, boots } = setup();
  // A stale chat left in the cwd by an older build.
  const stale = new ChatSessionManager(wsDir, { bootstrap: async () => ({ session: new FakeSession() }) });
  stale.appendToHistory({ role: 'user', content: 'SOMEONE ELSE\'S CONVERSATION' });
  await mgr.delegate(ws.id, { prompt: 'make a file', mode: 'local', planFirst: false });
  await waitFor(() => boots.length === 1);
  assert.deepEqual(boots[0].seedMessages, [], 'the session starts with no seeded history');
});

test('continue seeds the rebuilt transcript exactly once, into the session and nowhere on disk', async () => {
  const { mgr, ws, wsDir, boots } = setup();
  const thread = createThread(wsDir, { prompt: 'first ask', mode: 'local' });
  appendThreadEvent(wsDir, thread.id, { type: 'assistant_message', text: 'first answer' });
  // Park it as done so continueThread accepts it.
  for (const s of ['queued', 'running', 'done']) updateThread(wsDir, thread.id, { status: s });
  await mgr.continueThread(ws.id, thread.id, 'follow up');
  await waitFor(() => boots.length === 1);
  const seeded = boots[0].seedMessages.map(m => m.content);
  // Exactly the thread record's transcript (which already holds the follow-up's
  // steer event): nothing resumed from a chat file, nothing doubled.
  assert.deepEqual(seeded, buildTranscript(wsDir, thread.id).map(m => m.content));
  assert.deepEqual(seeded, ['first ask', 'first answer', 'follow up']);
  assert.ok(!fs.existsSync(path.join(wsDir, 'CHAT-SESSIONS')), 'no chat store in the thread cwd');
});
