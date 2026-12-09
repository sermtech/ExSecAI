/**
 * capabilities/room.js: Chief and agents open a room and post to it. Actions run through a REAL
 * registry against the REAL rooms router over loopback HTTP on a throwaway root; only the model
 * runner is a fake (no agent session is ever started).
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import roomsRouter from '../scripts/dashboard/server/routes/orchestration/rooms.js';
import { createRoomService } from '../scripts/dashboard/server/lib/room-service.js';
import room from '../scripts/dashboard/server/lib/capabilities/room.js';
import { CAPABILITY_MODULES } from '../scripts/dashboard/server/lib/capabilities/modules.js';
import { createCapabilityRegistry } from '../scripts/dashboard/server/lib/capabilities/index.js';
import { createCardStore } from '../scripts/dashboard/server/lib/capabilities/card-store.js';
import { makeApi } from './fixtures/capabilities/make-api.js';

const servers = [];
after(() => { for (const s of servers) s.close(); });

function env({ confirmRequired } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-room-'));
  const agentsDir = path.join(root, 'AGENTS');
  const roomsDir = path.join(root, 'ROOMS');
  fs.mkdirSync(roomsDir, { recursive: true });
  fs.mkdirSync(path.join(root, 'CAPABILITIES'), { recursive: true });
  for (const s of ['money', 'writer', 'chief']) {
    fs.mkdirSync(path.join(agentsDir, s), { recursive: true });
    fs.writeFileSync(path.join(agentsDir, s, 'agent.md'), `---\ncolor: #445566\n---\n# ${s}\n`);
  }
  const turns = [];
  const service = createRoomService({
    roomsDir, agentsDir, memoryDir: path.join(root, 'MEMORY'),
    deps: {
      runTurn: async (slug) => { turns.push(slug); return { content: `reply ${slug}`, errored: null, usage: null }; },
      loadRole: () => ({ body: 'role', memory: 'mem', skills: { own: [], shared: [] } }), statsLog: () => {}, updateDailyCost: async () => {},
    },
  });
  const app = express();
  app.use(express.json());
  app.use('/api/rooms', roomsRouter({ service, roomsDir }));
  const server = app.listen(0);
  servers.push(server);
  const registry = createCapabilityRegistry({
    modules: [room],
    api: makeApi(`http://127.0.0.1:${server.address().port}`),
    cardStore: createCardStore({ dir: path.join(root, 'CAPABILITIES') }),
    projectRoot: root,
    dataRoot: root,
    ...(confirmRequired ? { confirmRequired } : {}),
  });
  const invoke = (action, params) => registry.invoke({ capability: 'room', action, params });
  return { service, turns, registry, invoke };
}

const OPEN = { title: 'Is the budget safe?', owner: 'money', participants: ['money', 'writer'] };

test('registers with open as a write, list and read as reads, post/deliberate/close as spends', () => {
  const e = env();
  const mod = e.registry.list().capabilities.find((m) => m.id === 'room');
  assert.deepEqual(Object.fromEntries(mod.actions.map((a) => [a.name, a.risk])), {
    list: 'read', read: 'read', open: 'write', post: 'spend', deliberate: 'spend', close: 'spend',
  });
});

test('room is in the ONE module list the registry, tools and listing read', () => {
  assert.ok(CAPABILITY_MODULES.some((m) => m.id === 'room'));
});

test('open creates a room and says its slug, owner, seats and mode', async () => {
  const e = env();
  const r = await e.invoke('open', OPEN);
  assert.match(r.text, /Opened room "Is the budget safe\?" \[is-the-budget-safe\]/);
  assert.match(r.text, /owner money/);
  assert.match(r.text, /seats money, writer/);
  assert.match(r.text, /normal mode/);
});

test('open with an unknown agent is refused with the route\'s own message', async () => {
  const e = env();
  await assert.rejects(e.invoke('open', { ...OPEN, participants: ['ghost'] }), (err) => /No such agent: ghost/.test(err.message));
});

test('list shows open rooms (closed ones only when asked); read prints the transcript and any outcome', async () => {
  const e = env();
  await e.invoke('open', OPEN);
  const listed = await e.invoke('list', {});
  assert.match(listed.text, /\[is-the-budget-safe\] Is the budget safe\? \| owner money \| normal \| open/);
  const read = await e.invoke('read', { room: 'is-the-budget-safe' });
  assert.match(read.text, /No messages yet/);
});

test('post is a spend: it makes a confirm card and runs nothing until confirmed; the mentioned agent then answers into the room', async () => {
  const e = env();
  await e.invoke('open', OPEN);
  const r = await e.invoke('post', { room: 'is-the-budget-safe', as: 'writer', text: 'what do you think @money?' });
  assert.equal(r.card.kind, 'confirm');
  assert.equal(e.turns.length, 0);
  assert.match(r.card.describe, /is-the-budget-safe/);
  const done = await e.registry.confirm(r.card.id);
  assert.match(done.text, /Queued/);
  await e.service.idle('is-the-budget-safe');
  assert.deepEqual(e.turns, ['money']);
  const read = await e.invoke('read', { room: 'is-the-budget-safe' });
  assert.match(read.text, /writer: what do you think @money\?/);
  assert.match(read.text, /money: reply money/);
});

test('post runs at once for a caller exempt from confirm cards (the General Manager policy)', async () => {
  const e = env({ confirmRequired: () => false });
  await e.invoke('open', OPEN);
  const r = await e.invoke('post', { room: 'is-the-budget-safe', as: 'writer', text: 'hi @money' });
  assert.match(r.text, /Queued: @money will answer in room is-the-budget-safe/);
  await e.service.idle('is-the-budget-safe');
  assert.deepEqual(e.turns, ['money']);
});

test('post as an agent that is not seated, or with an unknown mention, is refused', async () => {
  const e = env({ confirmRequired: () => false });
  await e.invoke('open', OPEN);
  await assert.rejects(e.invoke('post', { room: 'is-the-budget-safe', as: 'chief', text: 'x' }), (err) => /not seated/.test(err.message));
  await assert.rejects(e.invoke('post', { room: 'is-the-budget-safe', as: 'writer', text: 'x @chief' }), (err) => /@chief is not in this room/.test(err.message));
});

test('close with outcome text closes the room; deliberate on a normal room is refused', async () => {
  const e = env({ confirmRequired: () => false });
  await e.invoke('open', { ...OPEN, owner: 'owner' });
  await assert.rejects(e.invoke('deliberate', { room: 'is-the-budget-safe' }), (err) => /deliberate-mode/.test(err.message));
  const r = await e.invoke('close', { room: 'is-the-budget-safe', outcome: 'We keep it.' });
  assert.match(r.text, /closed/);
  const read = await e.invoke('read', { room: 'is-the-budget-safe' });
  assert.match(read.text, /Outcome:\nWe keep it\./);
});

test('a missing room handle fails the schema before any route is called', async () => {
  const e = env();
  await assert.rejects(e.invoke('read', {}), (err) => /room/.test(err.message));
});
