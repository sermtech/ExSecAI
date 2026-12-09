/**
 * rooms.js -- REST for rooms of real agents (lib/room-service.js; store core/room-store.js).
 * Mounted at /api/rooms. Councils keep /api/councils: they seat disposable personas, a room seats packs.
 *
 *   GET  /                      every room, newest first
 *   POST /                      open a room { title, owner, participants, mode?, slug? } -> 201
 *   GET  /:slug                 the room with its messages, outcome and each seat's name + colour
 *   POST /:slug/messages        { text, from? } -> 202 { message, mentions }; the asked agents answer into THIS room
 *   POST /:slug/deliberate      deliberate mode: every seat answers once, the owner writes the verdict -> 202
 *   POST /:slug/close           { outcome? } with text -> 200 { room }; without, the owner agent writes it -> 202
 *   PATCH /:slug                { title?, archived? } -> 200 { room }; only a closed room archives (409)
 *   DELETE /:slug               move the room to ROOMS_DELETED/ -> 200 { trashed: <name> }
 *   GET  /trash                 { items: [{ name, slug, title }] }
 *   POST /trash/:name/restore   move it back -> 200 { room }; 409 when a room of that slug exists
 *
 * PATCH and DELETE answer 409 while agents are answering in the room.
 *
 * Live state rides `GET /api/stream?topics=rooms` (the list) and `room:<slug>` (one room).
 * A 202 means the agents' turns are queued; their replies arrive on the stream.
 */
import { Router } from 'express';
import path from 'path';
import { withErrorHandler, handleServiceError } from '../../lib/route-helpers.js';
import { setupSnapshotSSE } from '../../lib/snapshot-sse.js';
import { descriptorOptions } from '../../lib/stream-hub.js';
import { isPlainSegment } from '../../../../core/safe-path.js';

/** The hub topic names; `client/src/lib/stream-topics.ts` mirrors them (test/rooms-route.test.js). */
export const ROOMS_TOPIC = 'rooms';
export const ROOM_TOPIC = 'room';

/** What the rooms list ignores: a room's transcript changes on every message, the list does not show it. */
const MESSAGES_FILE = /[/\\]messages\.jsonl$/;

/**
 * @param {object} deps
 * @param {ReturnType<import('../../lib/room-service.js').createRoomService>} deps.service
 * @param {string} deps.roomsDir DATA_ROOT/ROOMS
 * @param {{register: Function}} [deps.hub]
 */
export default function roomsRouter({ service, roomsDir, hub } = {}) {
  if (!service) throw new Error('roomsRouter requires a service (createRoomService)');
  if (!roomsDir) throw new Error('roomsRouter requires roomsDir (DATA_ROOT/ROOMS)');
  const router = Router();

  const roomsDescriptor = {
    name: ROOMS_TOPIC,
    compute: () => service.list(),
    watch: [roomsDir],
    ignored: [MESSAGES_FILE],
  };
  // One room: its transcript changes with every message, so the whole folder is watched. A param
  // that is not a plain segment watches ROOMS/ itself and its compute fails per topic (400).
  const roomDescriptor = {
    name: ROOM_TOPIC,
    compute: (slug) => service.read(slug),
    watch: (slug) => [isPlainSegment(slug) ? path.join(roomsDir, slug) : roomsDir],
  };
  if (hub) { hub.register(roomsDescriptor); hub.register(roomDescriptor); }

  const handle = (action, fn) => withErrorHandler(action, async (req, res) => {
    try { await fn(req, res); } catch (err) { return handleServiceError(res, err); }
  });

  router.get('/stream', handle('stream rooms', (req, res) => {
    setupSnapshotSSE(req, res, descriptorOptions(roomsDescriptor, undefined));
  }));

  router.get('/', handle('list rooms', async (req, res) => {
    res.json(await service.list());
  }));

  router.post('/', handle('open a room', async (req, res) => {
    const { slug, title, owner, participants, mode } = req.body || {};
    res.status(201).json(await service.create({ slug, title, owner, participants, mode }));
  }));

  // Declared before '/:slug'.
  router.get('/trash', handle('list deleted rooms', async (req, res) => {
    res.json({ items: await service.listTrash() });
  }));

  router.post('/trash/:name/restore', handle('restore a room', async (req, res) => {
    res.json({ room: await service.restore(req.params.name) });
  }));

  router.patch('/:slug', handle('update a room', async (req, res) => {
    const { title, archived } = req.body || {};
    res.json({ room: await service.update(req.params.slug, { title, archived }) });
  }));

  router.delete('/:slug', handle('delete a room', async (req, res) => {
    const { name } = await service.remove(req.params.slug);
    res.json({ ok: true, trashed: name });
  }));

  router.get('/:slug/stream', handle('stream a room', (req, res) => {
    setupSnapshotSSE(req, res, descriptorOptions(roomDescriptor, req.params.slug));
  }));

  router.get('/:slug', handle('read a room', async (req, res) => {
    res.json(await service.read(req.params.slug));
  }));

  router.post('/:slug/messages', handle('post a room message', async (req, res) => {
    const { text, from } = req.body || {};
    const { message, mentions } = await service.post(req.params.slug, { text, from });
    res.status(202).json({ message, mentions });
  }));

  router.post('/:slug/deliberate', handle('deliberate in a room', async (req, res) => {
    await service.deliberate(req.params.slug);
    res.status(202).json({ started: true });
  }));

  router.post('/:slug/close', handle('close a room', async (req, res) => {
    const { room } = await service.close(req.params.slug, { outcome: (req.body || {}).outcome });
    if (room) return res.json({ room });
    return res.status(202).json({ started: true });
  }));

  return router;
}
