/**
 * Rename, archive and delete of a room: core/room-store.js (the file rules), lib/room-service.js
 * (refused while agents are answering) and routes/orchestration/rooms.js (the HTTP surface).
 * Delete MOVES the room to <roomsDeletedDir>/<slug>__<stamp>/ (ROOMS_DELETED beside ROOMS/, defined
 * in workspace-context.js); restore moves it back. Every root is a temp dir; the model runner is a fake.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {
  RoomError, createRoom, listRooms, readRoom, closeRoom, renameRoom, setRoomArchived, updateRoom, trashRoom, listTrashedRooms, restoreRoom,
} from '../scripts/core/room-store.js';
import { createWorkspaceContext } from '../scripts/dashboard/server/lib/workspace-context.js';
import { createRoomService } from '../scripts/dashboard/server/lib/room-service.js';
import roomsRouter from '../scripts/dashboard/server/routes/orchestration/rooms.js';

const NOW = () => new Date(2026, 10, 18, 9, 30, 5);
const base = { title: 'Budget', owner: 'owner', participants: ['money', 'writer'] };
const rooms = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'room-manage-')), 'ROOMS');
const roomMd = (dir, slug) => fs.readFileSync(path.join(dir, slug, 'room.md'), 'utf8');
/** The trash folder a test passes, as the dashboard passes ctx.roomsDeletedDir. */
const trashOf = (dir) => path.join(path.dirname(dir), 'ROOMS_DELETED');

test('L5: the deleted-rooms folder is a data path of the workspace context, beside ROOMS/', () => {
  const ctx = createWorkspaceContext(path.join(os.tmpdir(), 'ctx-data'));
  assert.equal(ctx.roomsDeletedDir, path.join(path.dirname(ctx.roomsDir), 'ROOMS_DELETED'));
});

test('L1: updateRoom validates EVERYTHING before writing anything -- a good title beside a refused archive changes nothing', async () => {
  const dir = rooms();
  const room = await createRoom(dir, base, { now: NOW });
  const before = roomMd(dir, room.slug);
  await assert.rejects(updateRoom(dir, room.slug, { title: 'New name', archived: true }), (e) => e.status === 409 && /Close/.test(e.message));
  await assert.rejects(updateRoom(dir, room.slug, { title: 'New name', archived: 'yes' }), (e) => e.status === 400);
  await assert.rejects(updateRoom(dir, room.slug, { title: '  ', archived: false }), (e) => e.status === 400);
  await assert.rejects(updateRoom(dir, room.slug, {}), (e) => e.status === 400 && /Nothing to change/.test(e.message));
  assert.equal(roomMd(dir, room.slug), before);
  await closeRoom(dir, room.slug, 'done');
  const both = await updateRoom(dir, room.slug, { title: 'New name', archived: true });
  assert.deepEqual([both.title, both.archived, both.status], ['New name', true, 'closed']);
  assert.deepEqual(fs.readdirSync(path.join(dir, room.slug)).sort(), ['outcome.md', 'room.md'], 'no temp file is left behind');
});

// ---------------------------------------------------------------- store

test('renameRoom changes the title only: the slug, folder and every other field stay', async () => {
  const dir = rooms();
  const room = await createRoom(dir, base, { now: NOW });
  const renamed = await renameRoom(dir, room.slug, '  Church budget 2027  ');
  assert.deepEqual(renamed, { ...room, title: 'Church budget 2027' });
  assert.deepEqual(await listRooms(dir), [renamed]);
  assert.match(roomMd(dir, room.slug), /^# Church budget 2027$/m);
});

test('renameRoom refuses an empty or multi-line title (400) and an unknown room (404); nothing is written', async () => {
  const dir = rooms();
  const room = await createRoom(dir, base, { now: NOW });
  const before = roomMd(dir, room.slug);
  await assert.rejects(renameRoom(dir, room.slug, '   '), (e) => e instanceof RoomError && e.status === 400);
  await assert.rejects(renameRoom(dir, room.slug, 'a\nb'), (e) => e.status === 400);
  await assert.rejects(renameRoom(dir, 'nope', 'x'), (e) => e.status === 404);
  assert.equal(roomMd(dir, room.slug), before);
});

test('a room file without `archived` is not archived, and is written back without the line', async () => {
  const dir = rooms();
  const room = await createRoom(dir, base, { now: NOW });
  assert.equal('archived' in room, false);
  assert.doesNotMatch(roomMd(dir, room.slug), /archived/);
  await renameRoom(dir, room.slug, 'Other');
  assert.doesNotMatch(roomMd(dir, room.slug), /archived/);
});

test('setRoomArchived: only a CLOSED room archives (409 while open); unarchive drops the flag', async () => {
  const dir = rooms();
  const room = await createRoom(dir, base, { now: NOW });
  await assert.rejects(setRoomArchived(dir, room.slug, true), (e) => e.status === 409 && /Close/.test(e.message));
  await closeRoom(dir, room.slug, 'done');
  const archived = await setRoomArchived(dir, room.slug, true);
  assert.equal(archived.archived, true);
  assert.equal(archived.status, 'closed');
  assert.match(roomMd(dir, room.slug), /^archived: true$/m);
  assert.equal((await listRooms(dir))[0].archived, true);
  assert.equal((await readRoom(dir, room.slug)).outcome, 'done\n');
  const back = await setRoomArchived(dir, room.slug, false);
  assert.equal('archived' in back, false);
  assert.doesNotMatch(roomMd(dir, room.slug), /archived/);
  await assert.rejects(setRoomArchived(dir, room.slug, 'yes'), (e) => e.status === 400);
});

test('trashRoom moves the whole folder to ROOMS_DELETED/<slug>__<stamp>/ and the room is gone from the list', async () => {
  const dir = rooms();
  const room = await createRoom(dir, base, { now: NOW });
  fs.writeFileSync(path.join(dir, room.slug, 'messages.jsonl'), '{"at":"x","from":"owner","text":"hi"}\n');
  const trashed = await trashRoom(dir, room.slug, { trashDir: trashOf(dir), now: NOW });
  assert.equal(trashed.name, 'budget__2026-11-18_093005');
  assert.deepEqual(await listRooms(dir), []);
  assert.equal(fs.existsSync(path.join(dir, room.slug)), false);
  const kept = path.join(path.dirname(dir), 'ROOMS_DELETED', trashed.name);
  assert.deepEqual(fs.readdirSync(kept).sort(), ['messages.jsonl', 'room.md']);
  assert.deepEqual(await listTrashedRooms(trashOf(dir)), [{ name: trashed.name, slug: 'budget', title: 'Budget' }]);
  await assert.rejects(trashRoom(dir, room.slug, { trashDir: trashOf(dir), now: NOW }), (e) => e.status === 404);
  await assert.rejects(trashRoom(dir, room.slug, { now: NOW }), /trashDir/);
});

test('trashing a second room of the same slug in the same second fails fast (409), nothing is overwritten', async () => {
  const dir = rooms();
  await createRoom(dir, base, { now: NOW });
  const first = await trashRoom(dir, 'budget', { trashDir: trashOf(dir), now: NOW });
  await createRoom(dir, { ...base, title: 'Budget' }, { now: NOW });
  await assert.rejects(trashRoom(dir, 'budget', { trashDir: trashOf(dir), now: NOW }), (e) => e.status === 409);
  assert.equal((await listRooms(dir)).length, 1);
  assert.equal((await listTrashedRooms(trashOf(dir)))[0].name, first.name);
});

test('restoreRoom puts it back under its slug; a live room of that slug refuses the restore (409)', async () => {
  const dir = rooms();
  const room = await createRoom(dir, base, { now: NOW });
  const trashDir = trashOf(dir);
  const { name } = await trashRoom(dir, room.slug, { trashDir, now: NOW });
  const again = await createRoom(dir, base, { now: NOW }); // takes the slug
  assert.equal(again.slug, room.slug);
  await assert.rejects(restoreRoom(dir, trashDir, name), (e) => e.status === 409 && /already exists/.test(e.message));
  await trashRoom(dir, again.slug, { trashDir, now: () => new Date(2026, 10, 18, 9, 31, 0) });
  const restored = await restoreRoom(dir, trashDir, name);
  assert.deepEqual(restored, room);
  assert.deepEqual(await listRooms(dir), [room]);
  await assert.rejects(restoreRoom(dir, trashDir, name), (e) => e.status === 404);
  await assert.rejects(restoreRoom(dir, trashDir, '../ROOMS/x__1'), (e) => e.status === 400);
  await assert.rejects(restoreRoom(dir, trashDir, 'no-stamp'), (e) => e.status === 400);
});

// ---------------------------------------------------------------- service + routes

const servers = [];
after(() => { for (const s of servers) s.close(); });

function env() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'room-manage-svc-'));
  const agentsDir = path.join(root, 'AGENTS');
  const roomsDir = path.join(root, 'ROOMS');
  for (const s of ['money', 'writer']) {
    fs.mkdirSync(path.join(agentsDir, s), { recursive: true });
    fs.writeFileSync(path.join(agentsDir, s, 'agent.md'), `---\ncolor: #445566\n---\n# Agent: ${s}\n`);
  }
  let release = null;
  let hold = false;
  const roomsTrashDir = path.join(root, 'SOMEWHERE', 'ROOMS_DELETED');
  const svc = createRoomService({
    roomsDir, roomsTrashDir, agentsDir, memoryDir: path.join(root, 'MEMORY'),
    deps: {
      runTurn: async (slug) => {
        if (hold) await new Promise((resolve) => { release = resolve; });
        return { content: `reply ${slug}`, errored: null, usage: null };
      },
      loadRole: () => ({ body: 'role', memory: 'mem', skills: { own: [], shared: [] } }),
      statsLog: () => {}, updateDailyCost: async () => {},
    },
  });
  const app = express();
  app.use(express.json());
  app.use('/api/rooms', roomsRouter({ service: svc, roomsDir }));
  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  const call = async (method, p, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/rooms${p}`, {
      method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  return { svc, call, roomsDir, roomsTrashDir, holdTurns: () => { hold = true; }, releaseTurn: () => { hold = false; release?.(); } };
}

test('PATCH /:slug renames; an empty body is 400; an unknown room 404', async () => {
  const e = env();
  const room = await e.svc.create(base);
  const r = await e.call('PATCH', `/${room.slug}`, { title: 'New name' });
  assert.equal(r.status, 200);
  assert.equal(r.body.room.title, 'New name');
  assert.equal(r.body.room.slug, room.slug);
  assert.equal((await e.call('PATCH', `/${room.slug}`, {})).status, 400);
  assert.equal((await e.call('PATCH', '/nope', { title: 'x' })).status, 404);
});

test('PATCH /:slug { archived }: 409 on an open room, 200 once closed, and back', async () => {
  const e = env();
  const room = await e.svc.create(base);
  assert.equal((await e.call('PATCH', `/${room.slug}`, { archived: true })).status, 409);
  await e.call('POST', `/${room.slug}/close`, { outcome: 'done' });
  const a = await e.call('PATCH', `/${room.slug}`, { archived: true });
  assert.equal(a.status, 200);
  assert.equal(a.body.room.archived, true);
  assert.equal((await e.call('GET', '/')).body[0].archived, true);
  const b = await e.call('PATCH', `/${room.slug}`, { archived: false });
  assert.equal('archived' in b.body.room, false);
});

test('DELETE /:slug trashes; GET /trash lists it; POST /trash/:name/restore brings it back', async () => {
  const e = env();
  const room = await e.svc.create(base);
  const d = await e.call('DELETE', `/${room.slug}`);
  assert.equal(d.status, 200);
  assert.match(d.body.trashed, /^budget__\d{4}-\d{2}-\d{2}_\d{6}$/);
  // L5: it went to the folder the service was GIVEN, not one the store derives.
  assert.deepEqual(fs.readdirSync(e.roomsTrashDir), [d.body.trashed]);
  assert.deepEqual((await e.call('GET', '/')).body, []);
  assert.equal((await e.call('GET', `/${room.slug}`)).status, 404);
  assert.deepEqual((await e.call('GET', '/trash')).body.items.map((t) => t.slug), ['budget']);
  const r = await e.call('POST', `/trash/${d.body.trashed}/restore`);
  assert.equal(r.status, 200);
  assert.equal(r.body.room.slug, room.slug);
  assert.equal((await e.call('GET', '/')).body.length, 1);
  assert.equal((await e.call('DELETE', '/nope')).status, 404);
});

test('L1: PATCH with a good title and a refused archive is 409 and the title is NOT changed', async () => {
  const e = env();
  const room = await e.svc.create(base);
  const r = await e.call('PATCH', `/${room.slug}`, { title: 'New name', archived: true });
  assert.equal(r.status, 409);
  assert.equal((await e.call('GET', '/')).body[0].title, 'Budget');
});

test('L2: a change holds the room -- a second change at the same moment is 409, and a post made meanwhile is answered AFTER it', async () => {
  const e = env();
  const room = await e.svc.create(base);
  const first = e.svc.update(room.slug, { title: 'First' });
  // Synchronously after the first call: the room is already held.
  await assert.rejects(e.svc.update(room.slug, { title: 'Second' }), (err) => err.status === 409 && /busy/.test(err.message));
  await assert.rejects(e.svc.remove(room.slug), (err) => err.status === 409);
  const { done } = await e.svc.post(room.slug, { text: 'thoughts @money?' });
  assert.equal((await first).title, 'First');
  await done;
  const after = await e.svc.read(room.slug);
  assert.equal(after.title, 'First');
  assert.deepEqual(after.messages.map((m) => m.from), ['owner', 'money']);
  // Free again once it finished.
  assert.equal((await e.svc.update(room.slug, { title: 'Third' })).title, 'Third');
});

test('L2: a refused change (404, 400) releases the room', async () => {
  const e = env();
  const room = await e.svc.create(base);
  await assert.rejects(e.svc.update(room.slug, { title: '  ' }), (err) => err.status === 400);
  await assert.rejects(e.svc.update('nope', { title: 'x' }), (err) => err.status === 404);
  assert.equal((await e.svc.update(room.slug, { title: 'Ok' })).title, 'Ok');
  await e.svc.idle(room.slug);
});

test('while agents are answering in the room, rename, archive and delete are refused (409) and nothing changes', async () => {
  const e = env();
  const room = await e.svc.create(base);
  e.holdTurns();
  const { done } = await e.svc.post(room.slug, { text: 'what do you think @money?' });
  for (const [method, p, body] of [['PATCH', `/${room.slug}`, { title: 'x' }], ['DELETE', `/${room.slug}`]]) {
    const r = await e.call(method, p, body);
    assert.equal(r.status, 409, `${method} ${p}`);
    assert.match(r.body.error, /busy/);
  }
  assert.equal((await e.call('GET', '/')).body[0].title, 'Budget');
  e.releaseTurn();
  await done;
  assert.equal((await e.call('PATCH', `/${room.slug}`, { title: 'x' })).status, 200);
  // The reply that was in flight landed in the room it was asked in.
  assert.deepEqual((await e.svc.read(room.slug)).messages.map((m) => m.from), ['owner', 'money']);
  assert.equal((await e.call('DELETE', `/${room.slug}`)).status, 200);
});
