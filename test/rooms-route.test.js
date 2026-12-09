/**
 * routes/orchestration/rooms.js over real HTTP on port 0 (never a fixed port), a real
 * RoomService on a throwaway root with a fake model runner, and the real stream topics.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import roomsRouter, { ROOMS_TOPIC, ROOM_TOPIC } from '../scripts/dashboard/server/routes/orchestration/rooms.js';
import { createRoomService } from '../scripts/dashboard/server/lib/room-service.js';
import { StreamHub } from '../scripts/dashboard/server/lib/stream-hub.js';

const servers = [];
after(() => { for (const s of servers) s.close(); });

function env() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rooms-route-'));
  const agentsDir = path.join(root, 'AGENTS');
  const roomsDir = path.join(root, 'ROOMS');
  fs.mkdirSync(roomsDir, { recursive: true });
  for (const s of ['money', 'writer']) {
    fs.mkdirSync(path.join(agentsDir, s), { recursive: true });
    fs.writeFileSync(path.join(agentsDir, s, 'agent.md'), `---\ncolor: #445566\n---\n# ${s}\n`);
  }
  const turns = [];
  const svc = createRoomService({
    roomsDir, agentsDir, memoryDir: path.join(root, 'MEMORY'),
    deps: {
      runTurn: async (slug, prompt) => { turns.push(slug); return { content: `reply ${slug}`, errored: null, usage: null }; },
      loadRole: () => ({ body: 'role', memory: 'mem', skills: { own: [], shared: [] } }),
      statsLog: () => {}, updateDailyCost: async () => {},
    },
  });
  const registered = [];
  const hub = { register: (d) => { registered.push(d); return d; } };
  const app = express();
  app.use(express.json());
  app.use('/api/rooms', roomsRouter({ service: svc, roomsDir, hub }));
  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}/api/rooms`;
  const call = async (method, p, body) => {
    const res = await fetch(base + p, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  return { svc, call, turns, registered, roomsDir };
}

const NEW = { title: 'Budget', owner: 'money', participants: ['money', 'writer'] };

test('POST / creates a room (201) and GET / lists it; GET /:slug returns it with messages, outcome and seat colours', async () => {
  const e = env();
  const created = await e.call('POST', '/', NEW);
  assert.equal(created.status, 201);
  assert.equal(created.body.slug, 'budget');
  const list = await e.call('GET', '/');
  assert.deepEqual(list.body.map((r) => r.slug), ['budget']);
  const read = await e.call('GET', '/budget');
  assert.equal(read.status, 200);
  assert.deepEqual(read.body.messages, []);
  assert.equal(read.body.outcome, null);
  assert.deepEqual(read.body.agents.writer, { name: 'Writer', color: '#445566' });
});

test('POST / answers 400 for a bad body, naming the problem', async () => {
  const e = env();
  const r = await e.call('POST', '/', { ...NEW, participants: ['ghost'] });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /No such agent: ghost/);
  assert.equal((await e.call('POST', '/', { ...NEW, mode: 'loud' })).status, 400);
});

test('GET /:slug is 404 for a missing room and 400 for a path-like name', async () => {
  const e = env();
  assert.equal((await e.call('GET', '/ghost')).status, 404);
  assert.equal((await e.call('GET', '/..%2Fx')).status, 400);
});

test('POST /:slug/messages answers 202 with the stored message and who was asked; the reply lands in the room', async () => {
  const e = env();
  await e.call('POST', '/', NEW);
  const posted = await e.call('POST', '/budget/messages', { text: 'hello @writer' });
  assert.equal(posted.status, 202);
  assert.equal(posted.body.message.from, 'owner');
  assert.deepEqual(posted.body.mentions, ['writer']);
  await e.svc.idle('budget');
  const read = await e.call('GET', '/budget');
  assert.deepEqual(read.body.messages.map((m) => m.from), ['owner', 'writer']);
  assert.deepEqual(e.turns, ['writer']);
});

test('POST /:slug/messages with an unknown mention is 400 and writes nothing', async () => {
  const e = env();
  await e.call('POST', '/', NEW);
  const r = await e.call('POST', '/budget/messages', { text: 'hi @chief' });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /@chief/);
  assert.equal((await e.call('GET', '/budget')).body.messages.length, 0);
});

test('POST /:slug/deliberate: 409 on a normal room; 202 on a deliberate one, and the verdict closes it', async () => {
  const e = env();
  await e.call('POST', '/', NEW);
  assert.equal((await e.call('POST', '/budget/deliberate')).status, 409);
  await e.call('POST', '/', { ...NEW, title: 'Debate', mode: 'deliberate' });
  assert.equal((await e.call('POST', '/debate/deliberate')).status, 202);
  await e.svc.idle('debate');
  const read = await e.call('GET', '/debate');
  assert.equal(read.body.status, 'closed');
  assert.equal(read.body.outcome, 'reply money\n');
});

test('POST /:slug/close: with outcome text 200 closed; without it the owner agent writes it (202)', async () => {
  const e = env();
  await e.call('POST', '/', { ...NEW, owner: 'owner' });
  assert.equal((await e.call('POST', '/budget/close')).status, 400, 'a human-owned room needs the outcome text');
  const closed = await e.call('POST', '/budget/close', { outcome: 'Decided.' });
  assert.equal(closed.status, 200);
  assert.equal(closed.body.room.status, 'closed');
  await e.call('POST', '/', { ...NEW, title: 'Second' });
  assert.equal((await e.call('POST', '/second/close')).status, 202);
  await e.svc.idle('second');
  assert.equal((await e.call('GET', '/second')).body.outcome, 'reply money\n');
});

test('the router registers the rooms and room stream descriptors on the hub; each computes from the store', async () => {
  const e = env();
  await e.call('POST', '/', NEW);
  assert.deepEqual(e.registered.map((d) => d.name), [ROOMS_TOPIC, ROOM_TOPIC]);
  const [rooms, room] = e.registered;
  assert.deepEqual((await rooms.compute()).map((r) => r.slug), ['budget']);
  assert.equal((await room.compute('budget')).title, 'Budget');
  assert.deepEqual(rooms.watch, [e.roomsDir]);
  assert.deepEqual(room.watch('budget'), [path.join(e.roomsDir, 'budget')]);
  assert.deepEqual(room.watch('../x'), [e.roomsDir], 'a path-like param never watches outside ROOMS/');
});

test('the topics a real StreamHub accepts match the client mirror (lib/stream-topics.ts)', () => {
  const e = env();
  const hub = new StreamHub();
  for (const d of e.registered) hub.register(d);
  const ts = fs.readFileSync(path.join(import.meta.dirname, '..', 'scripts', 'dashboard', 'client', 'src', 'lib', 'stream-topics.ts'), 'utf8');
  assert.match(ts, new RegExp(`rooms: '${ROOMS_TOPIC}'`), 'STREAM_TOPICS.rooms mirrors the server name');
  assert.match(ts, new RegExp(`room: '${ROOM_TOPIC}'`), 'STREAM_TOPICS.room mirrors the server name');
  assert.ok(hub.has(ROOMS_TOPIC) && hub.has(ROOM_TOPIC));
});
