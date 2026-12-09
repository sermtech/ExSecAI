/**
 * Does WhatsApp issue this account a QR at all?
 *
 * Drives the REAL `setupWhatsApp` against a throwaway DATA ROOT and a stub
 * channel router -- never the live D:\ExSecAI-Data and never the owner's running
 * dashboard. Nothing is enabled, no message is read or sent; it opens a linking
 * connection, reports what WhatsApp answers, and closes.
 *
 * Read the result like this:
 *   qrCount > 0                  -> WhatsApp will issue codes; scan one to link.
 *   closed 405, qrCount 0        -> handshake refused before any code (client
 *                                   version, IP reputation, or rate limiting).
 *   QR issued but never opens    -> the passkey gate is one explanation; check
 *                                   the phone, since it cannot be observed here.
 *
 * Usage: node test/manual/whatsapp-pairing-probe.mjs [seconds]
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { setupWhatsApp } from '../../scripts/dashboard/server/channels/whatsapp.js';
import { describePairing } from '../../scripts/dashboard/server/lib/whatsapp-pairing.js';

const WAIT_MS = (Number(process.argv[2]) || 60) * 1000;

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-probe-'));
fs.mkdirSync(path.join(dataRoot, 'CONFIG'), { recursive: true });
fs.writeFileSync(
  path.join(dataRoot, 'CONFIG', 'channels-config.json'),
  JSON.stringify({ whatsapp: { enabled: false, session_path: 'CONFIG/whatsapp-session' } }, null, 2)
);
console.log('throwaway data root:', dataRoot);

/** The probe never prompts, so the router only has to exist. */
const stubRouter = {
  registerChannel() { throw new Error('a pairing-only connection must not register a channel'); },
  broadcastUserMessage() { throw new Error('a pairing-only connection must not deliver messages'); },
  prompt() { throw new Error('a pairing-only connection must not prompt'); },
};

const wa = setupWhatsApp(dataRoot, stubRouter);

console.log('starting pairing...\n');
await wa.startPairing();

const deadline = Date.now() + WAIT_MS;
let lastStatus = '';
let lastQrCount = -1;

while (Date.now() < deadline) {
  const s = wa.getPairing();
  if (s.status !== lastStatus || s.qrCount !== lastQrCount) {
    const view = describePairing(s);
    const ts = new Date().toISOString().slice(11, 19);
    console.log(`[${ts}] status=${s.status} qrCount=${s.qrCount}` +
      (s.lastDisconnectCode ? ` code=${s.lastDisconnectCode}` : '') +
      (s.error ? ` error=${s.error}` : ''));
    console.log(`         ${view.headline} -- ${view.detail}\n`);
    lastStatus = s.status;
    lastQrCount = s.qrCount;
  }
  if (wa.getPairing().status === 'paired') break;
  await new Promise((r) => setTimeout(r, 1000));
}

const final = wa.getPairing();
console.log('--- final ---');
console.log(JSON.stringify(final, (k, v) => (k === 'qr' && v ? `${String(v).slice(0, 24)}...` : v), 2));

const credsPath = path.join(dataRoot, 'CONFIG', 'whatsapp-session', 'creds.json');
console.log('creds written:', fs.existsSync(credsPath));

wa.cancelPairing();
console.log('\nVERDICT:', final.qrCount > 0
  ? `WhatsApp issued ${final.qrCount} QR code(s) -- this account CAN be offered a link.`
  : `NO QR was ever issued (last close code ${final.lastDisconnectCode ?? 'none'}) -- refused before the code step.`);
process.exit(0);
