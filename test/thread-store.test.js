import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  createThread, readThread, listThreads, updateThread,
  appendThreadEvent, readThreadEvents, deleteThread, listTriage, parseFencedTasks,
  buildTranscript,
} from '../scripts/dashboard/server/lib/thread-store.js';

function tmpWs() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'th-store-'));
}

test('createThread writes thread.json with defaults and returns the record', () => {
  const ws = tmpWs();
  const t = createThread(ws, { prompt: 'Add dark mode', mode: 'local' });
  assert.match(t.id, /^th-[a-z0-9]+-[a-z0-9]+$/);
  assert.equal(t.status, 'draft');
  assert.equal(t.title, 'Add dark mode');
  assert.equal(t.planFirst, true);
  assert.equal(t.source, 'user');
  const onDisk = JSON.parse(fs.readFileSync(
    path.join(ws, '.exsecai', 'threads', t.id, 'thread.json'), 'utf8'));
  assert.equal(onDisk.prompt, 'Add dark mode');
});

test('createThread rejects empty prompt and bad mode', () => {
  const ws = tmpWs();
  assert.throws(() => createThread(ws, { prompt: '  ', mode: 'local' }), /prompt/);
  assert.throws(() => createThread(ws, { prompt: 'x', mode: 'cloud' }), /mode/);
});

test('updateThread enforces the transition table', () => {
  const ws = tmpWs();
  const t = createThread(ws, { prompt: 'x', mode: 'local' });
  updateThread(ws, t.id, { status: 'queued' });
  assert.throws(() => updateThread(ws, t.id, { status: 'merged' }), /transition/);
  updateThread(ws, t.id, { status: 'running' });
  const done = updateThread(ws, t.id, { status: 'done' });
  assert.ok(done.endedAt, 'terminal status stamps endedAt');
});

test('listThreads returns newest first; readThread returns null for missing', async () => {
  const ws = tmpWs();
  createThread(ws, { prompt: 'a', mode: 'local' });
  await new Promise(r => setTimeout(r, 5));
  const b = createThread(ws, { prompt: 'b', mode: 'local' });
  const all = listThreads(ws);
  assert.equal(all.length, 2);
  assert.equal(all[0].id, b.id, 'most recently created thread is first');
  assert.equal(readThread(ws, 'th-nope-nope'), null);
  assert.ok(all.some(t => t.id === b.id));
});

test('events append and read back in order', () => {
  const ws = tmpWs();
  const t = createThread(ws, { prompt: 'x', mode: 'local' });
  appendThreadEvent(ws, t.id, { type: 'step_start', tool: 'bash' });
  appendThreadEvent(ws, t.id, { type: 'step_end', outcome: 'ok' });
  const events = readThreadEvents(ws, t.id);
  assert.equal(events.length, 2);
  assert.equal(events[0].type, 'step_start');
  assert.ok(events[0].ts, 'events get a ts stamp');
});

test('deleteThread only deletes draft or terminal threads', () => {
  const ws = tmpWs();
  const t = createThread(ws, { prompt: 'x', mode: 'local' });
  updateThread(ws, t.id, { status: 'queued' });
  updateThread(ws, t.id, { status: 'running' });
  assert.throws(() => deleteThread(ws, t.id), /running/);
  updateThread(ws, t.id, { status: 'failed' });
  assert.equal(deleteThread(ws, t.id), true);
  assert.equal(readThread(ws, t.id), null);
});

test('appendThreadEvent server ts wins over caller-supplied ts', () => {
  const ws = tmpWs();
  const t = createThread(ws, { prompt: 'x', mode: 'local' });
  const ev = appendThreadEvent(ws, t.id, { type: 'x', ts: '1999-01-01T00:00:00.000Z' });
  assert.notEqual(ev.ts, '1999-01-01T00:00:00.000Z');
});

test('updateThread rejects null status', () => {
  const ws = tmpWs();
  const t = createThread(ws, { prompt: 'x', mode: 'local' });
  assert.throws(() => updateThread(ws, t.id, { status: null }), /status/);
});

test('needs_review -> done is legal (NOTHING_TO_MERGE: review concluded, nothing to land)', () => {
  const ws = tmpWs();
  const t = createThread(ws, { prompt: 'x', mode: 'worktree' });
  updateThread(ws, t.id, { status: 'queued' });
  updateThread(ws, t.id, { status: 'running' });
  updateThread(ws, t.id, { status: 'needs_review' });
  const done = updateThread(ws, t.id, { status: 'done' });
  assert.equal(done.status, 'done');
  assert.ok(done.endedAt, 'terminal status stamps endedAt');
});

test('conflict -> merged is legal (merge retried successfully after manual conflict resolution)', () => {
  const ws = tmpWs();
  const t = createThread(ws, { prompt: 'x', mode: 'worktree' });
  updateThread(ws, t.id, { status: 'queued' });
  updateThread(ws, t.id, { status: 'running' });
  updateThread(ws, t.id, { status: 'needs_review' });
  updateThread(ws, t.id, { status: 'conflict' });
  const merged = updateThread(ws, t.id, { status: 'merged' });
  assert.equal(merged.status, 'merged');
  assert.ok(merged.endedAt, 'terminal status stamps endedAt');
});

test('conflict -> done is legal (NOTHING_TO_MERGE after manual conflict resolution)', () => {
  const ws = tmpWs();
  const t = createThread(ws, { prompt: 'x', mode: 'worktree' });
  updateThread(ws, t.id, { status: 'queued' });
  updateThread(ws, t.id, { status: 'running' });
  updateThread(ws, t.id, { status: 'needs_review' });
  updateThread(ws, t.id, { status: 'conflict' });
  const done = updateThread(ws, t.id, { status: 'done' });
  assert.equal(done.status, 'done');
  assert.ok(done.endedAt, 'terminal status stamps endedAt');
});

test('listTriage returns automation threads with no readAt, newest first, excludes user and read threads', () => {
  const ws = tmpWs();
  // automation unread -> should appear in triage
  const auto = createThread(ws, { prompt: 'auto task', mode: 'local', source: 'automation' });
  // user thread -> excluded
  createThread(ws, { prompt: 'user task', mode: 'local', source: 'user' });
  // automation already read -> excluded
  const autoRead = createThread(ws, { prompt: 'auto read', mode: 'local', source: 'automation' });
  updateThread(ws, autoRead.id, { readAt: new Date().toISOString() });

  const triage = listTriage(ws);
  assert.equal(triage.length, 1);
  assert.equal(triage[0].id, auto.id);
  assert.equal(triage[0].source, 'automation');
  assert.ok(!triage[0].readAt);
});

test('listTriage returns empty array when no automation threads exist', () => {
  const ws = tmpWs();
  createThread(ws, { prompt: 'x', mode: 'local', source: 'user' });
  assert.deepEqual(listTriage(ws), []);
});

test('conflict -> conflict is a no-op patch (same-status; transition check skips equal status)', () => {
  const ws = tmpWs();
  const t = createThread(ws, { prompt: 'x', mode: 'worktree' });
  updateThread(ws, t.id, { status: 'queued' });
  updateThread(ws, t.id, { status: 'running' });
  updateThread(ws, t.id, { status: 'needs_review' });
  updateThread(ws, t.id, { status: 'conflict' });
  // Same-status patch: transition check is skipped (patch.status === existing.status).
  const same = updateThread(ws, t.id, { status: 'conflict' });
  assert.equal(same.status, 'conflict');
});

test('createThread persists parentId and defaults it null', () => {
  const ws = tmpWs();
  const parent = createThread(ws, { prompt: 'p', mode: 'local' });
  const child = createThread(ws, { prompt: 'c', mode: 'local', parentId: parent.id });
  assert.equal(child.parentId, parent.id);
  assert.equal(parent.parentId, null);
  assert.throws(() => createThread(ws, { prompt: 'c', mode: 'local', parentId: 'not-a-thread-id!' }), /parentId/);
});

test('planTasks and planStyle persist; planTasks editable only via updateThread', () => {
  const ws = tmpWs();
  const t = createThread(ws, { prompt: 'p', mode: 'local', planStyle: 'tasks' });
  assert.equal(t.planStyle, 'tasks');
  updateThread(ws, t.id, { planTasks: [{ id: 'pt-1', title: 'A', prompt: 'do A' }] });
  assert.equal(readThread(ws, t.id).planTasks[0].title, 'A');
});

test('createThread defaults planStyle to text and rejects unknown planStyle', () => {
  const ws = tmpWs();
  const t = createThread(ws, { prompt: 'p', mode: 'local' });
  assert.equal(t.planStyle, 'text');
  assert.equal(t.planTasks, null);
  assert.throws(() => createThread(ws, { prompt: 'p', mode: 'local', planStyle: 'bogus' }), /planStyle/);
});

test('awaiting_approval -> done is legal (plan decomposed into children)', () => {
  const ws = tmpWs();
  const t = createThread(ws, { prompt: 'p', mode: 'local' });
  updateThread(ws, t.id, { status: 'queued' });
  updateThread(ws, t.id, { status: 'planning' });
  updateThread(ws, t.id, { status: 'awaiting_approval' });
  const done = updateThread(ws, t.id, { status: 'done' });
  assert.ok(done.endedAt);
});

test('parseFencedTasks: valid block returns re-id-ed tasks', () => {
  const text = 'prose\n```json\n{"tasks":[{"title":"First","prompt":"do first"},{"title":"Second","prompt":"do second"}]}\n```\nok?';
  const tasks = parseFencedTasks(text);
  assert.equal(tasks.length, 2);
  assert.equal(tasks[0].id, 'pt-1');
  assert.equal(tasks[0].title, 'First');
  assert.equal(tasks[1].id, 'pt-2');
  assert.equal(tasks[1].prompt, 'do second');
});

test('parseFencedTasks: no fenced block returns null', () => {
  assert.equal(parseFencedTasks('just prose, no json'), null);
});

test('parseFencedTasks: invalid JSON returns null', () => {
  assert.equal(parseFencedTasks('```json\n{not valid}\n```'), null);
});

// Fix M-1: trailing text in fence
test('parseFencedTasks: fenced block with trailing prose after the closing brace parses successfully', () => {
  const text =
    'Here is the plan.\n```json\n' +
    '{"tasks":[{"title":"Alpha","prompt":"do alpha"},{"title":"Beta","prompt":"do beta"}]}' +
    '\nSome trailing commentary that the model appended after the JSON.\n```\nApprove?';
  const result = parseFencedTasks(text);
  assert.ok(result, 'should parse despite trailing prose');
  assert.equal(result.length, 2);
  assert.equal(result[0].title, 'Alpha');
  assert.equal(result[1].title, 'Beta');
});

// Fix M-3: fan-out cap
test('parseFencedTasks: 15-task JSON is hard-capped to 12', () => {
  const tasks15 = Array.from({ length: 15 }, (_, i) => ({ title: `Task ${i + 1}`, prompt: `do task ${i + 1}` }));
  const text = '```json\n' + JSON.stringify({ tasks: tasks15 }) + '\n```';
  const result = parseFencedTasks(text);
  assert.equal(result.length, 12, 'hard cap at 12 regardless of how many tasks the model produces');
});

test('parseFencedTasks: empty/malformed tasks entries filtered; empty result is null', () => {
  const text = '```json\n{"tasks":[{"title":"ok"},{"prompt":"  "},{"title":"good","prompt":"do good"}]}\n```';
  const tasks = parseFencedTasks(text);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].title, 'good');
  assert.equal(parseFencedTasks('```json\n{"tasks":[]}\n```'), null);
  assert.equal(parseFencedTasks('```json\n{"notTasks":1}\n```'), null);
});

test('createThread persists attemptGroup and defaults it null; not in updateThread allowedKeys', () => {
  const ws = tmpWs();
  const t = createThread(ws, { prompt: 'p', mode: 'local', attemptGroup: 'ag-testgroup123' });
  assert.equal(t.attemptGroup, 'ag-testgroup123');
  const t2 = createThread(ws, { prompt: 'p2', mode: 'local' });
  assert.equal(t2.attemptGroup, null);
});

// --- CR3: continue revives a finished thread (running is a legal target from terminal) ---

// Helper: walk a fresh thread to a given terminal status using the legal path.
function toTerminal(ws, mode, status) {
  const t = createThread(ws, { prompt: 'x', mode });
  updateThread(ws, t.id, { status: 'queued' });
  updateThread(ws, t.id, { status: 'running' });
  if (status === 'failed' || status === 'stopped') {
    updateThread(ws, t.id, { status }); // running -> failed/stopped both legal
  } else {
    updateThread(ws, t.id, { status: 'needs_review' });
    updateThread(ws, t.id, { status }); // needs_review -> merged/done
  }
  return t;
}

test('CR3: merged -> running is legal (continue revives a finished thread)', () => {
  const ws = tmpWs();
  const t = toTerminal(ws, 'worktree', 'merged');
  const revived = updateThread(ws, t.id, { status: 'running' });
  assert.equal(revived.status, 'running');
});

test('CR3: done -> running is legal (continue revives a finished thread)', () => {
  const ws = tmpWs();
  const t = toTerminal(ws, 'local', 'done');
  const revived = updateThread(ws, t.id, { status: 'running' });
  assert.equal(revived.status, 'running');
});

test('CR3: stopped -> running is legal (continue revives a finished thread)', () => {
  const ws = tmpWs();
  const t = toTerminal(ws, 'local', 'stopped');
  const revived = updateThread(ws, t.id, { status: 'running' });
  assert.equal(revived.status, 'running');
});

test('CR3: failed -> running is legal (continue revives a finished thread)', () => {
  const ws = tmpWs();
  const t = toTerminal(ws, 'local', 'failed');
  const revived = updateThread(ws, t.id, { status: 'running' });
  assert.equal(revived.status, 'running');
});

// --- CR3: buildTranscript ---

test('CR3: buildTranscript returns prompt + 2 assistant_messages + 1 steer as 4 ordered entries', () => {
  const ws = tmpWs();
  const t = createThread(ws, { prompt: 'Build me a thing', mode: 'local' });
  appendThreadEvent(ws, t.id, { type: 'assistant_message', text: 'first reply' });
  appendThreadEvent(ws, t.id, { type: 'steer', text: 'also do X' });
  appendThreadEvent(ws, t.id, { type: 'assistant_message', text: 'second reply' });
  const transcript = buildTranscript(ws, t.id);
  assert.deepEqual(transcript, [
    { role: 'user', content: 'Build me a thing' },
    { role: 'assistant', content: 'first reply' },
    { role: 'user', content: 'also do X' },
    { role: 'assistant', content: 'second reply' },
  ]);
});

test('CR3: buildTranscript maps plan_rejected feedback to a user turn', () => {
  const ws = tmpWs();
  const t = createThread(ws, { prompt: 'plan it', mode: 'local' });
  appendThreadEvent(ws, t.id, { type: 'plan_proposed', planText: 'step 1' });
  appendThreadEvent(ws, t.id, { type: 'plan_rejected', feedback: 'make it simpler' });
  const transcript = buildTranscript(ws, t.id);
  assert.deepEqual(transcript, [
    { role: 'user', content: 'plan it' },
    { role: 'user', content: 'make it simpler' },
  ]);
});

test('CR3: buildTranscript skips events without text and empty strings; preserves order', () => {
  const ws = tmpWs();
  const t = createThread(ws, { prompt: 'go', mode: 'local' });
  appendThreadEvent(ws, t.id, { type: 'step_start', tool: 'bash' }); // no text -> skipped
  appendThreadEvent(ws, t.id, { type: 'assistant_message', text: 'real text' });
  appendThreadEvent(ws, t.id, { type: 'assistant_message', text: '' }); // empty -> skipped
  appendThreadEvent(ws, t.id, { type: 'steer', text: '   ' }); // whitespace-only -> skipped
  appendThreadEvent(ws, t.id, { type: 'status_changed', status: 'done' }); // no text -> skipped
  const transcript = buildTranscript(ws, t.id);
  assert.deepEqual(transcript, [
    { role: 'user', content: 'go' },
    { role: 'assistant', content: 'real text' },
  ]);
});

test('CR3: buildTranscript returns [] when the thread is missing', () => {
  const ws = tmpWs();
  assert.deepEqual(buildTranscript(ws, 'th-nope-nope'), []);
});

test('createThread initializes cost null and updateThread accepts a cost patch', () => {
  const ws = tmpWs();
  const t = createThread(ws, { prompt: 'do a thing', mode: 'local' });
  assert.equal(t.cost, null);
  const updated = updateThread(ws, t.id, {
    cost: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, totalUsd: 0.001, turns: 1 },
  });
  assert.equal(updated.cost.totalTokens, 15);
});

test('createThread initializes costLogged null and updateThread accepts a costLogged patch', () => {
  const ws = tmpWs();
  const t = createThread(ws, { prompt: 'do a thing', mode: 'local' });
  assert.equal(t.costLogged, null);
  const updated = updateThread(ws, t.id, {
    costLogged: { input: 10, output: 5, totalUsd: 0.001 },
  });
  assert.equal(updated.costLogged.totalUsd, 0.001);
});
