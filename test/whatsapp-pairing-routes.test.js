/**
 * The HTTP contract behind the Settings > WhatsApp "Link device" panel.
 *
 * The channel itself is stubbed: what is pinned here is the wiring the panel
 * depends on and that nothing else covers -- the LAZY channel accessor (the
 * channel is built after the routes are mounted, so a non-lazy reference is
 * `undefined` forever), the 503 that distinguishes "not wired" from "cannot
 * link", and the fact that the QR reaches the browser as a rendered image
 * rather than as the raw Baileys string, which no browser can display.
 */
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import channelsRouter from '../scripts/dashboard/server/routes/realtime/channels.js';
import { IDLE_PAIRING, reducePairing } from '../scripts/dashboard/server/lib/whatsapp-pairing.js';

const servers = [];
after(() => { for (const s of servers) s.close(); });

/**
 * @param {() => object|null} getWhatsApp
 */
function harness(getWhatsApp) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-pairing-'));
  fs.writeFileSync(path.join(dir, 'channels-config.json'), JSON.stringify({ whatsapp: { enabled: false } }));

  const app = express();
  app.use(express.json());
  app.use('/api/channels', channelsRouter(dir, dir, { getWhatsApp }));

  const server = app.listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}/api/channels`;
  return { base, dir };
}

/** A stub channel that records the calls the panel's three buttons make. */
function stubChannel(state = IDLE_PAIRING) {
  const calls = [];
  return {
    calls,
    startPairing: async () => { calls.push('start'); return state; },
    cancelPairing: () => { calls.push('cancel'); return IDLE_PAIRING; },
    getPairing: () => { calls.push('get'); return state; },
  };
}

test('the channel is resolved PER REQUEST, not at mount time', async () => {
  // This is the whole reason the accessor is a function. `server/index.js`
  // mounts the routes ~340 lines before it creates the channel, so a value
  // passed at mount time is `undefined` for the life of the process and the
  // panel reports "not initialised" no matter how healthy the channel is.
  let channel = null;
  const { base } = harness(() => channel);

  const before = await fetch(`${base}/whatsapp/pairing`);
  assert.strictEqual(before.status, 503, 'before the channel exists the panel must be told so');

  channel = stubChannel();
  const after_ = await fetch(`${base}/whatsapp/pairing`);
  assert.strictEqual(after_.status, 200, 'the SAME mounted router must now see the channel');
});

test('a missing channel is a 503, never an empty pairing state', async () => {
  const { base } = harness(() => null);
  const res = await fetch(`${base}/whatsapp/pairing`);
  const body = await res.json();

  assert.strictEqual(res.status, 503);
  assert.strictEqual(body.ok, false);
  assert.match(body.error, /not initialised/i);
  assert.strictEqual(body.state, undefined,
    'an idle-looking state here would read as "your account cannot link"');
});

test('a QR reaches the browser as a rendered image, plus the state that explains it', async () => {
  const withQr = reducePairing(
    reducePairing(IDLE_PAIRING, { type: 'start' }, 1),
    { type: 'qr', qr: '2@abcdef,ghijkl,mnopqr=' },
    2
  );
  const { base } = harness(() => stubChannel(withQr));

  const res = await fetch(`${base}/whatsapp/pairing`);
  const body = await res.json();

  assert.strictEqual(res.status, 200);
  assert.match(body.qrDataUrl, /^data:image\/png;base64,/,
    'the raw Baileys string is not something a browser can render');
  assert.strictEqual(body.state.status, 'awaiting_scan');
  assert.strictEqual(body.view.headline, 'Scan this code');
});

test('no QR means no image, not a broken one', async () => {
  const { base } = harness(() => stubChannel(IDLE_PAIRING));
  const body = await (await fetch(`${base}/whatsapp/pairing`)).json();
  assert.strictEqual(body.qrDataUrl, null);
  assert.strictEqual(body.view.tone, 'neutral');
});

test('POST starts pairing and DELETE cancels it', async () => {
  const channel = stubChannel();
  const { base } = harness(() => channel);

  const started = await fetch(`${base}/whatsapp/pairing`, { method: 'POST' });
  assert.strictEqual(started.status, 200);
  assert.ok(channel.calls.includes('start'), 'POST must actually open a connection');

  const cancelled = await fetch(`${base}/whatsapp/pairing`, { method: 'DELETE' });
  assert.strictEqual(cancelled.status, 200);
  assert.ok(channel.calls.includes('cancel'));
});

test('the session-status route reports the number in one format', async () => {
  // Same parser as the pairing panel (`phoneFromJid`); it used to be open-coded
  // here and drop the device suffix by hand.
  const { base, dir } = harness(() => stubChannel());
  const sessionDir = path.join(dir, 'wa-session');
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.writeFileSync(
    path.join(sessionDir, 'creds.json'),
    JSON.stringify({ me: { id: '15551234567:22@s.whatsapp.net', name: 'Owner' } })
  );
  fs.writeFileSync(
    path.join(dir, 'channels-config.json'),
    JSON.stringify({ whatsapp: { enabled: false, session_path: 'wa-session' } })
  );

  const body = await (await fetch(`${base}/whatsapp/test`, { method: 'POST' })).json();
  assert.strictEqual(body.connection.phone_number, '+15551234567');
  assert.strictEqual(body.connection.connected, true);
});
