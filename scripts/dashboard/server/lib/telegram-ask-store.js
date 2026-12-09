/**
 * telegram-ask-store.js -- persisted Telegram approval-button asks
 * (plan docs/plans/2026-10-02-telegram-approval-buttons.md).
 *
 * One JSON file, `telegramAsksPath` from the DataContext
 * (`<DATA_ROOT>/CAPABILITIES/telegram-asks.json`), shaped `{ v: 1, asks: { [id]: record } }`.
 * Same rules as `capabilities/card-store.js`: atomic write, a corrupt file THROWS
 * (silently starting empty would orphan every pending ask the owner can still tap),
 * and NO CLOCK OF ITS OWN -- every call takes `at` (ms) from the service.
 *
 * A separate file rather than `cards.json`: cards have a fixed 30-minute TTL, a chat
 * envelope and a job topic that asks do not have. If a third store of this shape
 * appears, extract the skeleton then.
 *
 * Every method is SYNCHRONOUS. `claimAnswer` is the check-and-set the callback
 * handler runs BEFORE its first await, so two taps in flight record one answer.
 */
import fs from 'fs';
import path from 'path';
import { atomicWrite } from '../../../core/file-ops.js';

/** Terminal records older than this are dropped on the next create. Pending ones never are. */
export const ASK_RETENTION_MS = 30 * 24 * 3600 * 1000;

const TERMINAL = new Set(['answered', 'expired', 'cancelled']);

/**
 * @param {{ file: string }} opts - DataContext.telegramAsksPath
 */
export function createAskStore({ file } = {}) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) {
    throw new Error(`createAskStore requires an absolute file, got ${JSON.stringify(file)}`);
  }

  function load() {
    if (!fs.existsSync(file)) return { v: 1, asks: {} };
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || data.v !== 1 || typeof data.asks !== 'object' || data.asks === null) {
      throw new Error(`${file} is not a v1 telegram ask store`);
    }
    return data;
  }

  function save(data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    atomicWrite(file, JSON.stringify(data, null, 2));
  }

  function find(data, id) {
    return Object.prototype.hasOwnProperty.call(data.asks, id) ? data.asks[id] : null;
  }

  /** Lazy expiry: a pending ask past expiresAt becomes 'expired'. Returns true when it changed. */
  function expireIfDue(ask, at) {
    if (ask.status === 'pending' && at >= ask.expiresAt) {
      ask.status = 'expired';
      ask.updatedAt = at;
      return true;
    }
    return false;
  }

  /** Read one record with expiry applied (and persisted when it changed). */
  function read(data, ask, at) {
    if (expireIfDue(ask, at)) save(data);
    return { ...ask };
  }

  return {
    file,

    /**
     * @param {object} fields - id, key, source, chatId, messageId, question, choices, expiresAt
     * @param {number} at
     */
    create(fields, at) {
      const data = load();
      if (find(data, fields.id)) throw new Error(`ask ${fields.id} already exists`);
      for (const [id, ask] of Object.entries(data.asks)) {
        if (TERMINAL.has(ask.status) && at - ask.updatedAt > ASK_RETENTION_MS) delete data.asks[id];
      }
      const ask = { v: 1, ...fields, status: 'pending', answer: null, createdAt: at, updatedAt: at };
      data.asks[ask.id] = ask;
      save(data);
      return { ...ask };
    },

    /** @returns {object|null} */
    get(id, at) {
      const data = load();
      const ask = find(data, id);
      return ask ? read(data, ask, at) : null;
    },

    /** @returns {object|null} the ask created with this idempotency key */
    findByKey(key, at) {
      const data = load();
      const ask = Object.values(data.asks).find((a) => a.key === key);
      return ask ? read(data, ask, at) : null;
    },

    /** Pending asks, expiry applied, newest first. */
    listPending(at) {
      return this.list(at).filter((a) => a.status === 'pending');
    },

    /** Every ask, expiry applied, newest first. */
    list(at) {
      const data = load();
      let changed = false;
      for (const ask of Object.values(data.asks)) changed = expireIfDue(ask, at) || changed;
      if (changed) save(data);
      return Object.values(data.asks).map((a) => ({ ...a })).sort((a, b) => b.createdAt - a.createdAt);
    },

    /**
     * Record the owner's tap -- the synchronous check-and-set.
     * @returns {{ ok: true, record: object } | { ok: false, reason: string, record?: object }}
     */
    claimAnswer(id, choiceIndex, byUserId, at) {
      const data = load();
      const ask = find(data, id);
      if (!ask) return { ok: false, reason: 'unknown' };
      if (expireIfDue(ask, at)) save(data);
      if (ask.status !== 'pending') return { ok: false, reason: ask.status, record: { ...ask } };
      const choice = ask.choices[choiceIndex];
      if (!choice) return { ok: false, reason: 'unknown-choice', record: { ...ask } };
      ask.status = 'answered';
      ask.answer = { value: choice.value, label: choice.label, byUserId, at };
      ask.updatedAt = at;
      save(data);
      return { ok: true, record: { ...ask } };
    },

    /**
     * Move a PENDING ask to 'expired' or 'cancelled'. Lazy expiry runs first, so a
     * cancel after the deadline reports the ask as expired rather than cancelling it.
     */
    setStatus(id, status, at) {
      if (status !== 'expired' && status !== 'cancelled') throw new Error(`setStatus: bad status ${status}`);
      const data = load();
      const ask = find(data, id);
      if (!ask) return { ok: false, reason: 'unknown' };
      if (status === 'expired' && expireIfDue(ask, at)) {
        save(data);
        return { ok: true, record: { ...ask } };
      }
      if (expireIfDue(ask, at)) save(data);
      if (ask.status !== 'pending') return { ok: false, reason: ask.status, record: { ...ask } };
      ask.status = status;
      ask.updatedAt = at;
      save(data);
      return { ok: true, record: { ...ask } };
    },

    /** Merge `patch` into an existing ask. THROWS on an unknown id. */
    update(id, patch, at) {
      const data = load();
      const ask = find(data, id);
      if (!ask) throw new Error(`ask ${id} does not exist`);
      Object.assign(ask, patch, { updatedAt: at });
      save(data);
      return { ...ask };
    },
  };
}
