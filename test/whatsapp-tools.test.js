/**
 * The WhatsApp read tools the agent is given.
 *
 * Two things are pinned here that nothing else covers. First, the GATE: these
 * tools expose the owner's private correspondence to a model prompt, so their
 * absence by default is a feature, and a default that silently flipped would
 * be invisible until a transcript showed up somewhere. Second, the REFUSAL TO
 * GUESS: a name matching two chats must produce candidates, never a pick.
 *
 * The tools open the archive by path, so these tests need no socket -- which
 * is also the property that lets them work in the supervisor process, where
 * no Baileys connection exists.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { createSharedAgentTools } from '../scripts/supervisor/shared-agent-tools.js';
import { openWhatsAppStore } from '../scripts/dashboard/server/lib/whatsapp-store.js';
import { createWorkspaceContext } from '../scripts/dashboard/server/lib/workspace-context.js';

const ALICE = '15551230000@s.whatsapp.net';
const GROUP = '120363000000000000@g.us';

/**
 * @param {boolean|null} readEnabled - null writes NO whatsapp_tools key at all,
 *   which is the state every existing install is in. Testing only an explicit
 *   `false` would leave the actual default unmeasured: a gate written as
 *   `!== false` passes that test and hands the tools to everyone.
 * @param {(store: any) => void} [seed]
 */
function harness(readEnabled, seed, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-tools-'));
  fs.mkdirSync(path.join(dir, 'CONFIG'), { recursive: true });
  const waSettings = readEnabled === null ? null : { read_enabled: readEnabled, ...(extra.settings || {}) };
  fs.writeFileSync(
    path.join(dir, 'CONFIG', 'advanced-settings.json'),
    JSON.stringify(waSettings === null ? {} : { whatsapp_tools: waSettings })
  );
  if (seed) {
    const store = openWhatsAppStore(createWorkspaceContext(dir).whatsappStorePath);
    seed(store);
    store.close();
  }
  const calls = [];
  const dashboardFetch = extra.dashboardFetch || (async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ ok: true, jid: ALICE, name: 'Alice Alvarez' }) };
  });
  const tools = createSharedAgentTools(dir, {
    logFn: () => {},
    dashboardFetch,
    dashboardBaseUrl: 'http://127.0.0.1:3001',
  });
  return { dir, tools, calls, byName: (n) => tools.find((t) => t.name === n) };
}

const WA_TOOLS = ['whatsapp_list_chats', 'whatsapp_read_chat', 'whatsapp_search_messages', 'whatsapp_list_contacts'];

test('the WhatsApp read tools are ABSENT when the setting has never been written', () => {
  // The state of every install that predates this feature, and the one that
  // decides whether an upgrade silently starts exposing private chats.
  const { byName } = harness(null);
  for (const name of WA_TOOLS) {
    assert.equal(byName(name), undefined, `${name} must not be offered by default`);
  }
});

test('the WhatsApp read tools are ABSENT when the setting is explicitly off', () => {
  const { byName } = harness(false);
  for (const name of WA_TOOLS) {
    assert.equal(byName(name), undefined, `${name} must not be offered when switched off`);
  }
});

test('enabling the setting is what makes them appear', () => {
  const { byName } = harness(true);
  for (const name of WA_TOOLS) {
    assert.ok(byName(name), `${name} is missing although the setting is on`);
  }
});

test('an empty archive says "link a device", not "you have no chats"', async () => {
  const { byName } = harness(true);
  const result = await byName('whatsapp_list_chats').execute('t1', {});
  assert.match(result.content[0].text, /Link a device/i);
  assert.equal(result.details.count, 0);
});

test('reading a chat by contact name returns its messages newest first', async () => {
  const { byName } = harness(true, (store) => {
    store.ingestHistory({ contacts: [{ id: ALICE, name: 'Alice Alvarez' }] });
    store.ingestMessages([
      { key: { remoteJid: ALICE, id: 'A', fromMe: false }, messageTimestamp: 1700000000, pushName: 'Alice', message: { conversation: 'earlier note' } },
      { key: { remoteJid: ALICE, id: 'B', fromMe: true }, messageTimestamp: 1700000900, message: { conversation: 'my answer' } },
    ]);
  });
  const result = await byName('whatsapp_read_chat').execute('t2', { chat: 'Alice' });
  const text = result.content[0].text;
  assert.ok(text.indexOf('my answer') < text.indexOf('earlier note'), 'newest must come first');
  assert.match(text, /You: my answer/, "the owner's own messages must be attributed to them");
  assert.equal(result.details.jid, ALICE);
});

test('a group is readable by its subject', async () => {
  const { byName } = harness(true, (store) => {
    store.ingestHistory({ chats: [{ id: GROUP, name: 'Family Trip' }] });
    store.ingestMessages([
      { key: { remoteJid: GROUP, id: 'G1', fromMe: false, participant: ALICE }, messageTimestamp: 1700000000, pushName: 'Alice', message: { conversation: 'landing at six' } },
    ]);
  });
  const result = await byName('whatsapp_read_chat').execute('t3', { chat: 'Family Trip' });
  assert.match(result.content[0].text, /landing at six/);
});

test('AN AMBIGUOUS CHAT NAME LISTS CANDIDATES INSTEAD OF PICKING ONE', async () => {
  const { byName } = harness(true, (store) => {
    store.ingestHistory({
      contacts: [{ id: ALICE, name: 'Book Club Anna' }],
      chats: [{ id: GROUP, name: 'Book Club' }],
    });
  });
  const result = await byName('whatsapp_read_chat').execute('t4', { chat: 'book club' });
  assert.equal(result.details.resolved, false);
  assert.equal(result.details.candidates.length, 2);
  assert.match(result.content[0].text, /Say which one/);
});

test('a search miss is distinguishable from a broken search', async () => {
  const { byName } = harness(true, (store) => {
    store.ingestMessages([
      { key: { remoteJid: ALICE, id: 'S1', fromMe: false }, messageTimestamp: 1700000000, message: { conversation: 'dinner at eight' } },
    ]);
  });
  const hit = await byName('whatsapp_search_messages').execute('t5', { query: 'dinner' });
  assert.equal(hit.details.count, 1);
  const miss = await byName('whatsapp_search_messages').execute('t6', { query: 'zzzz' });
  assert.equal(miss.details.count, 0);
  assert.match(miss.content[0].text, /No stored message contains/);
});

test('contacts can be filtered by name', async () => {
  const { byName } = harness(true, (store) => {
    store.ingestHistory({
      contacts: [{ id: ALICE, name: 'Alice Alvarez' }, { id: '15559876543@s.whatsapp.net', name: 'Bob Brown' }],
    });
  });
  const result = await byName('whatsapp_list_contacts').execute('t7', { query: 'alice' });
  assert.equal(result.details.count, 1);
  assert.match(result.content[0].text, /Alice Alvarez/);
});

/**
 * whatsapp_send. The guards live on the ROUTE (see
 * test/whatsapp-send-route.test.js); what matters here is that the tool is
 * absent unless sending is switched on, that it reaches the right endpoint,
 * and that it reports a refusal as a refusal rather than as success.
 */
test('whatsapp_send is ABSENT when only reading is enabled', () => {
  const { byName } = harness(true);
  assert.equal(byName('whatsapp_send'), undefined, 'reading must not imply sending');
});

test('whatsapp_send is ABSENT when the send setting has never been written', () => {
  const { byName } = harness(null);
  assert.equal(byName('whatsapp_send'), undefined);
});

test('whatsapp_send appears only when send_enabled is exactly true', () => {
  const { byName } = harness(true, undefined, { settings: { send_enabled: true } });
  assert.ok(byName('whatsapp_send'));
});

test('whatsapp_send posts to the dashboard route rather than touching a socket', async () => {
  const h = harness(true, undefined, { settings: { send_enabled: true } });
  const result = await h.byName('whatsapp_send').execute('t1', { recipient: 'Alice', text: 'hello', confirm: true });
  assert.equal(h.calls.length, 1);
  assert.match(h.calls[0].url, /\/api\/channels\/whatsapp\/send$/);
  assert.deepEqual(h.calls[0].body, { recipient: 'Alice', text: 'hello', confirm: true });
  assert.match(result.content[0].text, /Sent to Alice Alvarez/);
  assert.equal(result.details.sent, true);
});

test('confirm defaults to FALSE -- the agent must ask before the first message', async () => {
  const h = harness(true, undefined, { settings: { send_enabled: true } });
  await h.byName('whatsapp_send').execute('t2', { recipient: 'Alice', text: 'hello' });
  assert.equal(h.calls[0].body.confirm, false, 'an omitted confirm must never mean yes');
});

test('A HELD MESSAGE IS REPORTED AS NOT SENT, with who it was for', async () => {
  const h = harness(true, undefined, {
    settings: { send_enabled: true },
    dashboardFetch: async () => ({
      ok: false,
      status: 409,
      json: async () => ({ ok: false, reason: 'confirmation_required', name: 'Alice Alvarez', jid: ALICE }),
    }),
  });
  const result = await h.byName('whatsapp_send').execute('t3', { recipient: 'Alice', text: 'hello' });
  assert.equal(result.details.sent, false);
  // The agent has to be able to tell the owner this did NOT go out, and to
  // whom it would have gone.
  assert.match(result.content[0].text, /not sent/i);
  assert.match(result.content[0].text, /Alice Alvarez/);
});

test('an unreachable dashboard is reported as nothing-was-sent', async () => {
  const h = harness(true, undefined, {
    settings: { send_enabled: true },
    dashboardFetch: async () => { throw new Error('ECONNREFUSED'); },
  });
  const result = await h.byName('whatsapp_send').execute('t4', { recipient: 'Alice', text: 'hello', confirm: true });
  assert.equal(result.details.sent, false);
  assert.match(result.content[0].text, /Nothing was sent/i);
});

/**
 * whatsapp_send with a file. The TOOL reads the file (it runs in the agent's
 * process) and uploads the bytes as multipart; the server never opens a
 * caller-supplied path.
 */
function fileHarness() {
  const requests = [];
  const h = harness(true, undefined, {
    settings: { send_enabled: true },
    dashboardFetch: async (url, init) => {
      requests.push({ url, init });
      return { ok: true, status: 200, json: async () => ({ ok: true, jid: ALICE, name: 'Alice Alvarez' }) };
    },
  });
  return { ...h, requests };
}

test('whatsapp_send with file_path uploads multipart with the file bytes and fields', async () => {
  const h = fileHarness();
  const file = path.join(h.dir, 'photo.jpg');
  const bytes = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01, 0x02]);
  fs.writeFileSync(file, bytes);
  const result = await h.byName('whatsapp_send').execute('f1', {
    recipient: 'Alice', file_path: file, caption: 'look', confirm: true,
  });
  assert.equal(h.requests.length, 1);
  const { init } = h.requests[0];
  assert.ok(init.body instanceof FormData, 'body must be FormData');
  assert.equal(init.headers?.['Content-Type'], undefined, 'fetch must set the multipart boundary itself');
  assert.equal(init.body.get('recipient'), 'Alice');
  assert.equal(init.body.get('caption'), 'look');
  assert.equal(init.body.get('confirm'), 'true');
  const part = init.body.get('files');
  assert.equal(part.name, 'photo.jpg');
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), bytes);
  assert.match(result.content[0].text, /Sent to Alice Alvarez/);
  assert.equal(result.details.sent, true);
});

test('a relative file_path resolves against the tool root', async () => {
  const h = fileHarness();
  fs.writeFileSync(path.join(h.dir, 'rel.pdf'), Buffer.from('%PDF-1'));
  await h.byName('whatsapp_send').execute('f2', { recipient: 'Alice', file_path: 'rel.pdf' });
  assert.equal(h.requests[0].init.body.get('files').name, 'rel.pdf');
  assert.equal(h.requests[0].init.body.get('confirm'), 'false', 'an omitted confirm must never mean yes');
});

test('a missing file_path is an error and NOTHING is sent', async () => {
  const h = fileHarness();
  const result = await h.byName('whatsapp_send').execute('f3', { recipient: 'Alice', file_path: path.join(h.dir, 'nope.jpg') });
  assert.equal(h.requests.length, 0);
  assert.equal(result.details.sent, false);
  assert.match(result.content[0].text, /not sent/i);
  assert.match(result.content[0].text, /nope\.jpg/);
});

test('neither text nor file_path is an error and nothing is sent', async () => {
  const h = fileHarness();
  const result = await h.byName('whatsapp_send').execute('f4', { recipient: 'Alice' });
  assert.equal(h.requests.length, 0);
  assert.equal(result.details.sent, false);
  assert.match(result.content[0].text, /text or file_path/i);
});
