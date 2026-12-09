/**
 * The options this channel hands to Baileys, which nothing else pins.
 *
 * Three of them are defaults that are WRONG for a personal account, and each
 * one presents as something other than a config mistake:
 *
 * - `markOnlineOnConnect` defaults to TRUE. WhatsApp treats an active web
 *   session as a foreground device and the primary PHONE STOPS SENDING PUSH
 *   NOTIFICATIONS. Linking the assistant would silently deafen the owner's
 *   phone, and it reads as "my phone is broken", not as "I linked a device".
 * - `getMessage` is how Baileys retrieves a plaintext to re-encrypt when a
 *   decrypt fails. Without it, retries silently fail and RECIPIENTS see
 *   "This message took a while" -- a defect visible only to the other party.
 * - `syncFullHistory` defaults to TRUE. Left implicit, the amount of the
 *   owner's private history that lands on disk is decided by a library
 *   default rather than by us. It is set explicitly so the choice is read
 *   from the code and not inferred from Baileys' release notes.
 *
 * Baileys is injected because asserting these against the real one would
 * open a socket to WhatsApp; the point here is the options object, which is
 * fully determined before any network call.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { setupWhatsApp } from '../scripts/dashboard/server/channels/whatsapp.js';

/**
 * A throwaway data root with the channel disabled, so nothing connects at
 * boot and the test drives `startPairing()` explicitly.
 */
function tempRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-config-'));
  fs.mkdirSync(path.join(dir, 'CONFIG'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'CONFIG', 'channels-config.json'),
    JSON.stringify({ whatsapp: { enabled: false, session_path: 'CONFIG/whatsapp-session' } })
  );
  return dir;
}

/**
 * A Baileys stand-in that records the options and never touches the network.
 * It also keeps the registered event handlers so a test can FIRE them, which
 * is the only way to show the store is wired to the socket rather than merely
 * constructed beside it.
 */
function fakeBaileys() {
  const calls = [];
  const handlers = new Map();
  const socket = {
    ev: {
      on: (event, fn) => {
        if (!handlers.has(event)) handlers.set(event, []);
        handlers.get(event).push(fn);
      },
    },
    user: undefined,
    end: () => {},
    sendMessage: async () => {},
    sendPresenceUpdate: async () => {},
  };
  const emit = (event, payload) => {
    for (const fn of handlers.get(event) || []) fn(payload);
  };
  return {
    calls,
    emit,
    handlers,
    deps: {
      makeWASocket: (opts) => { calls.push(opts); return socket; },
      fetchLatestBaileysVersion: async () => ({ version: [2, 3000, 1043857760] }),
    },
  };
}

const noopRouter = { registerChannel: () => {}, broadcastUserMessage: () => {}, prompt: async () => {} };

async function connectOnce() {
  const dir = tempRoot();
  const { calls, deps } = fakeBaileys();
  const wa = setupWhatsApp(dir, noopRouter, { baileys: deps });
  await wa.startPairing();
  wa.stop();
  assert.equal(calls.length, 1, 'expected exactly one socket to be opened');
  return calls[0];
}

test('the phone keeps its push notifications -- markOnlineOnConnect is off', async () => {
  const opts = await connectOnce();
  assert.equal(
    opts.markOnlineOnConnect, false,
    'Baileys defaults this to true, which stops the owner\'s phone from ringing'
  );
});

test('a failed decrypt can be retried -- getMessage is supplied', async () => {
  const opts = await connectOnce();
  assert.equal(typeof opts.getMessage, 'function', 'without this, recipients see "This message took a while"');
});

test('getMessage answers undefined for a message we have never seen', async () => {
  const opts = await connectOnce();
  const result = await opts.getMessage({ remoteJid: '1555@s.whatsapp.net', id: 'NOPE' });
  assert.equal(result, undefined, 'an unknown key must resolve, not throw -- Baileys calls this mid-decrypt');
});

test('how much private history lands on disk is OUR decision, stated explicitly', async () => {
  const opts = await connectOnce();
  assert.equal(opts.syncFullHistory, false, 'left implicit, Baileys defaults it to true');
});

test('recent history is synced and only the FULL sync is refused', async () => {
  // Baileys rc.9 replaces an absent `shouldSyncHistoryMessage` with
  // `() => !!syncFullHistory`, so `syncFullHistory: false` alone discarded
  // EVERY history notification -- the recent sync and its contacts included.
  // Measured 2026-10-02 on the first real link: 0 contacts, 1 chat.
  const opts = await connectOnce();
  const { proto } = await import('@whiskeysockets/baileys');
  const T = proto.HistorySync.HistorySyncType;
  assert.equal(typeof opts.shouldSyncHistoryMessage, 'function', 'absent, Baileys derives it from syncFullHistory and syncs nothing');
  for (const kept of [T.INITIAL_BOOTSTRAP, T.RECENT, T.PUSH_NAME, T.ON_DEMAND]) {
    assert.equal(opts.shouldSyncHistoryMessage({ syncType: kept }), true, `syncType ${kept} must be kept`);
  }
  assert.equal(opts.shouldSyncHistoryMessage({ syncType: T.FULL }), false, 'the full archive stays off disk');
});

test('the client version still comes from the live fetch, not the bundled default', async () => {
  const opts = await connectOnce();
  assert.deepEqual(
    opts.version, [2, 3000, 1043857760],
    'a stale version is refused with 405 before any QR is issued'
  );
});

/**
 * A store that exists but is subscribed to nothing is the defect this codebase
 * repeats most often: a fully-built capability behind a control that was never
 * connected. These tests fire the real Baileys event names at the channel and
 * then look in the archive.
 */
test('the initial history sync reaches the archive', async () => {
  const dir = tempRoot();
  const fake = fakeBaileys();
  const wa = setupWhatsApp(dir, noopRouter, { baileys: fake.deps });
  await wa.startPairing();

  fake.emit('messaging-history.set', {
    contacts: [{ id: '15551230000@s.whatsapp.net', name: 'Alice Alvarez' }],
    chats: [{ id: '120363000000000000@g.us', name: 'Family', conversationTimestamp: 1700000000 }],
    messages: [],
  });

  assert.equal(wa.store.listContacts().length, 1, 'contacts.length -- the address book never arrived');
  assert.equal(wa.store.listChats({ groupsOnly: true })[0].name, 'Family');
  wa.stop();
});

test('an incoming message is archived even from a sender the router ignores', async () => {
  const dir = tempRoot();
  const fake = fakeBaileys();
  const wa = setupWhatsApp(dir, noopRouter, { baileys: fake.deps });
  await wa.startPairing();

  // Nobody is on the allowlist, so the ROUTING path discards this. The archive
  // is a different question from "should the agent reply", and conflating the
  // two is what left the owner unable to read their own chats.
  fake.emit('messages.upsert', {
    type: 'notify',
    messages: [{
      key: { remoteJid: '15551230000@s.whatsapp.net', id: 'X1', fromMe: false },
      messageTimestamp: 1700000500,
      pushName: 'Alice',
      message: { conversation: 'archived anyway' },
    }],
  });

  const chat = wa.store.readChat('15551230000@s.whatsapp.net');
  assert.equal(chat.length, 1);
  assert.equal(chat[0].text, 'archived anyway');
  wa.stop();
});

test('the owner\'s OWN replies are archived -- half of every conversation', async () => {
  const dir = tempRoot();
  const fake = fakeBaileys();
  const wa = setupWhatsApp(dir, noopRouter, { baileys: fake.deps });
  await wa.startPairing();

  fake.emit('messages.upsert', {
    type: 'notify',
    messages: [{
      key: { remoteJid: '15551230000@s.whatsapp.net', id: 'MINE', fromMe: true },
      messageTimestamp: 1700000600,
      message: { conversation: 'what I said back' },
    }],
  });

  const chat = wa.store.readChat('15551230000@s.whatsapp.net');
  assert.equal(chat.length, 1, 'fromMe is dropped by the router on purpose; the archive must keep it');
  assert.equal(chat[0].fromMe, 1);
  wa.stop();
});

test('getMessage resolves a real stored message through the socket option', async () => {
  const dir = tempRoot();
  const fake = fakeBaileys();
  const wa = setupWhatsApp(dir, noopRouter, { baileys: fake.deps });
  await wa.startPairing();

  fake.emit('messages.upsert', {
    type: 'notify',
    messages: [{
      key: { remoteJid: '15551230000@s.whatsapp.net', id: 'RETRY', fromMe: true },
      messageTimestamp: 1700000700,
      message: { conversation: 'resend me' },
    }],
  });

  // Exactly the call Baileys makes when a decrypt fails.
  const opts = fake.calls[0];
  const recovered = await opts.getMessage({ remoteJid: '15551230000@s.whatsapp.net', id: 'RETRY' });
  assert.deepEqual(recovered, { conversation: 'resend me' });
  wa.stop();
});
