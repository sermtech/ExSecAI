import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  createAgentChat, readAgentChat, listAgentChats, updateAgentChat,
  appendAgentEvent, readAgentEvents, buildAgentTranscript,
  rewindAgentChat, undoAgentRewind, forkAgentChat, deleteAgentChat,
} from '../scripts/dashboard/server/lib/agent-store.js';

function tmpWs() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ag-store-'));
}

test('createAgentChat writes chat.json with an ac- id and defaults', () => {
  const ws = tmpWs();
  const c = createAgentChat(ws, { title: 'Planning', backend: 'pi', model: 'm1', contextLevel: 'full' });
  assert.match(c.id, /^ac-[a-z0-9]+-[a-z0-9]+$/);
  assert.equal(c.title, 'Planning');
  assert.equal(c.backend, 'pi');
  assert.equal(c.model, 'm1');
  assert.equal(c.contextLevel, 'full');
  assert.ok(c.createdAt);
  assert.ok(c.updatedAt);
  const onDisk = JSON.parse(fs.readFileSync(
    path.join(ws, '.exsecai', 'agent', c.id, 'chat.json'), 'utf8'));
  assert.equal(onDisk.id, c.id);
  assert.equal(onDisk.backend, 'pi');
});

test('readAgentChat returns the record; missing returns null', () => {
  const ws = tmpWs();
  const c = createAgentChat(ws, { backend: 'pi' });
  assert.equal(readAgentChat(ws, c.id).id, c.id);
  assert.equal(readAgentChat(ws, 'ac-nope-nope'), null);
});

test('updateAgentChat patches fields and bumps updatedAt', async () => {
  const ws = tmpWs();
  const c = createAgentChat(ws, { backend: 'pi', title: 'old' });
  await new Promise(r => setTimeout(r, 5));
  const next = updateAgentChat(ws, c.id, { title: 'new', model: 'm2' });
  assert.equal(next.title, 'new');
  assert.equal(next.model, 'm2');
  assert.notEqual(next.updatedAt, c.updatedAt);
});

test('appendAgentEvent + readAgentEvents round-trip with ts', () => {
  const ws = tmpWs();
  const c = createAgentChat(ws, { backend: 'pi' });
  appendAgentEvent(ws, c.id, { type: 'user_message', text: 'hi' });
  appendAgentEvent(ws, c.id, { type: 'assistant_message', text: 'hello' });
  const events = readAgentEvents(ws, c.id);
  assert.equal(events.length, 2);
  assert.equal(events[0].type, 'user_message');
  assert.equal(events[0].text, 'hi');
  assert.ok(events[0].ts, 'event is timestamped');
  assert.equal(events[1].type, 'assistant_message');
});

test('buildAgentTranscript maps user/assistant (carrying ids) and ignores tool/status lines', () => {
  const ws = tmpWs();
  const c = createAgentChat(ws, { backend: 'pi' });
  appendAgentEvent(ws, c.id, { type: 'user_message', text: 'Q1' });
  appendAgentEvent(ws, c.id, { type: 'tool', tool: 'bash', stepId: 's-0' });
  appendAgentEvent(ws, c.id, { type: 'status', status: 'running' });
  appendAgentEvent(ws, c.id, { type: 'assistant_message', text: 'A1' });
  appendAgentEvent(ws, c.id, { type: 'user_message', text: 'Q2' });
  appendAgentEvent(ws, c.id, { type: 'assistant_message', text: 'A2' });
  const transcript = buildAgentTranscript(ws, c.id);
  assert.deepEqual(transcript.map(({ role, content }) => ({ role, content })), [
    { role: 'user', content: 'Q1' },
    { role: 'assistant', content: 'A1' },
    { role: 'user', content: 'Q2' },
    { role: 'assistant', content: 'A2' },
  ]);
  // Each message now carries a stable id (matching the on-disk event id) so the
  // client stops inventing unstable ones and rewind can target a real message.
  const onDisk = readAgentEvents(ws, c.id).filter(e => e.type === 'user_message' || e.type === 'assistant_message');
  assert.deepEqual(transcript.map(m => m.id), onDisk.map(e => e.id));
  assert.ok(transcript.every(m => typeof m.id === 'string' && m.id.length > 0));
});

test('appendAgentEvent stamps a stable id on user/assistant messages and honors a provided id', () => {
  const ws = tmpWs();
  const c = createAgentChat(ws, { backend: 'pi' });
  const u = appendAgentEvent(ws, c.id, { type: 'user_message', text: 'hi' });
  assert.ok(typeof u.id === 'string' && u.id.length > 0, 'generated id');
  const provided = appendAgentEvent(ws, c.id, { type: 'assistant_message', text: 'yo', id: 'fixed-id-1' });
  assert.equal(provided.id, 'fixed-id-1', 'honors a caller-provided id');
});

test('rewindAgentChat keeps events strictly before the target IN PLACE; undo restores them all', () => {
  const ws = tmpWs();
  const c = createAgentChat(ws, { backend: 'pi' });
  appendAgentEvent(ws, c.id, { type: 'user_message', text: 'Q1' });
  appendAgentEvent(ws, c.id, { type: 'assistant_message', text: 'A1' });
  const u2 = appendAgentEvent(ws, c.id, { type: 'user_message', text: 'Q2' });
  appendAgentEvent(ws, c.id, { type: 'tool', phase: 'start', stepId: 's-1', tool: 'bash' });
  appendAgentEvent(ws, c.id, { type: 'assistant_message', text: 'A2' });
  const original = readAgentEvents(ws, c.id);

  const result = rewindAgentChat(ws, c.id, u2.id);
  assert.equal(result.current.id, c.id);
  assert.equal(result.rewoundPrompt, 'Q2', 'the rewound prompt is returned for the composer');
  assert.equal('snapshot' in result, false);
  assert.deepEqual(listAgentChats(ws).map(x => x.id), [c.id], 'no copy of the chat is made');

  // The truncated chat keeps only what came strictly BEFORE the target prompt.
  assert.deepEqual(readAgentEvents(ws, c.id), original.slice(0, 2));

  // Undo puts back every removed event verbatim, the interleaved tool line included.
  undoAgentRewind(ws, c.id);
  assert.deepEqual(readAgentEvents(ws, c.id), original);
  assert.throws(() => undoAgentRewind(ws, c.id), /nothing to undo/i);
});

test('undoAgentRewind is refused once an event was added after the rewind', () => {
  const ws = tmpWs();
  const c = createAgentChat(ws, { backend: 'pi' });
  const u1 = appendAgentEvent(ws, c.id, { type: 'user_message', text: 'Q1' });
  appendAgentEvent(ws, c.id, { type: 'assistant_message', text: 'A1' });
  rewindAgentChat(ws, c.id, u1.id);
  appendAgentEvent(ws, c.id, { type: 'user_message', text: 'Q1 edited' });
  assert.throws(() => undoAgentRewind(ws, c.id), /added to the chat since/);
  assert.equal(readAgentEvents(ws, c.id).length, 1, 'nothing changed');
});

test('two agent-chat rewinds in a row are undone together by one undo', () => {
  const ws = tmpWs();
  const c = createAgentChat(ws, { backend: 'pi' });
  const u1 = appendAgentEvent(ws, c.id, { type: 'user_message', text: 'Q1' });
  appendAgentEvent(ws, c.id, { type: 'assistant_message', text: 'A1' });
  const u2 = appendAgentEvent(ws, c.id, { type: 'user_message', text: 'Q2' });
  appendAgentEvent(ws, c.id, { type: 'assistant_message', text: 'A2' });
  const original = readAgentEvents(ws, c.id);
  rewindAgentChat(ws, c.id, u2.id);
  rewindAgentChat(ws, c.id, u1.id);
  undoAgentRewind(ws, c.id);
  assert.deepEqual(readAgentEvents(ws, c.id), original);
});

test('rewindAgentChat rewrites events.jsonl to valid one-object-per-line JSONL', () => {
  const ws = tmpWs();
  const c = createAgentChat(ws, { backend: 'pi' });
  appendAgentEvent(ws, c.id, { type: 'user_message', text: 'Q1' });
  appendAgentEvent(ws, c.id, { type: 'assistant_message', text: 'A1' });
  const u2 = appendAgentEvent(ws, c.id, { type: 'user_message', text: 'Q2' });
  rewindAgentChat(ws, c.id, u2.id);
  const raw = fs.readFileSync(path.join(ws, '.exsecai', 'agent', c.id, 'events.jsonl'), 'utf8');
  const lines = raw.split('\n').filter(Boolean);
  assert.equal(lines.length, 2);
  for (const line of lines) assert.doesNotThrow(() => JSON.parse(line));
});

test('rewindAgentChat rejects a non-user target', () => {
  const ws = tmpWs();
  const c = createAgentChat(ws, { backend: 'pi' });
  appendAgentEvent(ws, c.id, { type: 'user_message', text: 'Q1' });
  const a1 = appendAgentEvent(ws, c.id, { type: 'assistant_message', text: 'A1' });
  assert.throws(() => rewindAgentChat(ws, c.id, a1.id), /user message/);
});

test('rewindAgentChat rejects an unknown message id', () => {
  const ws = tmpWs();
  const c = createAgentChat(ws, { backend: 'pi' });
  appendAgentEvent(ws, c.id, { type: 'user_message', text: 'Q1' });
  assert.throws(() => rewindAgentChat(ws, c.id, 'nope-nope'), /not found/);
});

test('forkAgentChat creates a chat with events up to AND including the target', () => {
  const ws = tmpWs();
  const c = createAgentChat(ws, { backend: 'pi' });
  appendAgentEvent(ws, c.id, { type: 'user_message', text: 'Q1' });
  const a1 = appendAgentEvent(ws, c.id, { type: 'assistant_message', text: 'A1' });
  appendAgentEvent(ws, c.id, { type: 'user_message', text: 'Q2' });
  const fork = forkAgentChat(ws, c.id, a1.id);
  assert.notEqual(fork.id, c.id);
  assert.deepEqual(buildAgentTranscript(ws, fork.id).map(m => ({ role: m.role, content: m.content })), [
    { role: 'user', content: 'Q1' },
    { role: 'assistant', content: 'A1' },
  ]);
  // Original is untouched.
  assert.equal(readAgentEvents(ws, c.id).length, 3);
});

test('a fork of a never-renamed agent chat says "New chat", never the stored default "Agent chat" (chat UX F)', () => {
  const ws = tmpWs();
  const c = createAgentChat(ws, { backend: 'pi' });
  const u1 = appendAgentEvent(ws, c.id, { type: 'user_message', text: 'Q1' });
  assert.equal(forkAgentChat(ws, c.id, u1.id).title, 'Fork of New chat');
  const named = createAgentChat(ws, { title: 'Trip plan', backend: 'pi' });
  const u2 = appendAgentEvent(ws, named.id, { type: 'user_message', text: 'Q1' });
  assert.equal(forkAgentChat(ws, named.id, u2.id).title, 'Fork of Trip plan');
});

test('forkAgentChat at a user message copies that exchange, its reply and tool lines included', () => {
  const ws = tmpWs();
  const c = createAgentChat(ws, { backend: 'pi' });
  const u1 = appendAgentEvent(ws, c.id, { type: 'user_message', text: 'Q1' });
  appendAgentEvent(ws, c.id, { type: 'tool', phase: 'start', stepId: 's-1', tool: 'bash' });
  appendAgentEvent(ws, c.id, { type: 'assistant_message', text: 'A1' });
  appendAgentEvent(ws, c.id, { type: 'user_message', text: 'Q2' });
  const fork = forkAgentChat(ws, c.id, u1.id);
  assert.deepEqual(readAgentEvents(ws, fork.id).map(e => e.type), ['user_message', 'tool', 'assistant_message']);
});

test('buildAgentTranscript returns [] for missing chat', () => {
  const ws = tmpWs();
  assert.deepEqual(buildAgentTranscript(ws, 'ac-nope-nope'), []);
});

test('listAgentChats returns most-recent first', async () => {
  const ws = tmpWs();
  createAgentChat(ws, { backend: 'pi', title: 'a' });
  await new Promise(r => setTimeout(r, 5));
  const b = createAgentChat(ws, { backend: 'pi', title: 'b' });
  const all = listAgentChats(ws);
  assert.equal(all.length, 2);
  assert.equal(all[0].id, b.id, 'most recently created chat is first');
});

test('listAgentChats returns [] when no chats exist', () => {
  const ws = tmpWs();
  assert.deepEqual(listAgentChats(ws), []);
});

// --- Phase 3: chat CRUD for the workspace agent -----------------------------
// The store already had updateAgentChat with no WS caller; these cover the
// fields and the delete that the history panel's row actions need.

test('createAgentChat defaults pinned and archived to false', () => {
  const ws = tmpWs();
  const c = createAgentChat(ws, { backend: 'pi' });
  assert.equal(c.pinned, false);
  assert.equal(c.archived, false);
});

test('updateAgentChat can set pinned and archived', () => {
  const ws = tmpWs();
  const c = createAgentChat(ws, { backend: 'pi' });
  const pinned = updateAgentChat(ws, c.id, { pinned: true });
  assert.equal(pinned.pinned, true);
  assert.equal(pinned.archived, false);
  const archived = updateAgentChat(ws, c.id, { archived: true });
  assert.equal(archived.archived, true);
  assert.equal(archived.pinned, true, 'a later patch must not clear an earlier one');
});

test('updateAgentChat ignores keys outside the allow-list', () => {
  const ws = tmpWs();
  const c = createAgentChat(ws, { backend: 'pi' });
  const next = updateAgentChat(ws, c.id, { id: 'hacked', createdAt: 'nope', pinned: true });
  assert.equal(next.id, c.id);
  assert.equal(next.createdAt, c.createdAt);
  assert.equal(next.pinned, true);
});

test('listAgentChats surfaces pinned/archived and floats pinned to the top', () => {
  const ws = tmpWs();
  const a = createAgentChat(ws, { title: 'older', backend: 'pi' });
  // Two creates can land in the same millisecond, and then "newest" is a tie
  // whose order is arbitrary -- it failed once in a full-suite run (2026-10-09).
  // Wait for the clock to tick so the order under test is real.
  const t0 = Date.now();
  while (Date.now() === t0) { /* spin to the next millisecond */ }
  const b = createAgentChat(ws, { title: 'newer', backend: 'pi' });
  // Newest-first by default.
  assert.deepEqual(listAgentChats(ws).map(c => c.title), ['newer', 'older']);
  updateAgentChat(ws, a.id, { pinned: true });
  const listed = listAgentChats(ws);
  assert.deepEqual(listed.map(c => c.title), ['older', 'newer']);
  assert.equal(listed[0].pinned, true);
  assert.equal(listed[1].archived, false);
  assert.ok(b);
});

test('deleteAgentChat removes the whole chat directory', () => {
  const ws = tmpWs();
  const c = createAgentChat(ws, { backend: 'pi' });
  appendAgentEvent(ws, c.id, { type: 'user_message', text: 'hi' });
  const dir = path.join(ws, '.exsecai', 'agent', c.id);
  assert.ok(fs.existsSync(dir));
  assert.equal(deleteAgentChat(ws, c.id), true);
  assert.equal(fs.existsSync(dir), false, 'events.jsonl must go with it, not be orphaned');
  assert.equal(readAgentChat(ws, c.id), null);
  assert.deepEqual(listAgentChats(ws), []);
});

test('deleteAgentChat returns false for an unknown id rather than throwing', () => {
  const ws = tmpWs();
  assert.equal(deleteAgentChat(ws, 'ac-nope-nope'), false);
});

test('deleteAgentChat refuses an id that is not a chat id', () => {
  const ws = tmpWs();
  // The id becomes a PATH segment, so a traversing one must never be joined.
  assert.throws(() => deleteAgentChat(ws, '../../etc'), /invalid chat id/i);
});

// updatedAt is the chat's LAST ACTIVITY: a user or assistant message bumps it, so
// the navigator's ages, the Active group and Ctrl+K recency reflect conversation,
// not only renames/pins. Tool events do not (they would rewrite chat.json on every
// streaming step). Incident 2026-10-01: a chat talked to all day read "1d".
test('appendAgentEvent: a user/assistant message bumps updatedAt; a tool event does not', async () => {
  const ws = tmpWs();
  const chat = createAgentChat(ws, { backend: 'pi' });
  const t0 = readAgentChat(ws, chat.id).updatedAt;
  await new Promise((r) => setTimeout(r, 15));
  appendAgentEvent(ws, chat.id, { type: 'tool', phase: 'start', stepId: 's1', tool: 'bash' });
  assert.strictEqual(readAgentChat(ws, chat.id).updatedAt, t0, 'a tool event leaves updatedAt alone');
  appendAgentEvent(ws, chat.id, { type: 'user_message', text: 'hi' });
  const t1 = readAgentChat(ws, chat.id).updatedAt;
  assert.ok(t1 > t0, `user_message bumped updatedAt (${t0} -> ${t1})`);
  await new Promise((r) => setTimeout(r, 15));
  const am = appendAgentEvent(ws, chat.id, { type: 'assistant_message', text: 'hello' });
  assert.strictEqual(readAgentChat(ws, chat.id).updatedAt, am.ts, 'assistant_message sets updatedAt to its own ts');
});
