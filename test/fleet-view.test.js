/**
 * lib/fleet-view.js -- the General Manager's rows (plan
 * docs/plans/2026-10-21-general-manager.md, step A2). Pure over fake kind adapters:
 * the adapters' own behaviour is test/chat-kinds.test.js's; here every tail read is
 * recorded so "bounded reads" is an assertion, not a hope.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  fleetRows, FLEET_ROW_CAP, RESTART_UNKNOWN_MS, NEEDS_YOU_IDLE_MS, TAIL_CHARS,
} from '../scripts/dashboard/server/lib/fleet-view.js';
import { RECENT_ACTIVE_WINDOW_MS } from '../scripts/core/chat-activity-window.js';

const NOW = Date.parse('2026-10-21T15:00:00Z');
const BOOTED = NOW - 60 * 60 * 1000; // an hour ago: state is known
const MIN = 60 * 1000;
const iso = (msAgo) => new Date(NOW - msAgo).toISOString();

/**
 * Fake adapters. `chats` per kind: [{ projectId, projectName, id, ago, said?, ... }].
 * `said` is the transcript a tail reads from.
 */
function fakeKinds(spec, { errors = {} } = {}) {
  const reads = [];
  const kinds = {};
  for (const [kind, chats] of Object.entries(spec)) {
    kinds[kind] = {
      async list() {
        const byProject = new Map();
        for (const c of chats) {
          if (!byProject.has(c.projectId)) {
            byProject.set(c.projectId, { id: c.projectId, name: c.projectName, kind, chats: [], ...(errors[c.projectId] ? { error: errors[c.projectId] } : {}) });
          }
          byProject.get(c.projectId).chats.push({
            id: c.id, title: c.title ?? null, preview: c.preview ?? null, backend: c.backend ?? 'pi', model: c.model ?? null,
            updatedAt: iso(c.ago), archived: !!c.archived, messageCount: (c.said || []).length, costUsd: null,
          });
        }
        return [...byProject.values()];
      },
      tail(ref, opts) {
        reads.push({ key: `${ref.projectId}/${ref.chatId}`, ...opts });
        const c = chats.find((x) => x.projectId === ref.projectId && x.id === ref.chatId);
        const said = (c.said || []).map(([role, content]) => ({ id: null, role, content }));
        return { omitted: 0, messages: said.slice(-opts.last) };
      },
    };
  }
  return { kinds, reads };
}

const base = (kinds, extra = {}) => ({
  kinds, activity: { chats: {} }, costTotals: new Map(), now: NOW, bootedAt: BOOTED, ...extra,
});

const ASKS = [['user', 'do it'], ['assistant', 'Done. Shall I also deploy?  ']];
const TELLS = [['user', 'do it'], ['assistant', 'Done.']];

test('active = running, or updatedAt within the shared 4 h window; archived chats are never rows', async () => {
  const { kinds } = fakeKinds({
    general: [
      { projectId: 'general', projectName: 'General', id: 'recent', ago: RECENT_ACTIVE_WINDOW_MS - MIN },
      { projectId: 'general', projectName: 'General', id: 'old', ago: RECENT_ACTIVE_WINDOW_MS + MIN },
      { projectId: 'general', projectName: 'General', id: 'old-running', ago: RECENT_ACTIVE_WINDOW_MS + MIN },
      { projectId: 'general', projectName: 'General', id: 'archived', ago: MIN, archived: true },
    ],
  });
  const activity = { chats: { 'general/old-running': { state: 'running', startedAt: NOW - MIN, lastAction: 'Bash ls', errorText: null } } };
  const active = await fleetRows(base(kinds, { activity }));
  assert.deepEqual(active.rows.map((r) => r.chatId).sort(), ['old-running', 'recent']);
  const running = active.rows.find((r) => r.chatId === 'old-running');
  assert.deepEqual([running.state, running.lastAction, running.active], ['running', 'Bash ls', true]);
  const all = await fleetRows(base(kinds, { activity, scope: 'all' }));
  assert.deepEqual(all.rows.map((r) => r.chatId).sort(), ['old', 'old-running', 'recent']);
  assert.equal(all.rows.find((r) => r.chatId === 'old').active, false);
});

test('needsYou: assistant spoke last, ends with "?", nothing running, quiet for over 10 min -- each condition matters', async () => {
  const { kinds } = fakeKinds({
    workspace: [
      { projectId: 'ws1', projectName: 'FinanceOS', id: 'asks', ago: NEEDS_YOU_IDLE_MS + MIN, said: ASKS },
      { projectId: 'ws1', projectName: 'FinanceOS', id: 'asks-fresh', ago: NEEDS_YOU_IDLE_MS - MIN, said: ASKS },
      { projectId: 'ws1', projectName: 'FinanceOS', id: 'tells', ago: NEEDS_YOU_IDLE_MS + MIN, said: TELLS },
      { projectId: 'ws1', projectName: 'FinanceOS', id: 'user-asked', ago: NEEDS_YOU_IDLE_MS + MIN, said: [['user', 'why?']] },
      { projectId: 'ws1', projectName: 'FinanceOS', id: 'asks-queued', ago: NEEDS_YOU_IDLE_MS + MIN, said: ASKS },
    ],
  });
  const activity = { chats: { 'ws1/asks-queued': { state: 'queued', startedAt: null, lastAction: null, errorText: null } } };
  const view = await fleetRows(base(kinds, { activity }));
  const needs = Object.fromEntries(view.rows.map((r) => [r.chatId, r.needsYou]));
  assert.deepEqual(needs, { asks: true, 'asks-fresh': false, tells: false, 'user-asked': false, 'asks-queued': false });
  assert.equal(view.rows[0].chatId, 'asks', 'needsYou sorts first');
});

test('needsYou is judged for ACTIVE chats only, so scope=all does not read every old chat', async () => {
  const chats = [];
  for (let i = 0; i < 30; i++) chats.push({ projectId: 'general', projectName: 'General', id: `old${i}`, ago: RECENT_ACTIVE_WINDOW_MS + (i + 1) * MIN, said: ASKS });
  chats.push({ projectId: 'general', projectName: 'General', id: 'new', ago: NEEDS_YOU_IDLE_MS + MIN, said: ASKS });
  const { kinds, reads } = fakeKinds({ general: chats });
  const view = await fleetRows(base(kinds, { scope: 'all', tail: 0 }));
  assert.deepEqual(reads.map((r) => r.key), ['general/new'], 'tail=0 reads only what needsYou needs');
  assert.equal(view.rows.filter((r) => r.needsYou).length, 1);
  assert.ok(view.rows.every((r) => Array.isArray(r.tail) && r.tail.length === 0));
});

test('restart under 5 min: rows with no live activity read "unknown"; a running chat stays running', async () => {
  const { kinds } = fakeKinds({
    general: [
      { projectId: 'general', projectName: 'General', id: 'a', ago: MIN },
      { projectId: 'general', projectName: 'General', id: 'b', ago: MIN },
    ],
  });
  const activity = { chats: { 'general/b': { state: 'running', startedAt: NOW - 1000, lastAction: null, errorText: null } } };
  const fresh = await fleetRows(base(kinds, { activity, bootedAt: NOW - RESTART_UNKNOWN_MS + 1000 }));
  assert.equal(fresh.stateUnknown, true);
  assert.deepEqual(Object.fromEntries(fresh.rows.map((r) => [r.chatId, r.state])), { a: 'unknown', b: 'running' });
  const settled = await fleetRows(base(kinds, { activity, bootedAt: NOW - RESTART_UNKNOWN_MS - 1000 }));
  assert.equal(settled.stateUnknown, false);
  assert.equal(settled.rows.find((r) => r.chatId === 'a').state, 'idle');
});

test('order: needsYou, error, running, queued, then the rest newest first; exclude drops the caller\'s own chat', async () => {
  const P = { projectId: 'general', projectName: 'General' };
  const { kinds } = fakeKinds({
    general: [
      { ...P, id: 'idle-old', ago: 50 * MIN },
      { ...P, id: 'queued', ago: 40 * MIN },
      { ...P, id: 'running', ago: 30 * MIN },
      { ...P, id: 'idle-new', ago: 2 * MIN },
      { ...P, id: 'unread', ago: 20 * MIN },
      { ...P, id: 'error', ago: 45 * MIN },
      { ...P, id: 'asks', ago: 60 * MIN, said: ASKS },
      { ...P, id: 'gm', ago: MIN },
    ],
  });
  const row = (state) => ({ state, startedAt: state === 'running' ? NOW : null, lastAction: null, errorText: state === 'error' ? 'boom' : null });
  const activity = { chats: { 'general/queued': row('queued'), 'general/running': row('running'), 'general/unread': row('unread'), 'general/error': row('error') } };
  const view = await fleetRows(base(kinds, { activity, exclude: 'general/gm' }));
  assert.deepEqual(view.rows.map((r) => r.chatId), ['asks', 'error', 'running', 'queued', 'idle-new', 'unread', 'idle-old']);
  assert.equal(view.rows[1].errorText, 'boom');
});

test('40-row cap with the remainder counted in omitted; tails only for returned rows, bounded per message', async () => {
  const chats = [];
  for (let i = 0; i < 45; i++) chats.push({ projectId: 'general', projectName: 'General', id: `c${i}`, ago: i * 1000, said: TELLS });
  const { kinds, reads } = fakeKinds({ general: chats });
  const view = await fleetRows(base(kinds, { scope: 'all', tail: 2 }));
  assert.equal(view.rows.length, FLEET_ROW_CAP);
  assert.equal(view.omitted, 5);
  assert.equal(reads.length, FLEET_ROW_CAP, 'no tail is read for an omitted row');
  assert.ok(reads.every((r) => r.last === 2 && r.maxChars === TAIL_CHARS && r.keepEnd === true));
  assert.deepEqual(view.rows[0].tail.map((m) => m.role), ['user', 'assistant']);
});

test('project (id or name), since, and refusals for a bad scope, tail or project', async () => {
  const { kinds } = fakeKinds({
    general: [{ projectId: 'general', projectName: 'General', id: 'g', ago: MIN }],
    workspace: [
      { projectId: 'ws1', projectName: 'FinanceOS', id: 'w1', ago: MIN },
      { projectId: 'ws1', projectName: 'FinanceOS', id: 'w2', ago: 30 * MIN },
    ],
  }, { errors: { ws1: 'workspace directory not found: X' } });
  assert.deepEqual((await fleetRows(base(kinds, { project: 'financeos' }))).rows.map((r) => r.key), ['ws1/w1', 'ws1/w2']);
  assert.deepEqual((await fleetRows(base(kinds, { project: 'ws1', since: NOW - 10 * MIN }))).rows.map((r) => r.key), ['ws1/w1']);
  const view = await fleetRows(base(kinds));
  assert.deepEqual(view.errors, [{ projectId: 'ws1', projectName: 'FinanceOS', error: 'workspace directory not found: X' }]);
  assert.deepEqual(view.rows.map((r) => [r.kind, r.projectName]), [['general', 'General'], ['workspace', 'FinanceOS'], ['workspace', 'FinanceOS']]);
  await assert.rejects(() => fleetRows(base(kinds, { project: 'Nope' })), (e) => e.status === 404 && /known: General, FinanceOS/.test(e.message));
  await assert.rejects(() => fleetRows(base(kinds, { scope: 'everything' })), (e) => e.status === 400);
  await assert.rejects(() => fleetRows(base(kinds, { tail: 21 })), (e) => e.status === 400);
  await assert.rejects(() => fleetRows(base(kinds, { tail: -1 })), (e) => e.status === 400);
});

test('title: the chat\'s own, else its first user message, cut to 80', async () => {
  const { kinds } = fakeKinds({
    general: [
      { projectId: 'general', projectName: 'General', id: 'titled', ago: MIN, title: 'Trip plan', preview: 'ignored' },
      { projectId: 'general', projectName: 'General', id: 'untitled', ago: 2 * MIN, preview: 'x'.repeat(200) },
    ],
  });
  const [titled, untitled] = (await fleetRows(base(kinds))).rows;
  assert.equal(titled.title, 'Trip plan');
  assert.equal(untitled.title.length, 80);
  assert.ok(untitled.title.endsWith('...'));
});
