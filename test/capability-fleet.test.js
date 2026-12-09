/**
 * capabilities/fleet.js (plan docs/plans/2026-10-21-general-manager.md, step A4).
 * Actions run through a REAL registry against the REAL /api/fleet router over
 * loopback HTTP, on temp roots faked only at the backend boundary
 * (test/fixtures/chat-kinds-env.js). The text format is checked on its own.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import fleetRouter from '../scripts/dashboard/server/routes/workspace/fleet.js';
import fleet, { formatOverview, overviewLine } from '../scripts/dashboard/server/lib/capabilities/fleet.js';
import { createCapabilityRegistry } from '../scripts/dashboard/server/lib/capabilities/index.js';
import { createCardStore } from '../scripts/dashboard/server/lib/capabilities/card-store.js';
import * as chatStore from '../scripts/dashboard/server/lib/chat-store.js';
import { createAgentChat, appendAgentEvent, buildAgentTranscript } from '../scripts/dashboard/server/lib/agent-store.js';
import { createSubscriptionStore, createWorkerDelivery } from '../scripts/dashboard/server/lib/trigger-subscriptions.js';
import { until, general, workspace } from './fixtures/chat-kinds-env.js';
import { makeApi } from './fixtures/capabilities/make-api.js';

const servers = [];
const subs = await createSubscriptionStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'cap-fleet-subs-')) });
after(() => { for (const s of servers) s.close(); });

function env({ bootedAgo = 60 * 60 * 1000 } = {}) {
  const g = general();
  const w = workspace();
  const activity = { chats: {} };
  const shows = [];
  const app = express();
  app.use(express.json());
  app.use('/api/fleet', fleetRouter({
    kinds: { general: g.kind, workspace: w.kind },
    activity: () => activity,
    ledger: { chatCostTotals: async () => new Map() },
    bootedAt: Date.now() - bootedAgo,
    taskFinished: () => {},
    runOutboxDir: fs.mkdtempSync(path.join(os.tmpdir(), 'cap-fleet-outbox-')),
    show: (chatId, key) => { shows.push([chatId, key]); },
    subscriptions: subs,
    delivery: createWorkerDelivery({
      kinds: { general: g.kind, workspace: w.kind },
      threadManager: { live: new Map(), wsManager: { get: () => null }, steer: () => {} },
      readThread: () => null,
    }),
    hasTrigger: (task) => task === 'watch-inbox.md',
  }));
  const server = app.listen(0);
  servers.push(server);
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-fleet-'));
  const registry = createCapabilityRegistry({
    modules: [fleet],
    api: makeApi(`http://127.0.0.1:${server.address().port}`),
    cardStore: createCardStore({ dir: path.join(dataRoot, 'CAPABILITIES') }),
    projectRoot: dataRoot,
    dataRoot,
  });
  const invoke = (action, params, caller) => registry.invoke({ capability: 'fleet', action, params, caller });
  return { g, w, activity, invoke, shows };
}

test('overview: grouped, state first, stamped "as of HH:MM", with copyable handles, for both kinds and harnesses', async () => {
  const e = env();
  const asks = e.g.chat('claude-code', { title: 'Trip', messages: [{ id: 'a', role: 'assistant', content: 'Book it?' }] });
  // needsYou needs 10 quiet minutes: back-date the chat.
  const rec = chatStore.loadChat(e.g.root, asks);
  fs.writeFileSync(path.join(e.g.root, 'CHAT-SESSIONS', `${asks}.json`), JSON.stringify({ ...rec, updatedAt: Date.now() - 20 * 60 * 1000 }));
  const ws = createAgentChat(e.w.dir, { backend: 'pi', title: 'Ledger fix' });
  appendAgentEvent(e.w.dir, ws.id, { type: 'user_message', text: 'fix it' });
  e.activity.chats[`ws1/${ws.id}`] = { state: 'running', startedAt: Date.now() - 90 * 1000, lastAction: 'Bash npm test', errorText: null };

  const { text, card } = await e.invoke('overview', {});
  assert.equal(card, undefined, 'a read makes no card');
  const lines = text.split('\n');
  assert.match(lines[0], /^Chats as of \d\d:\d\d: 2 shown\.$/);
  const waiting = lines.indexOf('Probably waiting on you:');
  const running = lines.indexOf('Running:');
  assert.ok(waiting > 0 && running > waiting, text);
  assert.match(lines[waiting + 1], new RegExp(`^- waiting\\? \\| General / "Trip" \\| claude-code \\| last 20m ago \\| assistant: "Book it\\?" \\[general/general/${asks}\\]$`));
  assert.match(lines[running + 1], new RegExp(`^- running 1m \\| One / "Ledger fix" \\| pi \\| .* \\| Bash npm test \\| user: "fix it" \\[workspace/ws1/${ws.id}\\]$`));
});

test('overview right after a restart says so, and quiet chats read "unknown since restart"', async () => {
  const e = env({ bootedAgo: 1000 });
  e.g.chat('pi', { messages: [{ id: 'u', role: 'user', content: 'hi' }] });
  const { text } = await e.invoke('overview', { scope: 'all', tail: 0 });
  assert.match(text, /State unknown since the restart at \d\d:\d\d/);
  assert.match(text, /\n- unknown since restart \| General \/ "hi" \| pi \|/);
});

test('read: a bounded tail by handle; a malformed handle is 400 through the registry', async () => {
  const e = env();
  const messages = [];
  for (let i = 0; i < 8; i++) messages.push({ id: `u${i}`, role: 'user', content: `q${i}` }, { id: `a${i}`, role: 'assistant', content: `a${i}` });
  const id = e.g.chat('claude-code', { model: 'opus', messages });
  const { text } = await e.invoke('read', { chat: `general/general/${id}`, last: 2 });
  assert.equal(text, `general/general/${id} (claude-code opus), 14 earlier messages not shown:\nuser: q7\nassistant: a7`);
  await assert.rejects(() => e.invoke('read', { chat: id }), (err) => err.status === 400 && /handle/.test(err.message));
  await assert.rejects(() => e.invoke('read', { chat: 'general/general/chat-1-nosuch' }), (err) => err.status === 404);
});

test('message (write) runs at once and lands tagged; a refusal keeps the route\'s status', async () => {
  const e = env();
  const chat = createAgentChat(e.w.dir, { backend: 'claude-code' });
  const { text, card } = await e.invoke('message', { chat: `workspace/ws1/${chat.id}`, text: 'wrap up' });
  assert.equal(card, undefined);
  assert.equal(text, `Queued for workspace/ws1/${chat.id}; that chat is idle, so it is delivered next. Not confirmed delivered.`);
  await until(() => buildAgentTranscript(e.w.dir, chat.id).some((m) => m.content === '[From Chief]\nwrap up'), 'delivery');
  const archived = e.g.chat('pi');
  chatStore.setArchived(e.g.root, archived, true);
  await assert.rejects(() => e.invoke('message', { chat: `general/general/${archived}`, text: 'x' }), (err) => err.status === 409);
});

test('the calling chat (ctx.caller) is left out of overview and refused as a message target', async () => {
  const e = env();
  const self = e.g.chat('pi', { title: 'Manager' });
  const other = e.g.chat('claude-code', { title: 'Worker' });
  const caller = `general/${self}`;
  const { text } = await e.invoke('overview', { scope: 'all', tail: 0 }, caller);
  assert.ok(text.includes(`[general/general/${other}]`), text);
  assert.ok(!text.includes(self), 'the caller is not listed');
  await assert.rejects(() => e.invoke('message', { chat: `general/general/${self}`, text: 'x' }, caller),
    (err) => err.status === 409 && /own chat/.test(err.message));
});

test('show (write): asks the tab of the caller to open the chat when this reply ends, and says it is not done yet', async () => {
  const e = env();
  const self = e.g.chat('pi', { title: 'Manager' });
  const target = createAgentChat(e.w.dir, { backend: 'pi' });
  const { text, card } = await e.invoke('show', { chat: `workspace/ws1/${target.id}` }, `general/${self}`);
  assert.equal(card, undefined);
  assert.equal(text, `Will open workspace/ws1/${target.id} on the owner's screen when this reply ends.`);
  assert.deepEqual(e.shows, [[self, `ws1/${target.id}`]]);
});

test('show with no calling chat is refused (400): only a chat turn has a screen behind it', async () => {
  const e = env();
  const target = createAgentChat(e.w.dir, { backend: 'pi' });
  await assert.rejects(() => e.invoke('show', { chat: `workspace/ws1/${target.id}` }), (err) => err.status === 400);
  assert.deepEqual(e.shows, []);
});

test('new_chat (write): a project handle and a named harness; no harness is refused by the params schema', async () => {
  const e = env();
  const { text } = await e.invoke('new_chat', { project: 'workspace/ws1', harness: 'claude-code', model: 'opus' });
  assert.match(text, /^Started workspace\/ws1\/ac-[a-z0-9-]+ on claude-code opus\.$/);
  await assert.rejects(() => e.invoke('new_chat', { project: 'workspace/ws1' }), (err) => err.status === 400);
  await assert.rejects(() => e.invoke('new_chat', { project: 'ws1', harness: 'pi' }), (err) => err.status === 400 && /<kind>\/<projectId>/.test(err.message));
});

test('formatOverview: omitted count, project read errors, empty fleet', () => {
  const asOf = Date.parse('2026-10-21T15:00:00');
  const text = formatOverview({
    asOf, bootedAt: asOf - 3600e3, stateUnknown: false, omitted: 3,
    rows: [{ kind: 'general', projectId: 'general', projectName: 'General', chatId: 'c1', title: null, backend: 'pi', model: null,
      state: 'error', startedAt: null, lastAction: null, errorText: 'rate limited', updatedAt: new Date(asOf - 120e3).toISOString(), needsYou: false, tail: [] }],
    errors: [{ projectId: 'ws9', projectName: 'Gone', error: 'workspace directory not found: X' }],
  });
  assert.equal(text, [
    'Chats as of 15:00: 1 shown, 3 more not shown (narrow with project or since).',
    '',
    'Errored:',
    '- error | General / "untitled" | pi | last 2m ago | error: rate limited [general/general/c1]',
    '',
    'Could not read Gone [ws9]: workspace directory not found: X',
  ].join('\n'));
  assert.match(formatOverview({ asOf, bootedAt: 0, stateUnknown: false, omitted: 0, rows: [], errors: [] }), /No chats match\./);
  assert.equal(typeof overviewLine, 'function');
});

test('the job adapter is the minimum: nothing to snapshot, nothing to watch', async () => {
  await assert.rejects(() => fleet.job.snapshot('x'), /start no jobs/);
  assert.deepEqual(fleet.job.watch('x'), []);
});

test('subscribe / subscriptions / unsubscribe: a live chat takes a trigger task; the answers say what changed', async () => {
  const e = env();
  const id = e.g.chat('pi', { title: 'Inbox watcher' });
  const handle = `general/general/${id}`;
  assert.match((await e.invoke('subscribe', { task: 'watch-inbox.md', worker: handle, hours: 3 })).text,
    new RegExp(`Events of watch-inbox.md now go to ${handle} for 3h`));
  assert.match((await e.invoke('subscriptions', {})).text, new RegExp(`- watch-inbox.md -> ${handle}, [23]h left`));
  assert.match((await e.invoke('unsubscribe', { task: 'watch-inbox.md' })).text, /fires normally again/);
  assert.match((await e.invoke('unsubscribe', { task: 'watch-inbox.md' })).text, /had no subscription/);
  assert.match((await e.invoke('subscriptions', {})).text, /No trigger task is subscribed/);
});

test('subscribe refusals come from the route: a task with no trigger and a worker that is not live', async () => {
  const e = env();
  const id = e.g.chat('pi', { title: 'Inbox watcher' });
  await assert.rejects(() => e.invoke('subscribe', { task: 'plain.md', worker: `general/general/${id}` }), /not a registered trigger task/);
  await assert.rejects(() => e.invoke('subscribe', { task: 'watch-inbox.md', worker: 'general/general/chat-gone' }), /not live/);
});
