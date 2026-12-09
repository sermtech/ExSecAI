/**
 * The guards on outbound WhatsApp.
 *
 * These run on the SERVER, beside the socket, not in the agent tool. The tool
 * is one caller; a route, a task, or a future surface are others, and a guard
 * that lives in the caller is a guard the next caller does not have.
 *
 * The owner chose to run this on their PRIMARY number and to allow sending to
 * anyone in their address book. That is the widest of the options offered, so
 * these are the compensating controls: a kill switch, a rate limit, a refusal
 * to guess a name, and a confirmation the first time a given recipient comes
 * up. Every decision is appended to an audit file whether it sent or not --
 * a refusal nobody can see is indistinguishable from a message nobody sent.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { createSendGuard } from '../scripts/dashboard/server/lib/whatsapp-send-guard.js';
import { openWhatsAppStore } from '../scripts/dashboard/server/lib/whatsapp-store.js';

const ALICE = '15551230000@s.whatsapp.net';
const BOB = '15559876543@s.whatsapp.net';

/**
 * @param {object} [opts]
 * @param {object} [opts.settings] - the whatsapp_tools block
 * @param {(store: any) => void} [opts.seed]
 * @param {() => string[]} [opts.getOwnJids]
 */
function harness(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-send-'));
  const store = openWhatsAppStore(path.join(dir, 'whatsapp.db'));
  (opts.seed || ((s) => s.ingestHistory({ contacts: [{ id: ALICE, name: 'Alice Alvarez' }] })))(store);
  const auditPath = path.join(dir, 'whatsapp-sent.jsonl');
  let clock = 1_700_000_000_000;
  const guard = createSendGuard({
    store,
    auditPath,
    readSettings: () => ({ send_enabled: true, send_rate_per_minute: 3, ...(opts.settings || {}) }),
    now: () => clock,
    ...(opts.getOwnJids ? { getOwnJids: opts.getOwnJids } : {}),
  });
  return {
    guard,
    store,
    auditPath,
    tick: (ms) => { clock += ms; },
    audit: () => fs.readFileSync(auditPath, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)),
  };
}

test('sending is refused outright while the kill switch is off', () => {
  const h = harness({ settings: { send_enabled: false } });
  const verdict = h.guard.check({ recipient: 'Alice', confirm: true });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.reason, 'send_disabled');
});

test('THE KILL SWITCH IS RE-READ ON EVERY CALL, not captured at construction', () => {
  const h = harness();
  assert.equal(h.guard.check({ recipient: 'Alice', confirm: true }).ok, true);
  // Switching it off mid-session has to take effect without a restart, or the
  // control is a lie at exactly the moment someone reaches for it.
  h.guard._setSettingsForTest({ send_enabled: false, send_rate_per_minute: 3 });
  assert.equal(h.guard.check({ recipient: 'Alice', confirm: true }).reason, 'send_disabled');
});

test('a recipient who is not in the address book is refused', () => {
  const h = harness();
  const verdict = h.guard.check({ recipient: '+15550009999', confirm: true });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.reason, 'unknown_recipient');
  assert.equal(verdict.jid, null);
});

test('AN AMBIGUOUS NAME IS REFUSED WITH ITS CANDIDATES, never resolved to one', () => {
  const h = harness({
    seed: (s) => s.ingestHistory({
      contacts: [{ id: ALICE, name: 'Alice Alvarez' }, { id: BOB, name: 'Alice Bertrand' }],
    }),
  });
  const verdict = h.guard.check({ recipient: 'Alice', confirm: true });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.reason, 'ambiguous_recipient');
  assert.equal(verdict.candidates.length, 2);
});

test('the first message to a recipient needs confirmation; the next does not', () => {
  const h = harness();
  const first = h.guard.check({ recipient: 'Alice' });
  assert.equal(first.ok, false);
  assert.equal(first.reason, 'confirmation_required');
  // The resolved identity comes back WITH the refusal, so the caller can show
  // the owner exactly who it was about to message.
  assert.equal(first.jid, ALICE);
  assert.equal(first.name, 'Alice Alvarez');

  const confirmed = h.guard.check({ recipient: 'Alice', confirm: true });
  assert.equal(confirmed.ok, true);
  h.guard.record(confirmed);

  const later = h.guard.check({ recipient: 'Alice' });
  assert.equal(later.ok, true, 'a recipient already messaged this session should not re-prompt');
});

test('confirmation is remembered per RECIPIENT, not globally', () => {
  const h = harness({
    seed: (s) => s.ingestHistory({
      contacts: [{ id: ALICE, name: 'Alice Alvarez' }, { id: BOB, name: 'Bob Brown' }],
    }),
  });
  h.guard.record(h.guard.check({ recipient: 'Alice', confirm: true }));
  // Confirming Alice must not silently authorise Bob.
  assert.equal(h.guard.check({ recipient: 'Bob' }).reason, 'confirmation_required');
});

test('the rate limit refuses the message past the ceiling', () => {
  const h = harness();
  for (let i = 0; i < 3; i++) {
    const v = h.guard.check({ recipient: 'Alice', confirm: true });
    assert.equal(v.ok, true, `send ${i + 1} should be allowed`);
    h.guard.record(v);
  }
  const over = h.guard.check({ recipient: 'Alice', confirm: true });
  assert.equal(over.ok, false);
  assert.equal(over.reason, 'rate_limited');
});

test('the rate limit is a rolling window, not a permanent cap', () => {
  const h = harness();
  for (let i = 0; i < 3; i++) h.guard.record(h.guard.check({ recipient: 'Alice', confirm: true }));
  assert.equal(h.guard.check({ recipient: 'Alice', confirm: true }).reason, 'rate_limited');
  h.tick(61_000);
  assert.equal(h.guard.check({ recipient: 'Alice', confirm: true }).ok, true, 'the window must expire');
});

test('ONLY RECORDED SENDS COUNT AGAINST THE LIMIT', () => {
  const h = harness();
  // A refused or never-attempted check must not consume quota, or a chatty
  // agent could rate-limit the owner out of their own account without ever
  // sending anything.
  for (let i = 0; i < 10; i++) h.guard.check({ recipient: 'Alice', confirm: true });
  assert.equal(h.guard.check({ recipient: 'Alice', confirm: true }).ok, true);
});

test('every decision is audited, refusals included', () => {
  const h = harness();
  h.guard.record(h.guard.check({ recipient: 'Alice', confirm: true }), { text: 'hello there' });
  h.guard.record(h.guard.check({ recipient: '+15550009999', confirm: true }), { text: 'to a stranger' });

  const lines = h.audit();
  assert.equal(lines.length, 2);
  assert.equal(lines[0].ok, true);
  assert.equal(lines[0].jid, ALICE);
  assert.equal(lines[1].ok, false);
  assert.equal(lines[1].reason, 'unknown_recipient');
});

test('the audit records the message length, NOT the message', () => {
  const h = harness();
  h.guard.record(h.guard.check({ recipient: 'Alice', confirm: true }), { text: 'a private thing' });
  const line = h.audit()[0];
  // The archive already holds the conversation; a second plaintext copy in a
  // log nobody prunes is a gratuitous place for it to leak from.
  assert.equal(line.textLength, 15);
  assert.equal(line.text, undefined);
});

const OWN_PHONE = '15555550100@s.whatsapp.net';
const OWN_LID = '45200000000001@lid';
const own = () => [OWN_PHONE, OWN_LID];

test("THE OWNER'S OWN PHONE JID NEEDS NO CONFIRMATION", () => {
  // Messaging yourself is the attachment path's main use; a confirm round-trip
  // to reach your own chat protects nobody. Self has no contact row either,
  // and is not the stranger the address-book rule exists to stop.
  const h = harness({ getOwnJids: own });
  const v = h.guard.check({ recipient: OWN_PHONE });
  assert.equal(v.ok, true);
  assert.equal(v.jid, OWN_PHONE);
});

test("the owner's own LID needs no confirmation either", () => {
  const h = harness({ getOwnJids: own });
  assert.equal(h.guard.check({ recipient: OWN_LID }).ok, true);
});

test("THE KILL SWITCH STILL REFUSES THE OWNER'S OWN CHAT", () => {
  const h = harness({ settings: { send_enabled: false }, getOwnJids: own });
  assert.equal(h.guard.check({ recipient: OWN_PHONE }).reason, 'send_disabled');
});

test('sends to self still count against the rate limit', () => {
  const h = harness({ getOwnJids: own });
  for (let i = 0; i < 3; i++) h.guard.record(h.guard.check({ recipient: OWN_PHONE }));
  assert.equal(h.guard.check({ recipient: OWN_PHONE }).reason, 'rate_limited');
});

test('knowing the own jids does not pre-confirm anyone else', () => {
  const h = harness({ getOwnJids: own });
  assert.equal(h.guard.check({ recipient: 'Alice' }).reason, 'confirmation_required');
  assert.equal(h.guard.check({ recipient: '+15550009999', confirm: true }).reason, 'unknown_recipient');
});

test("the audit records a file's kind, name and size, never its bytes", () => {
  const h = harness();
  h.guard.record(h.guard.check({ recipient: 'Alice', confirm: true }),
    { kind: 'image', fileName: 'photo.jpg', bytes: 1234, text: 'a caption' });
  const line = h.audit()[0];
  assert.equal(line.kind, 'image');
  assert.equal(line.fileName, 'photo.jpg');
  assert.equal(line.bytes, 1234);
  assert.equal(line.textLength, 9);
  assert.equal(line.text, undefined);
});

// allowUnknown: the owner may approve ONE request to a stranger's phone number.
// It lifts the known-contact rule only; every other gate still stands.
const STRANGER = '+15550009999';
const STRANGER_JID = '15550009999@s.whatsapp.net';

test('a stranger WITHOUT allowUnknown is still refused as unknown_recipient', () => {
  const h = harness();
  const v = h.guard.check({ recipient: STRANGER, confirm: true, allowUnknown: false });
  assert.equal(v.reason, 'unknown_recipient');
  assert.equal(v.allowUnknown, undefined);
});

test('A STRANGER WITH allowUnknown STILL NEEDS CONFIRMATION the first time', () => {
  const h = harness();
  const v = h.guard.check({ recipient: STRANGER, allowUnknown: true });
  assert.equal(v.ok, false);
  assert.equal(v.reason, 'confirmation_required');
  assert.equal(v.jid, STRANGER_JID);
  assert.equal(v.allowUnknown, true);
});

test('a stranger with allowUnknown AND confirm is allowed, and the audit says the override was used', () => {
  const h = harness();
  const v = h.guard.check({ recipient: STRANGER, confirm: true, allowUnknown: true });
  assert.equal(v.ok, true);
  assert.equal(v.jid, STRANGER_JID);
  h.guard.record(v, { text: 'hi' });
  const line = h.audit()[0];
  assert.equal(line.ok, true);
  assert.equal(line.allowUnknown, true);
});

test('the override is per REQUEST: the next send to that stranger without it is refused', () => {
  const h = harness();
  h.guard.record(h.guard.check({ recipient: STRANGER, confirm: true, allowUnknown: true }));
  assert.equal(h.guard.check({ recipient: STRANGER, confirm: true }).reason, 'unknown_recipient');
});

test('a known contact is unchanged by allowUnknown, and its audit line carries no override', () => {
  const h = harness();
  assert.equal(h.guard.check({ recipient: 'Alice', allowUnknown: true }).reason, 'confirmation_required');
  const v = h.guard.check({ recipient: 'Alice', confirm: true, allowUnknown: true });
  assert.equal(v.ok, true);
  assert.equal(v.allowUnknown, undefined);
  h.guard.record(v);
  assert.equal('allowUnknown' in h.audit()[0], false);
});

test('THE KILL SWITCH WINS OVER allowUnknown', () => {
  const h = harness({ settings: { send_enabled: false } });
  assert.equal(h.guard.check({ recipient: STRANGER, confirm: true, allowUnknown: true }).reason, 'send_disabled');
});

test('allowUnknown never opens a group, LID or broadcast JID', () => {
  const h = harness();
  for (const jid of ['120363000000000000@g.us', '99999999999999@lid', 'status@broadcast']) {
    assert.equal(h.guard.check({ recipient: jid, confirm: true, allowUnknown: true }).reason, 'unknown_recipient', jid);
  }
});

test('allowUnknown does not bypass the rate limit', () => {
  const h = harness();
  for (let i = 0; i < 3; i++) h.guard.record(h.guard.check({ recipient: 'Alice', confirm: true }));
  assert.equal(h.guard.check({ recipient: STRANGER, confirm: true, allowUnknown: true }).reason, 'rate_limited');
});

test('allowUnknown does not resolve an ambiguous name', () => {
  const h = harness({
    seed: (s) => s.ingestHistory({
      contacts: [{ id: ALICE, name: 'Alice Alvarez' }, { id: BOB, name: 'Alice Bertrand' }],
    }),
  });
  assert.equal(h.guard.check({ recipient: 'Alice', confirm: true, allowUnknown: true }).reason, 'ambiguous_recipient');
});

test('an action on a sent message is audited with its action and message id; a plain send line is unchanged', () => {
  const h = harness();
  h.guard.record(h.guard.check({ recipient: 'Alice', confirm: true }), { text: 'hi' });
  h.guard.record(h.guard.check({ recipient: 'Alice', confirm: true }), { action: 'delete', messageId: 'MSG1' });
  const [plain, acted] = h.audit();
  assert.equal('action' in plain, false);
  assert.equal('messageId' in plain, false);
  assert.equal(acted.action, 'delete');
  assert.equal(acted.messageId, 'MSG1');
});
