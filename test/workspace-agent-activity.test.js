/**
 * Agent activity on the WORKSPACE surface (plan docs/plans/2026-09-28-agent-activity.md,
 * P4). The manager holds one ActivityRecorder per running chat and:
 *   - sends `{type:'activity', harness, reported, event}` live (capped), and does NOT
 *     forward the raw thinking_* / tool_update events or uncapped tool input/output;
 *   - saves the record for the run, filtered by `chat_activity_save`, as an
 *     `{type:'activity', forId, record}` line that buildAgentTranscript attaches to
 *     the run's last assistant message;
 *   - exposes the in-flight record for the reconnect seed (getActivitySnapshot).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { makeFakeBackend } from '../scripts/core/agent-backend.js';
import { WorkspaceAgentManager } from '../scripts/dashboard/server/lib/workspace-agent-manager.js';
import { readAgentEvents, buildAgentTranscript } from '../scripts/dashboard/server/lib/agent-store.js';
import { PI_ACTIVITY_CAPABILITIES } from '../scripts/dashboard/server/lib/backends/pi-translate.js';
import { ACTIVITY_CAPS } from '../scripts/core/agent-activity.js';

const tick = () => new Promise((r) => setImmediate(r));

function setup(settings = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-activity-'));
  const built = [];
  const backendFactory = (w, chat) => {
    const fake = makeFakeBackend({
      name: chat.backend,
      script: () => [],
      capabilities: { activity: PI_ACTIVITY_CAPABILITIES },
    });
    const handlers = new Set();
    const origSub = fake.subscribe.bind(fake);
    fake.subscribe = (h) => { handlers.add(h); const off = origSub(h); return () => { handlers.delete(h); off(); }; };
    const rec = { chatId: chat.id, fake, emit: (ev) => { for (const h of handlers) h(ev); } };
    built.push(rec);
    return fake;
  };
  const mgr = new WorkspaceAgentManager({
    backendFactory,
    wsManager: { get: (id) => (id === 'ws1' ? { id: 'ws1', directory: dir } : null) },
    threadManager: { async delegate() { return {}; } },
    memorySearch: async () => [],
    computeChanges: () => ({ base: null, files: [] }),
    projectRoot: dir,
    readSettings: () => ({ max_parallel_chats: 4, ...settings }),
  });
  const recOf = (chatId) => built.filter((r) => r.chatId === chatId).at(-1);
  return { mgr, recOf, dir };
}

/** One realistic run: thinking, a tool with live output, a failing tool, then the answer. */
function runOnce(rec, { output = 'file-a\nfile-b' } = {}) {
  rec.emit({ type: 'thinking_start' });
  rec.emit({ type: 'thinking_delta', delta: 'I will list ' });
  rec.emit({ type: 'thinking_delta', delta: 'the files.' });
  rec.emit({ type: 'thinking_end' });
  rec.emit({ type: 'tool_start', stepId: 'call-1', tool: 'bash', input: { command: 'ls' } });
  rec.emit({ type: 'tool_update', stepId: 'call-1', output: 'file-a' });
  rec.emit({ type: 'tool_end', stepId: 'call-1', outcome: 'ok', output });
  rec.emit({ type: 'turn_end', text: '' });
  rec.emit({ type: 'tool_start', stepId: 'call-2', tool: 'read', input: { path: '.env' } });
  rec.emit({ type: 'tool_end', stepId: 'call-2', outcome: 'error', output: 'SECRET=hunter2' });
  rec.emit({ type: 'turn_end', text: 'Two files; .env unreadable.' });
  rec.emit({ type: 'agent_end' });
}

async function startRun(settings) {
  const ctx = setup(settings);
  const chat = await ctx.mgr.createChat('ws1', { backend: 'pi' });
  const seen = [];
  ctx.mgr.subscribe('ws1', chat.id, (e) => seen.push(e));
  await ctx.mgr.prompt('ws1', chat.id, { text: 'list files' });
  await tick();
  return { ...ctx, chat, seen, rec: ctx.recOf(chat.id) };
}

test('live: activity messages carry harness, reported and the event; raw activity events are not forwarded', async () => {
  const { rec, seen } = await startRun();
  runOnce(rec);
  const activity = seen.filter((e) => e.type === 'activity');
  assert.deepEqual(activity.map((e) => e.event.type), [
    'thinking_start', 'thinking_delta', 'thinking_delta', 'thinking_end',
    'tool_start', 'tool_update', 'tool_end', 'tool_start', 'tool_end',
  ]);
  for (const a of activity) {
    assert.equal(a.harness, 'pi');
    assert.deepEqual(a.reported, PI_ACTIVITY_CAPABILITIES);
  }
  assert.equal(seen.filter((e) => ['thinking_start', 'thinking_delta', 'thinking_end', 'tool_update'].includes(e.type)).length, 0,
    'raw thinking/tool_update events must not reach the wire');
  const legacy = seen.filter((e) => e.type === 'tool_start' || e.type === 'tool_end');
  assert.equal(legacy.length, 4, 'the legacy tool_start/tool_end still arrive');
  for (const l of legacy) {
    assert.ok(!('input' in l) && !('output' in l), `legacy ${l.type} must not carry uncapped input/output`);
  }
});

test('live: an oversized output is capped on the wire and says so', async () => {
  const { rec, seen } = await startRun();
  const huge = 'x'.repeat(ACTIVITY_CAPS.outputChars + 500);
  rec.emit({ type: 'tool_start', stepId: 'c', tool: 'bash', input: { command: 'yes' } });
  rec.emit({ type: 'tool_end', stepId: 'c', outcome: 'ok', output: huge });
  const end = seen.find((e) => e.type === 'activity' && e.event.type === 'tool_end');
  assert.equal(end.event.output.length, ACTIVITY_CAPS.outputChars);
  assert.equal(end.event.truncated.output, 500);
});

test("saved at the default level ('steps'): steps and input kept, tool output NOT written", async () => {
  const { rec, chat, dir } = await startRun();
  runOnce(rec);
  await tick();
  const events = readAgentEvents(dir, chat.id);
  const line = events.find((e) => e.type === 'activity');
  assert.ok(line, 'an activity line was saved');
  const lastAssistant = events.filter((e) => e.type === 'assistant_message').at(-1);
  assert.equal(line.forId, lastAssistant.id, 'it names the run\'s last assistant message');
  const raw = JSON.stringify(events); // every line of the chat's events.jsonl
  assert.ok(!raw.includes('hunter2') && !raw.includes('file-b'), 'no tool output on disk at the default level');
  assert.deepEqual(line.record.items.map((i) => i.kind), ['thinking', 'tool', 'tool']);
  assert.equal(line.record.items[1].input.command, 'ls');
  assert.equal(line.record.items[1].outputOmitted, true);

  const transcript = buildAgentTranscript(dir, chat.id);
  const msg = transcript.find((m) => m.id === lastAssistant.id);
  assert.deepEqual(msg.activity, line.record, 'the transcript attaches the record to that message');
});

test("saved at 'full': tool output kept; at 'none': nothing saved", async () => {
  const full = await startRun({ chat_activity_save: 'full' });
  runOnce(full.rec);
  await tick();
  const fullLine = readAgentEvents(full.dir, full.chat.id).find((e) => e.type === 'activity');
  assert.equal(fullLine.record.items[2].output, 'SECRET=hunter2');

  const none = await startRun({ chat_activity_save: 'none' });
  runOnce(none.rec);
  await tick();
  assert.equal(readAgentEvents(none.dir, none.chat.id).filter((e) => e.type === 'activity').length, 0);
});

test('reconnect seed: the in-flight record mid-run, null once the run has ended', async () => {
  const { mgr, rec, chat } = await startRun();
  assert.equal(mgr.getActivitySnapshot('ws1', chat.id), null, 'nothing before the first activity event');
  rec.emit({ type: 'tool_start', stepId: 'c', tool: 'bash', input: { command: 'ls' } });
  const mid = mgr.getActivitySnapshot('ws1', chat.id);
  assert.equal(mid.items[0].status, 'running');
  rec.emit({ type: 'tool_end', stepId: 'c', outcome: 'ok', output: 'x' });
  rec.emit({ type: 'turn_end', text: 'done' });
  rec.emit({ type: 'agent_end' });
  assert.equal(mgr.getActivitySnapshot('ws1', chat.id), null);
});

test('each run starts a fresh record', async () => {
  const { mgr, rec, chat, dir } = await startRun();
  runOnce(rec);
  await tick();
  await mgr.prompt('ws1', chat.id, { text: 'again' });
  await tick();
  rec.emit({ type: 'tool_start', stepId: 'second', tool: 'ls', input: null });
  rec.emit({ type: 'tool_end', stepId: 'second', outcome: 'ok', output: '' });
  rec.emit({ type: 'turn_end', text: 'second answer' });
  rec.emit({ type: 'agent_end' });
  await tick();
  const lines = readAgentEvents(dir, chat.id).filter((e) => e.type === 'activity');
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[1].record.items.map((i) => i.stepId), ['second']);
});
