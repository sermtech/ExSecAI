/**
 * The WhatsApp store: contacts, chats and messages persisted from Baileys events.
 *
 * WHY THIS EXISTS AT ALL. Baileys is a stateless socket -- it emits events and
 * remembers nothing between restarts, and `makeInMemoryStore` was REMOVED in
 * v7. So a contact list, a chat list and searchable history are not features
 * to switch on; they are state this application has to accumulate itself from
 * events that were already arriving and being dropped on the floor.
 *
 * Everything here runs against a temp file. No socket, no WhatsApp, no
 * DATA_ROOT: the store is fed recorded event payloads shaped like the real
 * ones, which is the only way these assertions can run without a linked phone.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { openWhatsAppStore, extractMessageText, unwrapMessage } from '../scripts/dashboard/server/lib/whatsapp-store.js';

function tempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-store-'));
  return path.join(dir, 'whatsapp.db');
}

const ALICE = '15551230000@s.whatsapp.net';
const BOB = '15559876543@s.whatsapp.net';
const GROUP = '120363000000000000@g.us';

/** Baileys delivers timestamps as number OR as a protobuf Long. Both appear. */
const asLong = (n) => ({ low: n, high: 0, unsigned: false, toNumber: () => n });

function msg(jid, id, text, ts, extra = {}) {
  return {
    key: { remoteJid: jid, id, fromMe: false, ...(extra.participant ? { participant: extra.participant } : {}) },
    messageTimestamp: extra.long ? asLong(ts) : ts,
    pushName: extra.pushName || 'Alice',
    message: { conversation: text },
  };
}

test('the history payload is persisted and survives a reopen', () => {
  const dbPath = tempDb();
  const store = openWhatsAppStore(dbPath);
  store.ingestHistory({
    contacts: [
      { id: ALICE, name: 'Alice Alvarez', notify: 'Alice' },
      { id: BOB, notify: 'Bob' },
    ],
    chats: [
      { id: ALICE, conversationTimestamp: 1700000000 },
      { id: GROUP, name: 'Family', conversationTimestamp: 1700000100 },
    ],
    messages: [msg(ALICE, 'M1', 'first message', 1700000000)],
  });
  store.close();

  // The whole point: a process restart must not lose the address book.
  const reopened = openWhatsAppStore(dbPath);
  assert.equal(reopened.listContacts().length, 2);
  assert.equal(reopened.listChats().length, 2);
  assert.equal(reopened.readChat(ALICE).length, 1);
  reopened.close();
});

test('a group chat is distinguishable from a DM without re-parsing the JID everywhere', () => {
  const store = openWhatsAppStore(tempDb());
  store.ingestHistory({ chats: [{ id: ALICE }, { id: GROUP, name: 'Family' }] });
  const groups = store.listChats({ groupsOnly: true });
  assert.equal(groups.length, 1);
  assert.equal(groups[0].jid, GROUP);
  assert.equal(groups[0].name, 'Family');
  store.close();
});

test('getMessage returns the stored plaintext, and undefined for an unknown key', () => {
  const store = openWhatsAppStore(tempDb());
  store.ingestMessages([msg(ALICE, 'M7', 'the original', 1700000000)]);
  // Baileys hands back exactly what it needs to re-encrypt: the message content.
  assert.deepEqual(store.getMessage({ remoteJid: ALICE, id: 'M7' }), { conversation: 'the original' });
  assert.equal(store.getMessage({ remoteJid: ALICE, id: 'NOPE' }), undefined);
  store.close();
});

test('a message is stored once, however many times the event is replayed', () => {
  const store = openWhatsAppStore(tempDb());
  const m = msg(ALICE, 'DUP', 'only once', 1700000000);
  store.ingestMessages([m]);
  store.ingestMessages([m]);
  // Baileys re-delivers on reconnect; an append-only store would double every
  // message the agent later reads back.
  assert.equal(store.readChat(ALICE).length, 1);
  store.close();
});

test('readChat returns newest first and honours the count', () => {
  const store = openWhatsAppStore(tempDb());
  store.ingestMessages([
    msg(ALICE, 'A', 'oldest', 1700000000),
    msg(ALICE, 'B', 'middle', 1700000100),
    msg(ALICE, 'C', 'newest', 1700000200),
    msg(BOB, 'D', 'other chat', 1700000300),
  ]);
  const recent = store.readChat(ALICE, 2);
  assert.deepEqual(recent.map((m) => m.text), ['newest', 'middle']);
  store.close();
});

test('a protobuf Long timestamp orders the same as a plain number', () => {
  const store = openWhatsAppStore(tempDb());
  store.ingestMessages([
    msg(ALICE, 'L1', 'earlier', 1700000000, { long: true }),
    msg(ALICE, 'L2', 'later', 1700000900),
  ]);
  // A Long stored verbatim sorts as an object and silently scrambles history.
  assert.deepEqual(store.readChat(ALICE).map((m) => m.text), ['later', 'earlier']);
  store.close();
});

test('searchMessages finds a substring across chats', () => {
  const store = openWhatsAppStore(tempDb());
  store.ingestMessages([
    msg(ALICE, 'S1', 'dinner at eight', 1700000000),
    msg(BOB, 'S2', 'what about dinner tomorrow', 1700000100),
    msg(BOB, 'S3', 'unrelated', 1700000200),
  ]);
  const hits = store.searchMessages('dinner');
  assert.equal(hits.length, 2);
  store.close();
});

test('resolveRecipient accepts a phone number in any human format', () => {
  const store = openWhatsAppStore(tempDb());
  store.ingestHistory({ contacts: [{ id: ALICE, name: 'Alice Alvarez' }] });
  for (const input of ['+1 555 123 0000', '15551230000', ALICE]) {
    const r = store.resolveRecipient(input);
    assert.equal(r.jid, ALICE, `failed for ${input}`);
  }
  store.close();
});

test('resolveRecipient matches a contact by name, case-insensitively', () => {
  const store = openWhatsAppStore(tempDb());
  store.ingestHistory({ contacts: [{ id: ALICE, name: 'Alice Alvarez' }] });
  assert.equal(store.resolveRecipient('alice').jid, ALICE);
  store.close();
});

test('AN AMBIGUOUS NAME RESOLVES TO NOTHING AND LISTS THE CANDIDATES', () => {
  const store = openWhatsAppStore(tempDb());
  store.ingestHistory({
    contacts: [
      { id: ALICE, name: 'Alice Alvarez' },
      { id: BOB, name: 'Alice Bertrand' },
    ],
  });
  const r = store.resolveRecipient('alice');
  // Guessing here is how a message reaches the WRONG PERSON from the owner's
  // real number. The caller must be forced to disambiguate.
  assert.equal(r.jid, null);
  assert.equal(r.candidates.length, 2);
  store.close();
});

test('an unknown recipient resolves to nothing rather than a fabricated JID', () => {
  const store = openWhatsAppStore(tempDb());
  const r = store.resolveRecipient('Nobody I Know');
  assert.equal(r.jid, null);
  assert.equal(r.candidates.length, 0);
  store.close();
});

test('resolveChat finds a group by its name, which is not in the address book', () => {
  const store = openWhatsAppStore(tempDb());
  store.ingestHistory({
    contacts: [{ id: ALICE, name: 'Alice Alvarez' }],
    chats: [{ id: GROUP, name: 'Family Trip' }],
  });
  // A group has no contact row, so contact resolution alone cannot reach it --
  // which would make "read my group chat" impossible while looking like a
  // spelling problem.
  assert.equal(store.resolveChat('Family Trip').jid, GROUP);
  assert.equal(store.resolveChat('family').jid, GROUP);
  // And a person still resolves through the same call.
  assert.equal(store.resolveChat('Alice').jid, ALICE);
  store.close();
});

test('resolveChat refuses to guess between a group and a person with similar names', () => {
  const store = openWhatsAppStore(tempDb());
  store.ingestHistory({
    contacts: [{ id: ALICE, name: 'Book Club Anna' }],
    chats: [{ id: GROUP, name: 'Book Club' }],
  });
  const r = store.resolveChat('book club');
  assert.equal(r.jid, null);
  assert.equal(r.candidates.length, 2);
  store.close();
});

test('extractMessageText reads the shapes a real chat produces', () => {
  assert.equal(extractMessageText({ message: { conversation: 'plain' } }), 'plain');
  assert.equal(extractMessageText({ message: { extendedTextMessage: { text: 'reply' } } }), 'reply');
  assert.equal(extractMessageText({ message: { imageMessage: { caption: 'a photo' } } }), 'a photo');
  assert.equal(extractMessageText({ message: {} }), null);
  assert.equal(extractMessageText({}), null);
});

test('unwrapMessage peels every wrapper, up to three levels', () => {
  const inner = { imageMessage: { caption: 'x' } };
  for (const key of ['associatedChildMessage', 'ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2',
    'viewOnceMessageV2Extension', 'documentWithCaptionMessage', 'editedMessage']) {
    assert.equal(unwrapMessage({ [key]: { message: inner } }), inner, key);
  }
  const three = { ephemeralMessage: { message: { viewOnceMessage: { message: { associatedChildMessage: { message: inner } } } } } };
  assert.equal(unwrapMessage(three), inner);
  const plain = { conversation: 'hi' };
  assert.equal(unwrapMessage(plain), plain);
  assert.deepEqual(unwrapMessage(undefined), {});
});

test('extractMessageText finds captions and text inside wrappers', () => {
  assert.equal(extractMessageText({ message: { associatedChildMessage: { message: { imageMessage: { caption: 'album' } } } } }), 'album');
  assert.equal(extractMessageText({ message: { ephemeralMessage: { message: { conversation: 'vanishing' } } } }), 'vanishing');
  assert.equal(extractMessageText({ message: { documentWithCaptionMessage: { message: { documentMessage: { caption: 'doc' } } } } }), 'doc');
});

// ---- Atomic ingest (plan F3) -------------------------------------------------
// node:sqlite cannot bind a plain object, so an object-valued name/pushName makes
// the prepared statement throw mid-batch. Without a transaction the rows before
// it are already stored.
test('ingestChats stores NONE of a batch when a middle row throws', () => {
  const store = openWhatsAppStore(tempDb());
  assert.throws(() => store.ingestChats([
    { id: ALICE, name: 'Alice' },
    { id: BOB, name: { bad: true } },
    { id: GROUP, name: 'Family' },
  ]));
  assert.equal(store.listChats().length, 0);
  store.close();
});

test('ingestContacts stores NONE of a batch when a middle row throws', () => {
  const store = openWhatsAppStore(tempDb());
  assert.throws(() => store.ingestContacts([
    { id: ALICE, name: 'Alice' },
    { id: BOB, name: { bad: true } },
    { id: GROUP, name: 'Family' },
  ]));
  assert.equal(store.listContacts().length, 0);
  store.close();
});

test('ingestMessages stores NONE of a batch when a middle row throws', () => {
  const store = openWhatsAppStore(tempDb());
  const bad = msg(BOB, 'M2', 'two', 1700000001, { pushName: { bad: true } });
  assert.throws(() => store.ingestMessages([msg(ALICE, 'M1', 'one', 1700000000), bad, msg(ALICE, 'M3', 'three', 1700000002)]));
  assert.equal(store.readChat(ALICE).length, 0);
  assert.equal(store.listChats().length, 0);
  store.close();
});

test('ingestHistory is atomic across contacts, chats and messages', () => {
  const store = openWhatsAppStore(tempDb());
  assert.throws(() => store.ingestHistory({
    contacts: [{ id: ALICE, name: 'Alice' }],
    chats: [{ id: ALICE, name: 'Alice' }],
    messages: [msg(ALICE, 'M1', 'one', 1700000000), msg(BOB, 'M2', 'two', 1700000001, { pushName: { bad: true } })],
  }));
  assert.equal(store.listContacts().length, 0);
  assert.equal(store.listChats().length, 0);
  assert.equal(store.readChat(ALICE).length, 0);
  store.close();
});

test('a failed batch does not poison the next one (no dangling transaction)', () => {
  const store = openWhatsAppStore(tempDb());
  assert.throws(() => store.ingestChats([{ id: ALICE, name: { bad: true } }]));
  store.ingestChats([{ id: BOB, name: 'Bob' }]);
  assert.equal(store.listChats().length, 1);
  store.close();
});

test('a 5,000-row ingestChats completes and stores every row', () => {
  const store = openWhatsAppStore(tempDb());
  const chats = Array.from({ length: 5000 }, (_, i) => ({ id: `1555${String(i).padStart(7, '0')}@s.whatsapp.net`, name: `C${i}`, conversationTimestamp: i }));
  store.ingestChats(chats);
  assert.equal(store.listChats({ limit: 10000 }).length, 5000);
  store.close();
});
