/**
 * core/room-store.js -- ROOMS/<slug>/ (room.md + messages.jsonl + outcome.md), the shared
 * conversation of real agents (interviews/agents-as-individuals.md "Rooms").
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  RoomError, createRoom, listRooms, readRoom, appendMessage, closeRoom, parseMentions, roomDir,
} from '../scripts/core/room-store.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'room-store-'));
const NOW = () => new Date(2026, 10, 18, 9, 30, 0);
const base = { title: 'Is the church budget safe?', owner: 'money', participants: ['money', 'ministry'] };

test('createRoom writes room.md with title, owner, participants, mode, status and opened', async () => {
  const dir = tmp();
  const room = await createRoom(dir, base, { now: NOW });
  assert.equal(room.slug, 'is-the-church-budget-safe');
  assert.deepEqual({ ...room }, {
    slug: 'is-the-church-budget-safe', title: base.title, owner: 'money',
    participants: ['money', 'ministry'], mode: 'normal', status: 'open', opened: '2026-11-18',
  });
  const text = fs.readFileSync(path.join(dir, room.slug, 'room.md'), 'utf8');
  assert.match(text, /^---\r?\ntitle: Is the church budget safe\?/);
  assert.match(text, /participants: money, ministry/);
  assert.match(text, /opened: 2026-11-18/);
});

test('createRoom: a second room with the same title gets a -2 slug, not an overwrite', async () => {
  const dir = tmp();
  const a = await createRoom(dir, base, { now: NOW });
  const b = await createRoom(dir, base, { now: NOW });
  assert.equal(b.slug, `${a.slug}-2`);
});

test('createRoom refuses a bad agent slug, a bad owner, a bad mode and an empty title', async () => {
  const dir = tmp();
  await assert.rejects(createRoom(dir, { ...base, participants: ['money', '../x'] }, { now: NOW }), (e) => e instanceof RoomError && e.status === 400 && /not a pack name/.test(e.message));
  await assert.rejects(createRoom(dir, { ...base, owner: '_archive' }, { now: NOW }), (e) => e.status === 400);
  await assert.rejects(createRoom(dir, { ...base, mode: 'loud' }, { now: NOW }), (e) => e.status === 400 && /mode/.test(e.message));
  await assert.rejects(createRoom(dir, { ...base, title: '  ' }, { now: NOW }), (e) => e.status === 400 && /title/.test(e.message));
  await assert.rejects(createRoom(dir, { ...base, participants: [] }, { now: NOW }), (e) => e.status === 400 && /participant/.test(e.message));
});

test('owner "owner" (Owner) is a legal room owner', async () => {
  const dir = tmp();
  const room = await createRoom(dir, { ...base, owner: 'owner' }, { now: NOW });
  assert.equal(room.owner, 'owner');
});

test('an explicit slug must be a plain segment; a path-like slug is refused before any file is made', async () => {
  const dir = tmp();
  await assert.rejects(createRoom(dir, { ...base, slug: '../escape' }, { now: NOW }), (e) => e.status === 400);
  assert.throws(() => roomDir(dir, 'a/b'), (e) => e instanceof RoomError && e.status === 400);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('listRooms returns every room newest first; a missing ROOMS dir is an empty list', async () => {
  const dir = tmp();
  assert.deepEqual(await listRooms(path.join(dir, 'nope')), []);
  await createRoom(dir, { ...base, title: 'Old' }, { now: () => new Date(2026, 0, 2) });
  await createRoom(dir, { ...base, title: 'New' }, { now: () => new Date(2026, 5, 2) });
  assert.deepEqual((await listRooms(dir)).map((r) => r.slug), ['new', 'old']);
});

test('appendMessage appends one JSON line {at, from, text}; readRoom returns them in order', async () => {
  const dir = tmp();
  const { slug } = await createRoom(dir, base, { now: NOW });
  await appendMessage(dir, slug, { from: 'owner', text: 'hello @money' }, { now: NOW });
  await appendMessage(dir, slug, { from: 'money', text: 'hi' }, { now: NOW });
  const lines = fs.readFileSync(path.join(dir, slug, 'messages.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((m) => [m.from, m.text]), [['owner', 'hello @money'], ['money', 'hi']]);
  assert.ok(typeof lines[0].at === 'string' && !Number.isNaN(Date.parse(lines[0].at)));
  const room = await readRoom(dir, slug);
  assert.equal(room.messages.length, 2);
  assert.equal(room.outcome, null);
});

test('appendMessage refuses an unseated author, empty text, a missing room and a closed room', async () => {
  const dir = tmp();
  const { slug } = await createRoom(dir, base, { now: NOW });
  await assert.rejects(appendMessage(dir, slug, { from: 'writer', text: 'x' }), (e) => e.status === 400 && /not seated/.test(e.message));
  await assert.rejects(appendMessage(dir, slug, { from: 'owner', text: '   ' }), (e) => e.status === 400);
  await assert.rejects(appendMessage(dir, 'ghost', { from: 'owner', text: 'x' }), (e) => e.status === 404);
  await closeRoom(dir, slug, 'done', { now: NOW });
  await assert.rejects(appendMessage(dir, slug, { from: 'owner', text: 'x' }), (e) => e.status === 409);
});

test('closeRoom writes outcome.md, sets status closed, and a second close is a 409', async () => {
  const dir = tmp();
  const { slug } = await createRoom(dir, base, { now: NOW });
  const closed = await closeRoom(dir, slug, 'We keep the budget.', { now: NOW });
  assert.equal(closed.status, 'closed');
  assert.equal(fs.readFileSync(path.join(dir, slug, 'outcome.md'), 'utf8'), 'We keep the budget.\n');
  const room = await readRoom(dir, slug);
  assert.equal(room.status, 'closed');
  assert.equal(room.outcome, 'We keep the budget.\n');
  await assert.rejects(closeRoom(dir, slug, 'again'), (e) => e.status === 409);
  await assert.rejects(closeRoom(dir, slug, ''), (e) => e.status === 400 || e.status === 409);
});

test('parseMentions: participants in order of first mention, once each', () => {
  assert.deepEqual(parseMentions('@ministry then @money, and @ministry again', ['money', 'ministry']), ['ministry', 'money']);
  assert.deepEqual(parseMentions('no mentions here', ['money']), []);
});

test('parseMentions: an unknown mention is an error, not ignored', () => {
  assert.throws(() => parseMentions('ask @writer', ['money']), (e) => e instanceof RoomError && e.status === 400 && /@writer/.test(e.message));
});

test('parseMentions: trailing punctuation is not part of the slug; an email is not a mention', () => {
  assert.deepEqual(parseMentions('thanks @money.', ['money']), ['money']);
  assert.deepEqual(parseMentions('mail me at owner@example.com @money', ['money']), ['money']);
});
