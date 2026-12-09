/**
 * Persistent store for WhatsApp contacts, chats and messages.
 *
 * Baileys is a stateless socket: it emits events and remembers NOTHING between
 * restarts, and `makeInMemoryStore` was removed in v7. The contact list, the
 * chat list and the message history are therefore not capabilities to enable
 * but state this application has to accumulate itself -- from events
 * (`messaging-history.set`, `contacts.upsert`, `chats.upsert`,
 * `messages.upsert`) that the channel was already receiving and discarding.
 *
 * Storage is `node:sqlite`, which is built into Node 22 and needs no flag on
 * v22.17 (it prints one ExperimentalWarning at open). That keeps a searchable
 * archive out of a native dependency: `better-sqlite3` would add a build
 * toolchain on Windows, and a JSON file would have to be read whole to answer
 * "what did Alice say about dinner".
 *
 * PRIVACY: this file is a plaintext archive of the owner's private
 * conversations. It lives under DATA_ROOT/MEMORY (the path is defined once, in
 * `workspace-context.js`) and is never written to the repo.
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'fs';
import path from 'path';
import { jidDigits } from './whatsapp-pairing.js';

/**
 * Pull the human-readable text out of a Baileys message.
 *
 * ONE DEFINITION SITE: `channels/whatsapp.js` imports this rather than keeping
 * its own copy. The two had already drifted apart once in this codebase's
 * history for the JID parser, and a text extractor that disagrees with itself
 * means the agent reads a different message than the one it replies to.
 *
 * @param {any} msg - Baileys WAMessage (or anything shaped like one)
 * @returns {string|null}
 */
export function extractMessageText(msg) {
  const m = unwrapMessage(msg?.message);
  return m.conversation
    || m.extendedTextMessage?.text
    || m.imageMessage?.caption
    || m.documentMessage?.caption
    || m.videoMessage?.caption
    || null;
}

// Each of these wraps `{ message: {...} }` around the real message. KEEP EQUAL to
// the Python twin: WRAPPERS in C:/Users/user/.pi/agent/skills/owner-whatsapp/wa.py.
const WRAPPER_KEYS = [
  'associatedChildMessage',
  'ephemeralMessage',
  'viewOnceMessage',
  'viewOnceMessageV2',
  'viewOnceMessageV2Extension',
  'documentWithCaptionMessage',
  'editedMessage',
];
const MAX_WRAPPER_DEPTH = 3;

/**
 * Peel album-child, ephemeral, view-once, document-with-caption and edited
 * wrappers (up to three levels) and return the inner message object. The
 * routing handler classifies THIS, so an album photo or a view-once video is
 * seen as the plain imageMessage/videoMessage it is.
 *
 * @param {any} message - the `.message` of a Baileys WAMessage
 * @returns {any} the inner message object, `{}` when there is none
 */
export function unwrapMessage(message) {
  let m = message || {};
  for (let depth = 0; depth < MAX_WRAPPER_DEPTH; depth++) {
    const key = WRAPPER_KEYS.find((k) => m[k]?.message);
    if (!key) break;
    m = m[key].message;
  }
  return m;
}

/**
 * Baileys timestamps arrive as a number OR as a protobuf Long. Stored verbatim,
 * a Long sorts as an object and silently scrambles the order of history.
 * @param {any} ts
 * @returns {number}
 */
function toEpochSeconds(ts) {
  if (ts == null) return 0;
  if (typeof ts === 'number') return ts;
  if (typeof ts === 'string') return Number(ts) || 0;
  if (typeof ts.toNumber === 'function') return ts.toNumber();
  if (typeof ts.low === 'number') return ts.low;
  return 0;
}

/** @param {string} jid */
function isGroupJid(jid) {
  return String(jid || '').endsWith('@g.us');
}

/**
 * Open (creating if needed) the WhatsApp store.
 * @param {string} dbPath - absolute path to the SQLite file
 */
export function openWhatsAppStore(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  // WAL + NORMAL: one fsync per COMMIT instead of per row. WAL adds -wal/-shm
  // sidecar files beside the db; read-only readers (wa.py) still work.
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS contacts (
      jid TEXT PRIMARY KEY,
      name TEXT,
      notify TEXT,
      updated_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS chats (
      jid TEXT PRIMARY KEY,
      name TEXT,
      is_group INTEGER NOT NULL DEFAULT 0,
      last_message_at INTEGER,
      updated_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS messages (
      jid TEXT NOT NULL,
      id TEXT NOT NULL,
      from_me INTEGER NOT NULL DEFAULT 0,
      sender TEXT,
      push_name TEXT,
      ts INTEGER NOT NULL DEFAULT 0,
      text TEXT,
      raw TEXT,
      PRIMARY KEY (jid, id)
    );
    CREATE INDEX IF NOT EXISTS messages_by_chat ON messages (jid, ts DESC);
  `);

  // Re-delivery is normal, not exceptional: Baileys replays messages on every
  // reconnect. Upsert everywhere, so the archive the agent reads back is not
  // three copies of the same conversation.
  const putContact = db.prepare(`
    INSERT INTO contacts (jid, name, notify, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(jid) DO UPDATE SET
      name = COALESCE(excluded.name, contacts.name),
      notify = COALESCE(excluded.notify, contacts.notify),
      updated_at = excluded.updated_at
  `);
  const putChat = db.prepare(`
    INSERT INTO chats (jid, name, is_group, last_message_at, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(jid) DO UPDATE SET
      name = COALESCE(excluded.name, chats.name),
      is_group = excluded.is_group,
      last_message_at = MAX(COALESCE(excluded.last_message_at, 0), COALESCE(chats.last_message_at, 0)),
      updated_at = excluded.updated_at
  `);
  const putMessage = db.prepare(`
    INSERT INTO messages (jid, id, from_me, sender, push_name, ts, text, raw) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(jid, id) DO UPDATE SET
      text = COALESCE(excluded.text, messages.text),
      raw = COALESCE(excluded.raw, messages.raw),
      ts = excluded.ts
  `);

  const now = () => Math.floor(Date.now() / 1000);

  /**
   * Run fn in ONE transaction: all of a batch is stored or none of it. Never
   * nest -- ingestHistory calls the *Rows cores inside its own transaction.
   * @param {() => void} fn
   */
  function inTransaction(fn) {
    db.exec('BEGIN');
    try {
      fn();
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  /** @param {any[]} contacts */
  function putContacts(contacts) {
    for (const c of contacts) {
      if (!c?.id) continue;
      putContact.run(c.id, c.name ?? c.verifiedName ?? null, c.notify ?? null, now());
    }
  }

  /** @param {any[]} chats */
  function putChats(chats) {
    for (const c of chats) {
      if (!c?.id) continue;
      putChat.run(
        c.id,
        c.name ?? c.subject ?? null,
        isGroupJid(c.id) ? 1 : 0,
        toEpochSeconds(c.conversationTimestamp),
        now()
      );
    }
  }

  /** @param {any[]} messages */
  function putMessages(messages) {
    for (const m of messages) {
      const jid = m?.key?.remoteJid;
      const id = m?.key?.id;
      if (!jid || !id) continue;
      const ts = toEpochSeconds(m.messageTimestamp);
      putMessage.run(
        jid,
        id,
        m.key.fromMe ? 1 : 0,
        m.key.participant ?? null,
        m.pushName ?? null,
        ts,
        extractMessageText(m),
        m.message ? JSON.stringify(m.message) : null
      );
      // A chat the owner has never opened still needs a row, or the message is
      // unreachable from listChats.
      putChat.run(jid, null, isGroupJid(jid) ? 1 : 0, ts, now());
    }
  }

  /** @param {any[]} contacts */
  const ingestContacts = (contacts = []) => inTransaction(() => putContacts(contacts));
  /** @param {any[]} chats */
  const ingestChats = (chats = []) => inTransaction(() => putChats(chats));
  /** @param {any[]} messages */
  const ingestMessages = (messages = []) => inTransaction(() => putMessages(messages));

  return {
    ingestContacts,
    ingestChats,
    ingestMessages,

    /**
     * Handle a `messaging-history.set` payload (chats + contacts + messages).
     * @param {{contacts?: any[], chats?: any[], messages?: any[]}} payload
     */
    ingestHistory(payload = {}) {
      inTransaction(() => {
        putContacts(payload.contacts || []);
        putChats(payload.chats || []);
        putMessages(payload.messages || []);
      });
    },

    /**
     * The `getMessage` callback Baileys needs to re-encrypt a failed decrypt.
     * Returns the message CONTENT, which is what it re-encrypts.
     * @param {{remoteJid?: string|null, id?: string|null}} key
     */
    getMessage(key) {
      if (!key?.remoteJid || !key?.id) return undefined;
      const row = db.prepare('SELECT raw FROM messages WHERE jid = ? AND id = ?').get(key.remoteJid, key.id);
      if (!row?.raw) return undefined;
      try {
        return JSON.parse(String(row.raw));
      } catch {
        return undefined;
      }
    },

    /** @param {{query?: string, limit?: number}} [opts] */
    listContacts(opts = {}) {
      const limit = opts.limit || 500;
      if (opts.query) {
        return db.prepare(`
          SELECT jid, name, notify FROM contacts
          WHERE LOWER(COALESCE(name, '')) LIKE ? OR LOWER(COALESCE(notify, '')) LIKE ? OR jid LIKE ?
          ORDER BY COALESCE(name, notify, jid) LIMIT ?
        `).all(`%${opts.query.toLowerCase()}%`, `%${opts.query.toLowerCase()}%`, `%${opts.query}%`, limit);
      }
      return db.prepare('SELECT jid, name, notify FROM contacts ORDER BY COALESCE(name, notify, jid) LIMIT ?').all(limit);
    },

    /** @param {{groupsOnly?: boolean, limit?: number}} [opts] */
    listChats(opts = {}) {
      const limit = opts.limit || 200;
      const where = opts.groupsOnly ? 'WHERE is_group = 1' : '';
      return db.prepare(`
        SELECT c.jid AS jid,
               COALESCE(c.name, ct.name, ct.notify) AS name,
               c.is_group AS isGroup,
               c.last_message_at AS lastMessageAt
        FROM chats c LEFT JOIN contacts ct ON ct.jid = c.jid
        ${where}
        ORDER BY COALESCE(c.last_message_at, 0) DESC LIMIT ?
      `).all(limit);
    },

    /**
     * Most recent messages in a chat, NEWEST FIRST.
     * @param {string} jid
     * @param {number} [count]
     */
    readChat(jid, count = 50) {
      return db.prepare(`
        SELECT jid, id, from_me AS fromMe, sender, push_name AS pushName, ts, text
        FROM messages WHERE jid = ? ORDER BY ts DESC, id DESC LIMIT ?
      `).all(jid, count);
    },

    /**
     * @param {string} query
     * @param {number} [limit]
     */
    searchMessages(query, limit = 50) {
      return db.prepare(`
        SELECT jid, id, from_me AS fromMe, push_name AS pushName, ts, text
        FROM messages WHERE text IS NOT NULL AND LOWER(text) LIKE ?
        ORDER BY ts DESC LIMIT ?
      `).all(`%${String(query).toLowerCase()}%`, limit);
    },

    /**
     * Turn what a person typed into a JID -- a raw JID, a phone number in any
     * human format, or a contact name.
     *
     * A NAME THAT MATCHES SEVERAL CONTACTS RESOLVES TO NOTHING. Picking the
     * first match is how a message reaches the wrong person from the owner's
     * real number, and the caller cannot tell a guess from a match unless this
     * refuses to guess.
     *
     * @param {string} input
     * @returns {{jid: string|null, name: string|null, candidates: Array<{jid: string, name: string|null}>}}
     */
    resolveRecipient(input) {
      const raw = String(input || '').trim();
      if (!raw) return { jid: null, name: null, candidates: [] };

      const known = (jid) => {
        const row = db.prepare('SELECT jid, COALESCE(name, notify) AS name FROM contacts WHERE jid = ?').get(jid);
        return row ? { jid: String(row.jid), name: row.name ? String(row.name) : null, candidates: [] } : null;
      };

      // A full JID, or a phone number in any of the shapes people type.
      if (raw.includes('@')) return known(raw) || { jid: raw, name: null, candidates: [] };
      const digits = jidDigits(raw.replace(/[\s()-]/g, ''));
      if (/^\d{6,}$/.test(digits)) {
        const jid = `${digits}@s.whatsapp.net`;
        return known(jid) || { jid, name: null, candidates: [] };
      }

      const matches = db.prepare(`
        SELECT jid, COALESCE(name, notify) AS name FROM contacts
        WHERE LOWER(COALESCE(name, '')) LIKE ? OR LOWER(COALESCE(notify, '')) LIKE ?
        ORDER BY COALESCE(name, notify) LIMIT 10
      `).all(`%${raw.toLowerCase()}%`, `%${raw.toLowerCase()}%`)
        .map((r) => ({ jid: String(r.jid), name: r.name ? String(r.name) : null }));

      if (matches.length === 1) return { jid: matches[0].jid, name: matches[0].name, candidates: [] };
      return { jid: null, name: null, candidates: matches };
    },

    /**
     * Resolve anything the owner might call a conversation: a JID, a phone
     * number, a contact name, or a GROUP SUBJECT. Groups have no contact row,
     * so contact lookup alone cannot reach them -- and the failure reads like
     * a misspelling rather than a missing lookup.
     *
     * Ambiguity refuses here for the same reason it refuses in
     * `resolveRecipient`: the caller cannot tell a guess from a match.
     *
     * @param {string} input
     * @returns {{jid: string|null, name: string|null, candidates: Array<{jid: string, name: string|null}>}}
     */
    resolveChat(input) {
      const asContact = this.resolveRecipient(input);
      const raw = String(input || '').trim();
      if (!raw) return { jid: null, name: null, candidates: [] };
      // A JID or phone number is unambiguous -- take it without consulting chats.
      if (asContact.jid && (raw.includes('@') || /^[\d\s()+-]{6,}$/.test(raw))) return asContact;

      const chatMatches = db.prepare(`
        SELECT jid, name FROM chats
        WHERE name IS NOT NULL AND LOWER(name) LIKE ? LIMIT 10
      `).all(`%${raw.toLowerCase()}%`)
        .map((r) => ({ jid: String(r.jid), name: r.name ? String(r.name) : null }));

      const all = [...chatMatches];
      for (const c of asContact.jid
        ? [{ jid: asContact.jid, name: asContact.name }]
        : asContact.candidates) {
        if (!all.some((m) => m.jid === c.jid)) all.push(c);
      }

      if (all.length === 1) return { jid: all[0].jid, name: all[0].name, candidates: [] };
      return { jid: null, name: null, candidates: all };
    },

    close() {
      db.close();
    },
  };
}
