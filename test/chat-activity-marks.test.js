/**
 * Unread and error marks survive a dashboard restart
 * (docs/plans/2026-11-06-chat-nav-findability.md AC14).
 *
 * The store (lib/chat-activity-store.js) keeps ONLY unread and error rows, writes
 * them debounced, and is read back at boot into BOTH holders: the General lanes
 * (MainChatPool, through to the ChatSessionManager a runtime builds) and the
 * workspace agent chats (WorkspaceAgentManager). A mark whose chat is gone is
 * dropped, and a restored mark clears the ordinary way when the chat is read.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  marksFromSnapshot, loadChatActivityMarks, createChatActivityPersister,
} from '../scripts/dashboard/server/lib/chat-activity-store.js';
import { computeChatActivity } from '../scripts/dashboard/server/lib/chat-activity.js';
import * as chatStore from '../scripts/dashboard/server/lib/chat-store.js';
import { createAgentChat, deleteAgentChat } from '../scripts/dashboard/server/lib/agent-store.js';
import { MainChatPool } from '../scripts/dashboard/server/lib/main-chat-pool.js';
import { workspace } from './fixtures/chat-kinds-env.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

const row = (workspaceId, chatId, state, extra = {}) => ({
  workspaceId, chatId, state, startedAt: state === 'running' ? 1 : null, lastAction: null,
  harness: 'pi', title: null, errorText: state === 'error' ? 'boom' : null, ...extra,
});

// --- the store ------------------------------------------------------------

test('marksFromSnapshot keeps unread and error only, from both holders', () => {
  const snap = computeChatActivity([
    [row('ws1', 'c1', 'unread'), row('ws1', 'c2', 'running'), row('ws1', 'c3', 'queued')],
    [row('general', 'g1', 'error'), row('general', 'g2', 'idle')],
  ]);
  const doc = marksFromSnapshot(snap);
  assert.equal(doc.v, 1);
  assert.deepEqual(doc.marks.map((m) => `${m.workspaceId}/${m.chatId}:${m.state}`).sort(), ['general/g1:error', 'ws1/c1:unread']);
  assert.equal(doc.marks.find((m) => m.chatId === 'g1').errorText, 'boom');
});

test('load: a missing file is no marks; a corrupt file or a bad entry THROWS naming the file', async () => {
  const dir = tmp('marks-load-');
  const file = path.join(dir, '.chat-activity.json');
  assert.deepEqual(await loadChatActivityMarks(file), []);
  fs.writeFileSync(file, '{not json');
  await assert.rejects(loadChatActivityMarks(file), (err) => err.message.includes(file) && /corrupt/.test(err.message));
  fs.writeFileSync(file, JSON.stringify({ v: 1, marks: [{ workspaceId: 'ws1', chatId: 'c1', state: 'running' }] }));
  await assert.rejects(loadChatActivityMarks(file), /corrupt/);
  fs.writeFileSync(file, JSON.stringify({ v: 1, marks: [{ workspaceId: 'ws1', chatId: 'c1', state: 'unread', errorText: null, harness: 'pi', title: null }] }));
  const marks = await loadChatActivityMarks(file);
  assert.deepEqual(marks.map((m) => [m.workspaceId, m.chatId, m.state]), [['ws1', 'c1', 'unread']]);
});

test('persister: many changes inside the window are ONE write, and an unchanged set writes nothing', async () => {
  const dir = tmp('marks-persist-');
  const file = path.join(dir, '.chat-activity.json');
  let rows = [row('ws1', 'c1', 'unread')];
  let writes = 0;
  let wrote = () => {};
  const persister = createChatActivityPersister({
    file, debounceMs: 30, snapshot: () => computeChatActivity([rows]), onWrite: () => { writes++; wrote(); },
  });
  // The persister's debounce timer is unref()'d, so while this test awaits it nothing else keeps
  // the event loop alive (Linux node:test fails the run with "event loop already resolved").
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const firstWrite = new Promise((r) => { wrote = r; });
    for (let i = 0; i < 5; i++) persister.schedule();
    assert.equal(fs.existsSync(file), false, 'nothing is written before the window ends');
    await firstWrite;
    await sleep(60); // any second timer the burst might have armed would fire in here
    assert.equal(writes, 1);
    assert.deepEqual((await loadChatActivityMarks(file)).map((m) => m.chatId), ['c1']);
    await persister.flush();
    assert.equal(writes, 1, 'same marks: no second write');
    rows = [row('ws1', 'c1', 'running')]; // the chat ran again: no longer unread
    persister.schedule();
    await persister.flush();
    assert.equal(writes, 2);
    assert.deepEqual(await loadChatActivityMarks(file), []);
  } finally {
    clearInterval(keepAlive);
  }
});

// --- restore into the workspace holder ------------------------------------

test('workspace: a restored mark shows, a gone chat or workspace is dropped, General rows are left alone, read clears it', async () => {
  const w = workspace();
  const kept = createAgentChat(w.dir, { backend: 'pi' });
  const gone = createAgentChat(w.dir, { backend: 'claude-code' });
  deleteAgentChat(w.dir, gone.id);
  const restored = w.mgr.restoreActivityMarks([
    row('ws1', kept.id, 'unread'),
    row('ws1', gone.id, 'error'),
    row('ws-missing', 'c9', 'unread'),
    row('general', 'g1', 'unread'),
  ]);
  assert.equal(restored, 1);
  const rows = [...w.mgr.activityRows()];
  assert.deepEqual(rows.map((r) => `${r.workspaceId}/${r.chatId}:${r.state}`), [`ws1/${kept.id}:unread`]);
  let changes = 0;
  w.mgr.events.on('change', () => changes++);
  w.mgr.markRead('ws1', kept.id);
  assert.equal([...w.mgr.activityRows()].length, 0);
  assert.equal(changes, 1);
});

test('workspace: a restored ERROR keeps its text', () => {
  const w = workspace();
  const c = createAgentChat(w.dir, { backend: 'pi' });
  w.mgr.restoreActivityMarks([row('ws1', c.id, 'error', { errorText: 'bridge timed out' })]);
  const [r] = [...w.mgr.activityRows()];
  assert.deepEqual([r.state, r.errorText, r.harness], ['error', 'bridge timed out', 'pi']);
});

// --- restore into the General holder --------------------------------------

function tempRoot() {
  const root = tmp('marks-general-');
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify({ chat_backend: 'pi', chat_inactivity_timeout_minutes: 0 }));
  return root;
}

function makePool(root) {
  return new MainChatPool(root, {
    managerOptions: {
      bootstrap: async () => ({ session: { subscribe: () => () => {}, getSessionStats: () => ({ cost: 0 }) } }),
      disposeSession: async () => {},
    },
    reflect: null,
  });
}

test('general: a restored mark shows; a deleted chat and a workspace row are dropped', () => {
  const root = tempRoot();
  const a = chatStore.createChat(root, { backend: 'pi' });
  const pool = makePool(root);
  assert.equal(pool.restoreActivityMarks([row('general', a.id, 'unread'), row('general', 'chat-gone-1', 'error'), row('general', 'chat-1762400000000-gone9x', 'error'), row('ws1', 'c1', 'unread')]), 1);
  assert.deepEqual([...pool.getLaneActivityRows()].map((r) => `${r.chatId}:${r.state}`), [`${a.id}:unread`]);
});

test('general: opening the chat (a viewer arrives) clears a RESTORED mark through the ordinary read', () => {
  const root = tempRoot();
  const a = chatStore.createChat(root, { backend: 'pi' });
  const pool = makePool(root);
  pool.restoreActivityMarks([row('general', a.id, 'unread')]);
  const seen = [];
  pool.onLaneActivity((r) => seen.push(r.state));
  // What routes/realtime/chat.js does when a socket opens on the chat.
  pool.runtime(a.id);
  pool.setViewers(a.id, 1);
  assert.deepEqual([...pool.getLaneActivityRows()], [], 'the mark is gone');
  assert.deepEqual(seen, ['idle']);
});

test('general: a runtime built with NOBODY watching keeps the restored mark until someone looks', () => {
  const root = tempRoot();
  const a = chatStore.createChat(root, { backend: 'claude-code' });
  const pool = makePool(root);
  pool.restoreActivityMarks([row('general', a.id, 'error', { harness: 'claude-code' })]);
  pool.runtime(a.id);
  assert.equal([...pool.getLaneActivityRows()].length, 1);
  pool.setViewers(a.id, 1);
  assert.equal([...pool.getLaneActivityRows()].length, 0);
});

// Review finding M6 (2026-11-06): a workspace whose folder is unreachable at boot
// (an unmounted share) must not lose its marks for good -- they are HELD and
// rewritten into the file until a later boot can restore them.
test('heldMarks: a mark is held only when its workspace exists but its folder cannot be reached', async () => {
  const { heldMarks } = await import('../scripts/dashboard/server/lib/chat-activity-store.js');
  const here = tmp('marks-held-');
  const wsManager = { get: (id) => ({ up: { directory: here }, down: { directory: path.join(here, 'missing') } })[id] ?? null };
  const marks = [
    { workspaceId: 'up', chatId: 'a', state: 'unread', errorText: null, harness: 'pi', title: null },
    { workspaceId: 'down', chatId: 'b', state: 'unread', errorText: null, harness: 'pi', title: null },
    { workspaceId: 'gone', chatId: 'c', state: 'error', errorText: 'x', harness: 'pi', title: null },
    { workspaceId: 'general', chatId: 'g', state: 'unread', errorText: null, harness: 'pi', title: null },
  ];
  assert.deepEqual((await heldMarks(marks, { wsManager })).map((m) => m.chatId), ['b']);
});

test('persister: held marks are written with the live ones (the live row wins on the same chat)', async () => {
  const dir = tmp('marks-held-write-');
  const file = path.join(dir, '.chat-activity.json');
  const held = [
    { workspaceId: 'down', chatId: 'b', state: 'unread', errorText: null, harness: 'pi', title: null },
    { workspaceId: 'ws1', chatId: 'c1', state: 'error', errorText: 'old', harness: 'pi', title: null },
  ];
  const persister = createChatActivityPersister({ file, snapshot: () => computeChatActivity([[row('ws1', 'c1', 'unread')]]), held, debounceMs: 5 });
  await persister.flush();
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(doc.marks.map((m) => `${m.workspaceId}/${m.chatId}:${m.state}`), ['down/b:unread', 'ws1/c1:unread']);
});
