/**
 * card-store.js -- persisted card records (plan 2026-09-28-chat-capabilities.md, 6.3).
 *
 * One JSON file, `<CAPABILITIES dir>/cards.json`, shaped `{ v: 1, cards: { [id]: record } }`.
 * The directory comes from the DataContext (`capabilitiesDir`); this module never
 * builds a data-root path of its own.
 *
 * A card holds ids, a title and the params the owner is asked to approve -- never the
 * output of a run. Live state comes from the job topic.
 *
 * NO CLOCK OF ITS OWN. Every call takes `at` (ms) from the registry, so one injected
 * `now` drives creation, expiry and updates and a test can move time.
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { atomicWrite } from '../../../../core/file-ops.js';

export const CARD_FILE = 'cards.json';
export const CONFIRM_TTL_MS = 30 * 60 * 1000;

/** `card-<ts>-<rand>` */
export function newCardId(at) {
  return `card-${at}-${crypto.randomBytes(4).toString('hex')}`;
}

/**
 * @param {{ dir: string }} opts - the CAPABILITIES directory (DataContext.capabilitiesDir)
 */
export function createCardStore({ dir } = {}) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) {
    throw new Error(`createCardStore requires an absolute dir, got ${JSON.stringify(dir)}`);
  }
  const file = path.join(dir, CARD_FILE);

  function load() {
    if (!fs.existsSync(file)) return { v: 1, cards: {} };
    // A corrupt store THROWS: silently starting empty would orphan every pending
    // confirmation and every job card the owner can still see in a chat.
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || data.v !== 1 || typeof data.cards !== 'object' || data.cards === null) {
      throw new Error(`${file} is not a v1 card store`);
    }
    return data;
  }

  function save(data) {
    atomicWrite(file, JSON.stringify(data, null, 2));
  }

  /** Lazy expiry: a pending confirmation past its expiresAt becomes 'expired'. */
  function expireIfDue(data, card, at) {
    if (card.kind === 'confirm' && card.state === 'pending' && typeof card.expiresAt === 'number'
      && at >= card.expiresAt) {
      card.state = 'expired';
      card.updatedAt = at;
      save(data);
    }
    return card;
  }

  return {
    file,

    /**
     * @param {object} fields - capability, action, kind, state, title, describe?, params, jobId?
     * @param {number} at
     */
    create(fields, at) {
      const data = load();
      const card = {
        v: 1,
        id: newCardId(at),
        ...fields,
        createdAt: at,
        updatedAt: at,
      };
      if (card.kind === 'confirm') card.expiresAt = at + CONFIRM_TTL_MS;
      data.cards[card.id] = card;
      save(data);
      return { ...card };
    },

    /** @returns {object|null} the record with expiry applied (and persisted) */
    get(id, at) {
      const data = load();
      const card = Object.prototype.hasOwnProperty.call(data.cards, id) ? data.cards[id] : null;
      if (!card) return null;
      return { ...expireIfDue(data, card, at) };
    },

    /** Merge `patch` into an existing card. THROWS on an unknown id. */
    update(id, patch, at) {
      const data = load();
      const card = Object.prototype.hasOwnProperty.call(data.cards, id) ? data.cards[id] : null;
      if (!card) throw new Error(`card ${id} does not exist`);
      Object.assign(card, patch, { updatedAt: at });
      save(data);
      return { ...card };
    },
  };
}
