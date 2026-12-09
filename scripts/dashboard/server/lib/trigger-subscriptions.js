/**
 * trigger-subscriptions.js -- which trigger task a live worker has asked to receive
 * directly (plan docs/plans/2026-11-02-gm-super-agent-router.md, P4).
 *
 * A subscription is keyed on the TRIGGER TASK, not on a mail thread: email trigger
 * payloads carry no Gmail threadId (core/trigger-sources/email.js), so "this task's
 * events go to that worker" is the finest grain that exists. The trigger daemon
 * (trigger-daemon.js) consults this table before firing a task; a subscribed task
 * whose worker is live gets its event delivered to the worker (`createWorkerDelivery`)
 * and no supervisor is spawned. Anything else fires as it always did.
 *
 * Storage: `<CAPABILITIES dir>/subscriptions.json`, `{ v: 1, subscriptions: [row] }`,
 * row `{ task, worker, subscribedAt, expiresAt }` (epoch ms), one row per task.
 * The directory comes from the DataContext (`capabilitiesDir`).
 *
 * The file is read ONCE, when the store is created, and every write goes through
 * the in-memory copy: the daemon's fire path is synchronous (the public webhook route
 * answers from its return value), so `list` and `active` cannot await a read. One
 * dashboard process owns the file. A corrupt file THROWS at creation, so the server
 * refuses to boot rather than silently forgetting who asked for what.
 *
 * NO CLOCK OF ITS OWN: every call takes `now` (ms).
 *
 * A worker HANDLE is what the fleet capability prints: a chat
 * `<kind>/<projectId>/<chatId>` or a thread `thread/<workspaceId>/<threadId>`.
 */
import fs from 'fs';
import path from 'path';
import { atomicWriteAsync } from '../../../core/file-ops.js';
import { ServiceError } from '../../../core/service-error.js';
import { ChatNotFoundError } from './chat-kinds.js';

export const SUBSCRIPTION_FILE = 'subscriptions.json';
export const MIN_HOURS = 1;
export const MAX_HOURS = 168;
export const THREAD_KIND = 'thread';
/** Who is speaking, for a chat's `deliver` tag line (the text itself starts `[Trigger event]`). */
export const TRIGGER_DELIVERY_TAG = '[From trigger daemon]';

const HOUR_MS = 60 * 60 * 1000;
const SEGMENT = /^[^\s/]+$/;

/**
 * A worker handle's parts. THROWS a 400 ServiceError on a wrong shape.
 * @returns {{type: 'thread', workspaceId: string, threadId: string}
 *   | {type: 'chat', kind: string, projectId: string, chatId: string}}
 */
export function parseWorkerHandle(handle) {
  const parts = typeof handle === 'string' ? handle.split('/') : [];
  if (parts.length !== 3 || !parts.every((p) => SEGMENT.test(p))) {
    throw new ServiceError(
      `worker must be a handle "<kind>/<projectId>/<chatId>" or "${THREAD_KIND}/<workspaceId>/<threadId>", got ${JSON.stringify(handle)}`, 400);
  }
  const [first, second, third] = parts;
  if (first === THREAD_KIND) return { type: 'thread', workspaceId: second, threadId: third };
  return { type: 'chat', kind: first, projectId: second, chatId: third };
}

function validRow(row) {
  return row && typeof row === 'object' && typeof row.task === 'string' && row.task
    && typeof row.worker === 'string' && Number.isFinite(row.subscribedAt) && Number.isFinite(row.expiresAt);
}

/**
 * @param {{ dir: string }} opts the CAPABILITIES directory (DataContext.capabilitiesDir)
 * @returns {Promise<object>} the store
 */
export async function createSubscriptionStore({ dir } = {}) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) {
    throw new Error(`createSubscriptionStore requires an absolute dir, got ${JSON.stringify(dir)}`);
  }
  const file = path.join(dir, SUBSCRIPTION_FILE);

  /** task -> row, as persisted (expired rows included until the next write prunes them). */
  const rows = new Map();
  let raw = null;
  try {
    raw = await fs.promises.readFile(file, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  if (raw !== null) {
    // A corrupt store THROWS: starting empty would silently drop every pass-through.
    const data = JSON.parse(raw);
    if (!data || data.v !== 1 || !Array.isArray(data.subscriptions) || !data.subscriptions.every(validRow)) {
      throw new Error(`${file} is not a v1 subscription store`);
    }
    for (const row of data.subscriptions) rows.set(row.task, row);
  }

  const live = (row, now) => row.expiresAt > now;

  /** Persist the table, dropping expired rows first. */
  async function save(now) {
    for (const [task, row] of rows) if (!live(row, now)) rows.delete(task);
    await fs.promises.mkdir(dir, { recursive: true });
    await atomicWriteAsync(file, JSON.stringify({ v: 1, subscriptions: [...rows.values()] }, null, 2));
  }

  return {
    file,

    /**
     * One row per task: subscribing again replaces it. THROWS a 400 on a bad handle,
     * task or `hours` (a whole number 1..168).
     */
    async subscribe({ task, worker, hours }, now) {
      if (typeof task !== 'string' || !task.trim()) throw new ServiceError('task must be a non-empty string', 400);
      parseWorkerHandle(worker);
      if (!Number.isInteger(hours) || hours < MIN_HOURS || hours > MAX_HOURS) {
        throw new ServiceError(`hours must be a whole number from ${MIN_HOURS} to ${MAX_HOURS}, got ${JSON.stringify(hours)}`, 400);
      }
      const row = { task, worker, subscribedAt: now, expiresAt: now + hours * HOUR_MS };
      rows.set(task, row);
      await save(now);
      return { ...row };
    },

    /** @returns {Promise<boolean>} whether a row was removed */
    async unsubscribe(task, now) {
      const had = rows.delete(task);
      if (had) await save(now);
      return had;
    },

    /**
     * A worker changed its handle (a chat moved to another workspace): every row naming `from`
     * now names `to`, so its trigger events keep reaching it. THROWS a 400 on a bad handle.
     * @returns {Promise<number>} how many rows changed (0 writes nothing)
     */
    async rewriteWorker(from, to, now) {
      parseWorkerHandle(from);
      parseWorkerHandle(to);
      let changed = 0;
      for (const row of rows.values()) {
        if (row.worker !== from) continue;
        row.worker = to;
        changed++;
      }
      if (changed) await save(now);
      return changed;
    },

    /** Unexpired rows. */
    list(now) {
      return [...rows.values()].filter((r) => live(r, now)).map((r) => ({ ...r }));
    },

    /** The task's unexpired row, or null. */
    active(task, now) {
      const row = rows.get(task);
      return row && live(row, now) ? { ...row } : null;
    },
  };
}

/**
 * Whether a worker can take a message right now, and how to give it one.
 *
 * @param {object} deps
 * @param {Record<string, object>} deps.kinds the chat-kind adapters by kind (lib/chat-kinds.js)
 * @param {object} deps.threadManager lib/thread-manager.js
 * @param {(workspaceDir: string, id: string) => ({status: string}|null)} deps.readThread
 *   lib/thread-store.js#readThread
 */
export function createWorkerDelivery({ kinds, threadManager, readThread } = {}) {
  if (!kinds || typeof kinds !== 'object') throw new Error('createWorkerDelivery requires { kinds } (lib/chat-kinds.js)');
  if (!threadManager) throw new Error('createWorkerDelivery requires { threadManager }');
  if (typeof readThread !== 'function') throw new Error('createWorkerDelivery requires { readThread } (lib/thread-store.js)');

  /** A thread takes a steer while it has a live session and is running. */
  function threadIsLive({ workspaceId, threadId }) {
    const entry = threadManager.live.get(threadId);
    if (!entry || entry.workspaceId !== workspaceId) return false;
    const ws = threadManager.wsManager.get(workspaceId);
    if (!ws) return false;
    return readThread(ws.directory, threadId)?.status === 'running';
  }

  /** A chat takes a message when its adapter finds it and it is not archived. */
  function chatIsLive({ kind, projectId, chatId }) {
    if (!Object.prototype.hasOwnProperty.call(kinds, kind)) return false;
    try {
      return !kinds[kind].info({ projectId, chatId }).archived;
    } catch (err) {
      if (err instanceof ChatNotFoundError) return false;
      throw err;
    }
  }

  return {
    /** THROWS a 400 on a bad handle. */
    isLive(handle) {
      const w = parseWorkerHandle(handle);
      return w.type === 'thread' ? threadIsLive(w) : chatIsLive(w);
    },

    /**
     * Hand `text` to the worker. A chat's `deliver` waits for its running turn to end
     * (the same call the fleet `message` route makes), so the promise can take minutes;
     * the caller must not block on it.
     */
    async deliver(handle, text) {
      const w = parseWorkerHandle(handle);
      if (w.type === 'thread') {
        threadManager.steer(w.workspaceId, w.threadId, text);
        return;
      }
      await kinds[w.kind].deliver({ projectId: w.projectId, chatId: w.chatId }, { text, tag: TRIGGER_DELIVERY_TAG });
    },
  };
}
