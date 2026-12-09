/**
 * ChatSessionManager#attachActivityToMessage -- a finished run's activity record is
 * attached to the assistant message that run persisted (by id), and SAVED with the
 * chat, so a reload shows it (plan docs/plans/2026-09-28-agent-activity.md, P4).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ChatSessionManager } from '../scripts/dashboard/server/lib/agent-chat.js';
import * as chatStore from '../scripts/dashboard/server/lib/chat-store.js';

const record = { v: 1, harness: 'pi', reported: { thinking: 'text', toolInput: true, toolOutput: true, toolProgress: true }, items: [{ kind: 'thinking', text: 'plan' }] };

test('attaches to the named message and saves it with the chat', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-activity-'));
  const mgr = new ChatSessionManager(root);
  mgr.appendHistoryForBackend('pi', { id: 'msg-earlier', role: 'assistant', content: 'older run' });
  mgr.appendHistoryForBackend('pi', { id: 'msg-u', role: 'user', content: 'q' });
  mgr.appendHistoryForBackend('pi', { id: 'msg-this-run', role: 'assistant', content: 'answer' });
  mgr.attachActivityToMessage('pi', 'msg-this-run', record);

  const chatId = mgr._lanes.pi.chatId;
  const saved = chatStore.loadChat(root, chatId).messages;
  assert.deepEqual(saved.find((m) => m.id === 'msg-this-run').activity, record);
  assert.equal(saved.find((m) => m.id === 'msg-earlier').activity, undefined, 'an earlier run is untouched');
});

test('an unknown message id throws, naming it', () => {
  const mgr = new ChatSessionManager(fs.mkdtempSync(path.join(os.tmpdir(), 'csm-activity-')));
  mgr.appendHistoryForBackend('pi', { id: 'msg-a', role: 'assistant', content: 'x' });
  assert.throws(() => mgr.attachActivityToMessage('pi', 'msg-missing', record), /msg-missing/);
});
