/**
 * lib/owner-outbox.js -- the one gate between the machine and the owner's attention
 * (plan docs/plans/2026-11-02-gm-super-agent-router.md, P3). One channel today: the
 * active General Manager chat. Real chat-kind adapters on temp roots for the GM wiring.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOwnerOutbox, createGmOutbox, OWNER_WORD_CAP, OWNER_TRAILER } from '../scripts/dashboard/server/lib/owner-outbox.js';
import { FLEET_UPDATE_TAG } from '../scripts/dashboard/server/lib/fleet-updates.js';
import * as chatStore from '../scripts/dashboard/server/lib/chat-store.js';
import { general, until } from './fixtures/chat-kinds-env.js';

const words = (n) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');

function recording() {
  const calls = [];
  const outbox = createOwnerOutbox({
    deliver: async (text) => { calls.push(['deliver', text]); },
    append: async (text) => { calls.push(['append', text]); },
  });
  return { calls, outbox };
}

test('decision and result prompt the GM with the reply trailer; the trailer is not counted in the cap', async () => {
  const { calls, outbox } = recording();
  await outbox.tell({ kind: 'decision', text: words(OWNER_WORD_CAP) });
  await outbox.tell({ kind: 'result', text: 'Draft is ready.' });
  assert.deepEqual(calls.map((c) => c[0]), ['deliver', 'deliver']);
  assert.equal(calls[0][1], `${words(OWNER_WORD_CAP)}\n\n${OWNER_TRAILER}`);
  assert.match(OWNER_TRAILER, /^Reply to the owner in two sentences at most/);
  assert.ok(OWNER_TRAILER.split(/\s+/).length > 20, 'the trailer is long enough that a naive count would have refused');
});

test('info lands in the transcript only: it never goes through deliver and carries no trailer', async () => {
  const { calls, outbox } = recording();
  await outbox.tell({ kind: 'info', text: 'Backup finished.' });
  assert.deepEqual(calls, [['append', 'Backup finished.']]);
});

test('text over the cap is REFUSED for every kind, and nothing is sent', async () => {
  const { calls, outbox } = recording();
  for (const kind of ['decision', 'result', 'info']) {
    await assert.rejects(outbox.tell({ kind, text: words(OWNER_WORD_CAP + 1) }), /101 words.*100/);
  }
  assert.deepEqual(calls, []);
});

test('an unknown kind or empty text is refused', async () => {
  const { calls, outbox } = recording();
  await assert.rejects(outbox.tell({ kind: 'alert', text: 'x' }), /kind must be one of decision\|result\|info/);
  await assert.rejects(outbox.tell({ kind: 'info', text: '  ' }), /non-empty text/);
  await assert.rejects(outbox.tell({ kind: 'info' }), /non-empty text/);
  assert.deepEqual(calls, []);
});

test('createOwnerOutbox needs both channel functions', () => {
  assert.throws(() => createOwnerOutbox({ deliver: async () => {} }), /deliver and append/);
});

test('GM outbox: info is appended to the active GM chat without starting a turn; a decision prompts it', async () => {
  const g = general();
  const gm = g.chat('pi', { title: 'Manager' });
  const outbox = createGmOutbox({ kinds: { general: g.kind }, managerChatId: async () => gm, tag: FLEET_UPDATE_TAG });

  await outbox.tell({ kind: 'info', text: 'Two threads finished.' });
  assert.equal(g.sessions.length, 0, 'no session was even started');
  const saved = chatStore.loadChat(g.root, gm).messages;
  assert.equal(saved.length, 1);
  assert.equal(saved[0].content, `${FLEET_UPDATE_TAG}\nTwo threads finished.`);
  assert.equal(saved[0].role, 'assistant');

  const delivered = outbox.tell({ kind: 'decision', text: 'Ledger fix FAILED.' });
  await until(() => g.sessions.length === 1 && g.sessions[0].prompts.length === 1, 'the GM to be prompted');
  assert.ok(g.sessions[0].prompts[0].includes(`${FLEET_UPDATE_TAG}\nLedger fix FAILED.\n\n${OWNER_TRAILER}`), g.sessions[0].prompts[0]);
  g.sessions[0].finish('Restart it?');
  await delivered;
});

test('GM outbox with no active GM chat fails loudly', async () => {
  const g = general();
  const outbox = createGmOutbox({ kinds: { general: g.kind }, managerChatId: async () => null, tag: FLEET_UPDATE_TAG });
  await assert.rejects(outbox.tell({ kind: 'info', text: 'x' }), /no active General Manager chat/);
});
