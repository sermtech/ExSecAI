/**
 * The chat sidebar's workspace rows without blocking (docs/plans/2026-10-07-
 * read-model.md, phase 6). GET /api/chat-projects rebuilt every workspace
 * chat's whole transcript synchronously -- 10.5 MB across 119 chats per
 * refresh live, stalls up to 15 s -- to report two fields per chat.
 *
 *  - listAgentChatsAsync == listAgentChats (shared record defaults and order).
 *  - agentChatSummaryAsync == { preview, messageCount } of buildAgentTranscript,
 *    cached by the event log's (mtimeMs, size) so an unchanged chat is one stat.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createAgentChat, updateAgentChat, appendAgentEvent, listAgentChats, buildAgentTranscript,
  listAgentChatsAsync, agentChatSummaryAsync,
} from '../scripts/dashboard/server/lib/agent-store.js';
import { firstUserPreview } from '../scripts/dashboard/server/lib/chat-store.js';

function workspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-store-async-'));
  const a = createAgentChat(dir, { title: 'A', backend: 'pi' });
  const b = createAgentChat(dir, { title: 'B', backend: 'claude-code' });
  updateAgentChat(dir, b.id, { pinned: true });
  appendAgentEvent(dir, a.id, { type: 'user_message', text: 'hello there' });
  appendAgentEvent(dir, a.id, { type: 'tool_call', name: 'bash' });
  appendAgentEvent(dir, a.id, { type: 'assistant_message', text: 'hi' });
  const root = path.join(dir, '.exsecai', 'agent');
  fs.mkdirSync(path.join(root, 'not-a-chat-dir'));
  return { dir, a, b, root };
}

test('listAgentChatsAsync returns exactly what listAgentChats returns', async () => {
  const { dir } = workspace();
  const sync = listAgentChats(dir);
  assert.equal(sync.length, 2);
  assert.deepEqual(await listAgentChatsAsync(dir), sync);
});

test('a workspace with no agent chats is an empty list', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-store-empty-'));
  assert.deepEqual(await listAgentChatsAsync(dir), []);
});

test('agentChatSummaryAsync matches the transcript, and is served from memory until the log changes', async () => {
  const { dir, a, b } = workspace();
  const expected = (id) => {
    const t = buildAgentTranscript(dir, id);
    return { preview: firstUserPreview(t), messageCount: t.length };
  };
  const first = await agentChatSummaryAsync(dir, a.id);
  assert.deepEqual(first, expected(a.id));
  assert.equal(first.messageCount, 2, 'user + assistant only');
  assert.equal(await agentChatSummaryAsync(dir, a.id), first, 'unchanged log: the same object, not a re-read');
  assert.deepEqual(await agentChatSummaryAsync(dir, b.id), expected(b.id), 'a chat with no log yet');

  appendAgentEvent(dir, a.id, { type: 'user_message', text: 'again' });
  const after = await agentChatSummaryAsync(dir, a.id);
  assert.notEqual(after, first);
  assert.deepEqual(after, expected(a.id));
});

test('neither makes a synchronous filesystem call', async () => {
  const { dir, a } = workspace();
  const names = ['readdirSync', 'existsSync', 'readFileSync', 'statSync'];
  const saved = Object.fromEntries(names.map((n) => [n, fs[n]]));
  try {
    for (const n of names) fs[n] = () => { throw new Error(`synchronous ${n} building sidebar rows`); };
    const chats = await listAgentChatsAsync(dir);
    const summary = await agentChatSummaryAsync(dir, a.id);
    for (const n of names) fs[n] = saved[n];
    assert.equal(chats.length, 2);
    assert.equal(summary.messageCount, 2);
  } finally {
    for (const n of names) fs[n] = saved[n];
  }
});
