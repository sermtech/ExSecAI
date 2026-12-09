/**
 * Agent activity on the MAIN CHAT's Claude lane, owned by ChatSessionManager (the
 * owner of that lane) -- plan docs/plans/2026-09-28-agent-activity.md, P4:
 *   - _emitClaude records activity events and fans out a capped
 *     `{type:'activity', harness:'claude-code', reported, event}` beside the raw event;
 *   - takeClaudeActivity(level) returns the run's record filtered by the save level
 *     and resets it (the chat bridge attaches it to the message it persists);
 *   - a new prompt starts a fresh record;
 *   - getBackendExtras carries `runActivity` for the ACTIVE lane: the Claude
 *     recorder's snapshot, or the registered Pi source's.
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ChatSessionManager } from '../scripts/dashboard/server/lib/agent-chat.js';
import { CLAUDE_ACTIVITY_CAPABILITIES } from '../scripts/dashboard/server/lib/backends/claude-translate.js';

let tmp;

function makeFakeClaude() {
  const subs = new Set();
  return {
    name: 'claude-code',
    capabilities: { images: true, toolStreaming: true, nativeResume: true, activity: CLAUDE_ACTIVITY_CAPABILITIES },
    subscribe(h) { subs.add(h); return () => subs.delete(h); },
    async getOrCreateSession() {},
    async prompt() {},
    abort() {},
    async setModel() {},
    async dispose() { subs.clear(); },
    emit(ev) { for (const h of subs) h(ev); },
  };
}

function makeManager() {
  const captured = { backend: null };
  const mgr = new ChatSessionManager(tmp, {
    claudeFactory: () => { captured.backend = makeFakeClaude(); return captured.backend; },
    writeMcpConfig: () => path.join(tmp, '.exsecai', 'pi-mcp-config.json'),
  });
  return { mgr, captured };
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-claude-activity-'));
  fs.mkdirSync(path.join(tmp, 'CONFIG'), { recursive: true });
});
afterEach(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* noop */ } });

function claudeRun(be) {
  be.emit({ type: 'thinking_start' });
  be.emit({ type: 'thinking_end', redacted: true, tokens: 178 });
  be.emit({ type: 'tool_start', stepId: 'toolu_1', tool: 'Bash', input: { command: 'ls' } });
  be.emit({ type: 'tool_end', stepId: 'toolu_1', outcome: 'ok', output: 'notes.txt' });
}

test('activity events fan out as capped `activity` messages beside the raw events', async () => {
  const { mgr, captured } = makeManager();
  await mgr.setBackend('claude-code');
  const seen = [];
  mgr.onClaudeEvent((e) => seen.push(e));
  await mgr.promptClaude('go', []);
  claudeRun(captured.backend);
  const activity = seen.filter((e) => e.type === 'activity');
  assert.deepEqual(activity.map((a) => a.event.type), ['thinking_start', 'thinking_end', 'tool_start', 'tool_end']);
  for (const a of activity) {
    assert.equal(a.harness, 'claude-code');
    assert.deepEqual(a.reported, CLAUDE_ACTIVITY_CAPABILITIES);
  }
  assert.ok(seen.some((e) => e.type === 'tool_start' && !('harness' in e)), 'the raw events still fan out');
});

test('takeClaudeActivity filters by level and resets; the snapshot follows the run', async () => {
  const { mgr, captured } = makeManager();
  await mgr.setBackend('claude-code');
  await mgr.promptClaude('go', []);
  assert.equal(mgr.claudeActivitySnapshot(), null);
  claudeRun(captured.backend);
  assert.equal(mgr.claudeActivitySnapshot().items.length, 2);
  const steps = mgr.takeClaudeActivity('steps');
  assert.deepEqual(steps.items.map((i) => i.kind), ['thinking', 'tool']);
  assert.equal(steps.items[0].redacted, true);
  assert.equal(steps.items[1].output, undefined);
  assert.equal(steps.items[1].outputOmitted, true);
  assert.equal(mgr.claudeActivitySnapshot(), null, 'taken = reset');
  assert.equal(mgr.takeClaudeActivity('full'), null, 'nothing left to take');
});

test("'full' keeps output, 'none' saves nothing, and a new prompt starts fresh", async () => {
  const { mgr, captured } = makeManager();
  await mgr.setBackend('claude-code');
  await mgr.promptClaude('one', []);
  claudeRun(captured.backend);
  assert.equal(mgr.takeClaudeActivity('full').items[1].output, 'notes.txt');

  await mgr.promptClaude('two', []);
  claudeRun(captured.backend);
  assert.equal(mgr.takeClaudeActivity('none'), null);

  await mgr.promptClaude('three', []);
  captured.backend.emit({ type: 'tool_start', stepId: 'stale', tool: 'Read', input: null });
  await mgr.promptClaude('four', []);
  assert.equal(mgr.claudeActivitySnapshot(), null, 'a new prompt drops an unfinished record');
});

test('getBackendExtras carries runActivity for the ACTIVE lane', async () => {
  const { mgr, captured } = makeManager();
  const piRecord = { v: 1, harness: 'pi', reported: {}, items: [{ kind: 'thinking', text: 'p' }] };
  mgr.setPiActivitySource(() => piRecord);
  assert.deepEqual(mgr.getBackendExtras().runActivity, piRecord, 'Pi lane -> the registered Pi source');

  await mgr.setBackend('claude-code');
  assert.equal(mgr.getBackendExtras().runActivity, null, 'Claude lane, no run -> null');
  await mgr.promptClaude('go', []);
  claudeRun(captured.backend);
  assert.equal(mgr.getBackendExtras().runActivity.harness, 'claude-code');
});

test('without a registered Pi source the Pi lane reports null (tests, channels without a router)', () => {
  const { mgr } = makeManager();
  assert.equal(mgr.getBackendExtras().runActivity, null);
});
