/**
 * room-store.js -- ROOMS/<slug>/: a shared conversation of REAL agents (agent packs).
 *
 *   room.md        flat frontmatter: title, owner (an agent slug, or `owner` for the
 *                  human), participants (comma list of agent slugs), mode (normal |
 *                  deliberate), status (open | closed), opened (YYYY-MM-DD), and
 *                  `archived: true` on an archived room (the line is ABSENT otherwise:
 *                  no line = not archived, so files from before the flag read the same)
 *   messages.jsonl append-only, one line per message: { at, from, text }; `from` is
 *                  `owner`, a seated agent slug, or `system` (a note the service adds)
 *   outcome.md     written when the room closes
 *
 * Rename changes the title only (the slug is the room's id and folder; it never moves).
 * Only a CLOSED room archives. Both go through `updateRoom`, which validates the whole
 * change before it writes anything. Delete MOVES the folder to <trashDir>/<slug>__<stamp>/;
 * `restoreRoom` moves it back. A collision either way throws (409). The trash folder is
 * PASSED IN like the ROOMS directory (workspace-context.js `roomsDeletedDir`: ROOMS_DELETED
 * beside ROOMS/, outside every watched folder); this file derives no data path.
 *
 * Councils (lib/council/) are NOT this: they seat disposable personas. A room seats packs.
 *
 * The ROOMS directory is passed in; its location is defined only in
 * dashboard/server/lib/workspace-context.js and ensure-workspace.js. Reads are async
 * (request paths, test/no-new-sync-io.test.js); create and close reuse the shared
 * `atomicWrite` (room.md, outcome.md) and `appendJsonl` (messages.jsonl); rename, archive,
 * delete and restore are async throughout (`atomicWriteAsync`, `fsp.rename`).
 *
 * Every failure is a RoomError with the HTTP status the routes pass through.
 */
import fsp from 'fs/promises';
import path from 'path';
import { ServiceError } from './service-error.js';
import { isPlainSegment } from './safe-path.js';
import { slugProblem } from './agent-pack-validate.js';
import { parseAgentFile } from './agent-file.js';
import { atomicWrite, atomicWriteAsync } from './file-ops.js';
import { appendJsonl, parseJsonl } from './jsonl.js';

export class RoomError extends ServiceError {}

export const ROOM_MODES = Object.freeze(['normal', 'deliberate']);
/** The human owner, as a room owner and as a message author. */
export const OWNER = 'owner';
/** The author of a note the service writes into the transcript (a failed turn, a room left open). */
export const SYSTEM = 'system';

const bad = (message, status = 400) => new RoomError(message, status);

/** A room's folder. Throws 400 on a slug that is not a plain segment, before any path is built. */
export function roomDir(roomsDir, slug) {
  if (!isPlainSegment(slug) || /^\.+$/.test(slug)) throw bad(`"${slug}" is not a room name (letters, digits, . _ -)`);
  return path.join(roomsDir, slug);
}
const roomFile = (roomsDir, slug) => path.join(roomDir(roomsDir, slug), 'room.md');
const messagesFile = (roomsDir, slug) => path.join(roomDir(roomsDir, slug), 'messages.jsonl');
const outcomeFile = (roomsDir, slug) => path.join(roomDir(roomsDir, slug), 'outcome.md');

/** The problem with an agent slug (a pack name), or null; `owner` passes only where `allowOwner`. */
function agentProblem(value, { allowOwner = false } = {}) {
  if (allowOwner && value === OWNER) return null;
  return slugProblem(value);
}

/** "Is the church budget safe?" -> "is-the-church-budget-safe". */
function slugOf(title) {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || 'room';
}

const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function roomText(room) {
  return `---\ntitle: ${room.title}\nowner: ${room.owner}\nparticipants: ${room.participants.join(', ')}\n`
    + `mode: ${room.mode}\nstatus: ${room.status}\nopened: ${room.opened}\n${room.archived ? 'archived: true\n' : ''}---\n# ${room.title}\n`;
}

function parseRoom(slug, text) {
  const { frontmatter: fm } = parseAgentFile(text);
  const participants = (fm.participants || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!fm.title || !fm.owner || !ROOM_MODES.includes(fm.mode) || !['open', 'closed'].includes(fm.status) || !participants.length) {
    throw bad(`ROOMS/${slug}/room.md is not a valid room (needs title, owner, participants, mode, status)`, 422);
  }
  return {
    slug, title: fm.title, owner: fm.owner, participants, mode: fm.mode, status: fm.status, opened: fm.opened || '',
    ...(fm.archived === 'true' ? { archived: true } : {}),
  };
}

/** A file's text, or null when it does not exist; any other error throws. */
async function readIfExists(file) {
  try {
    return await fsp.readFile(file, 'utf8');
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return null;
    throw e;
  }
}

async function loadMeta(roomsDir, slug) {
  const text = await readIfExists(roomFile(roomsDir, slug));
  if (text === null) throw bad('Room not found', 404);
  return parseRoom(slug, text);
}

/** A one-line title, trimmed; throws 400 otherwise. The one title rule (create and rename). */
function titleOf(value) {
  const title = typeof value === 'string' ? value.trim() : '';
  if (!title || /[\r\n]/.test(title)) throw bad('A room needs a one-line title');
  return title;
}

/**
 * Create a room. `slug` is optional (derived from the title; `-2`, `-3`... when taken).
 * Participants and an agent owner must be pack names; whether the packs EXIST is the service's check.
 * @param {string} roomsDir
 * @param {{slug?: string, title: string, owner: string, participants: string[], mode?: string}} input
 * @param {{now?: () => Date}} [opts]
 */
export async function createRoom(roomsDir, input, { now = () => new Date() } = {}) {
  const title = titleOf(input.title);
  const mode = input.mode ?? 'normal';
  if (!ROOM_MODES.includes(mode)) throw bad(`mode must be one of ${ROOM_MODES.join(', ')}, not "${mode}"`);
  const ownerProblem = agentProblem(input.owner, { allowOwner: true });
  if (ownerProblem) throw bad(`owner: ${ownerProblem}`);
  const participants = [...new Set(Array.isArray(input.participants) ? input.participants : [])];
  if (!participants.length) throw bad('A room needs at least one participant');
  for (const p of participants) {
    const problem = agentProblem(p);
    if (problem) throw bad(`participant: ${problem}`);
  }
  const wanted = input.slug ?? slugOf(title);
  roomDir(roomsDir, wanted); // refuses a path-like slug before anything is made
  await fsp.mkdir(roomsDir, { recursive: true });
  let slug = wanted;
  for (let n = 2; ; n++) {
    try {
      await fsp.mkdir(roomDir(roomsDir, slug)); // not recursive: EEXIST means taken
      break;
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code !== 'EEXIST') throw e;
      if (input.slug) throw bad(`Room "${slug}" already exists`, 409);
      slug = `${wanted}-${n}`;
    }
  }
  const room = { slug, title, owner: input.owner, participants, mode, status: 'open', opened: isoDay(now()) };
  atomicWrite(roomFile(roomsDir, slug), roomText(room));
  return room;
}

/** Every room, newest opened first (then by slug). A missing ROOMS dir is an empty list. */
export async function listRooms(roomsDir) {
  let entries;
  try {
    entries = await fsp.readdir(roomsDir, { withFileTypes: true });
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return [];
    throw e;
  }
  const rooms = [];
  for (const d of entries) {
    if (!d.isDirectory() || !isPlainSegment(d.name)) continue;
    const text = await readIfExists(roomFile(roomsDir, d.name));
    if (text !== null) rooms.push(parseRoom(d.name, text));
  }
  return rooms.sort((a, b) => b.opened.localeCompare(a.opened) || a.slug.localeCompare(b.slug));
}

/** One room with its transcript and (when closed) its outcome text, else `outcome: null`. */
export async function readRoom(roomsDir, slug) {
  const meta = await loadMeta(roomsDir, slug);
  const raw = await readIfExists(messagesFile(roomsDir, slug));
  return { ...meta, messages: raw === null ? [] : parseJsonl(raw), outcome: await readIfExists(outcomeFile(roomsDir, slug)) };
}

/** Append one message to an OPEN room. Author: `owner`, `system`, or a seated agent (a participant or the room owner). */
export async function appendMessage(roomsDir, slug, { from, text }, { now = () => new Date() } = {}) {
  const meta = await loadMeta(roomsDir, slug);
  if (meta.status !== 'open') throw bad('Room is closed', 409);
  const body = typeof text === 'string' ? text.trim() : '';
  if (!body) throw bad('A message needs text');
  if (from !== OWNER && from !== SYSTEM && from !== meta.owner && !meta.participants.includes(from)) {
    throw bad(`"${from}" is not seated in this room`);
  }
  const message = { at: now().toISOString(), from, text: body };
  appendJsonl(messagesFile(roomsDir, slug), message);
  return message;
}

/** Write outcome.md and mark the room closed. 409 when already closed, 400 on empty text. */
export async function closeRoom(roomsDir, slug, outcome) {
  const meta = await loadMeta(roomsDir, slug);
  if (meta.status !== 'open') throw bad('Room is already closed', 409);
  const text = typeof outcome === 'string' ? outcome.trim() : '';
  if (!text) throw bad('A closing outcome needs text');
  atomicWrite(outcomeFile(roomsDir, slug), `${text}\n`);
  const closed = { ...meta, status: 'closed' };
  atomicWrite(roomFile(roomsDir, slug), roomText(closed));
  return closed;
}

/**
 * Rename (`title`) and/or archive or unarchive (`archived`) in ONE write. Everything is
 * validated first -- the title, the flag's type, "only a closed room archives" -- so a change
 * that is refused has written nothing (a good title beside a refused archive changes nothing).
 * The slug (the room's id and folder) never changes.
 * @param {string} roomsDir @param {string} slug @param {{ title?: unknown, archived?: unknown }} change
 */
export async function updateRoom(roomsDir, slug, { title, archived } = {}) {
  if (title === undefined && archived === undefined) throw bad('Nothing to change: send title or archived');
  const { archived: wasArchived, ...meta } = await loadMeta(roomsDir, slug);
  const nextTitle = title === undefined ? meta.title : titleOf(title);
  if (archived !== undefined && typeof archived !== 'boolean') throw bad('archived must be true or false');
  const nextArchived = archived === undefined ? !!wasArchived : archived;
  if (archived === true && meta.status !== 'closed') throw bad('Close the room before archiving it', 409);
  const next = { ...meta, title: nextTitle, ...(nextArchived ? { archived: true } : {}) };
  await atomicWriteAsync(roomFile(roomsDir, slug), roomText(next));
  return next;
}

/** Rename: the title changes, the slug does not. Open or closed. (updateRoom) */
export const renameRoom = (roomsDir, slug, title) => updateRoom(roomsDir, slug, { title });

/** Archive or unarchive. Only a closed room archives (409). (updateRoom) */
export function setRoomArchived(roomsDir, slug, archived) {
  if (typeof archived !== 'boolean') return Promise.reject(bad('archived must be true or false'));
  return updateRoom(roomsDir, slug, { archived });
}

const TRASH_NAME_RE = /^([A-Za-z0-9._-]+?)__(\d{4}-\d{2}-\d{2}_\d{6})$/;
const two = (n) => String(n).padStart(2, '0');
const trashStamp = (d) => `${isoDay(d)}_${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;

/** The trash folder a caller passed, or a throw: this file derives no data path. */
function requireTrashDir(trashDir) {
  if (typeof trashDir !== 'string' || !path.isAbsolute(trashDir)) {
    throw new Error(`room-store: trashDir (workspace-context.js roomsDeletedDir) must be an absolute path, got ${JSON.stringify(trashDir)}`);
  }
  return trashDir;
}

/** The room slug of a trash folder name, or 400 when it is not one (so it is never a path). */
function trashedSlug(name) {
  const m = isPlainSegment(name) ? TRASH_NAME_RE.exec(name) : null;
  if (!m) throw bad(`"${name}" is not a deleted room (expected <slug>__<yyyy-MM-dd_HHmmss>)`);
  return m[1];
}

/** True when the path exists (any kind). */
const exists = (p) => fsp.access(p).then(() => true, () => false);

/**
 * Delete = move the room's folder to <trashDir>/<slug>__<stamp>/. 404 when there is no such
 * room; 409 when that trash name is taken (same slug, same second): nothing is overwritten.
 * @param {string} roomsDir @param {string} slug @param {{ trashDir: string, now?: () => Date }} opts
 * @returns {Promise<{ name: string, slug: string, title: string }>}
 */
export async function trashRoom(roomsDir, slug, { trashDir, now = () => new Date() } = {}) {
  const dir = requireTrashDir(trashDir);
  const meta = await loadMeta(roomsDir, slug);
  const name = `${slug}__${trashStamp(now())}`;
  const dest = path.join(dir, name);
  await fsp.mkdir(dir, { recursive: true });
  if (await exists(dest)) throw bad(`${name} is already in the trash; try again`, 409);
  await fsp.rename(roomDir(roomsDir, slug), dest);
  return { name, slug, title: meta.title };
}

/** Every deleted room in `trashDir`, newest first: `{ name, slug, title }` (title null when its room.md cannot be read). */
export async function listTrashedRooms(trashDir) {
  const dir = requireTrashDir(trashDir);
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return [];
    throw e;
  }
  const out = [];
  for (const d of entries) {
    const m = d.isDirectory() ? TRASH_NAME_RE.exec(d.name) : null;
    if (!m) continue;
    let title = null;
    try {
      title = parseRoom(m[1], (await readIfExists(path.join(dir, d.name, 'room.md'))) ?? '').title;
    } catch (e) {
      if (!(e instanceof RoomError)) throw e;
    }
    out.push({ name: d.name, slug: m[1], title, stamp: m[2] });
  }
  return out.sort((a, b) => b.stamp.localeCompare(a.stamp) || a.name.localeCompare(b.name)).map(({ stamp: _s, ...row }) => row);
}

/** Move a deleted room back under its slug. 404 when not in the trash; 409 when a room of that slug exists. */
export async function restoreRoom(roomsDir, trashDir, name) {
  const slug = trashedSlug(name);
  const src = path.join(requireTrashDir(trashDir), name);
  if (!(await exists(src))) throw bad('Deleted room not found', 404);
  const dest = roomDir(roomsDir, slug);
  if (await exists(dest)) throw bad(`A room "${slug}" already exists; delete it before restoring this one`, 409);
  await fsp.mkdir(roomsDir, { recursive: true });
  await fsp.rename(src, dest);
  return loadMeta(roomsDir, slug);
}

/**
 * The participants an `@<slug>` in `text` names, in order of first mention, once each.
 * A mention of anyone not seated THROWS (400): a dropped mention reads as an agent that
 * chose not to answer. An `@` inside a word (an email) is not a mention.
 * @param {string} text @param {string[]} participants
 */
export function parseMentions(text, participants) {
  const out = [];
  for (const m of String(text).matchAll(/(^|[^\w@.-])@([A-Za-z0-9][A-Za-z0-9._-]*)/g)) {
    const slug = m[2].replace(/[._-]+$/, '');
    if (!participants.includes(slug)) throw bad(`@${slug} is not in this room (seated: ${participants.join(', ')})`);
    if (!out.includes(slug)) out.push(slug);
  }
  return out;
}
