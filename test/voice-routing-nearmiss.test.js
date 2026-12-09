/**
 * NEAR-MISS ADDRESSES (2026-10-29, chat UX evaluation finding V3/V4).
 *
 * Measured with synthetic speech: the word right after the wake word was lost in
 * 5 of 8 turns ("Agent church, reply ..." arrived as "Church, reply ..."), and
 * "switch to anita" arrived as "To Anita". With `unaddressed: current` both
 * were SENT to whatever chat was displayed -- one started an agent turn that
 * offered to email a real contact. A turn whose head is a roster phrase with its
 * leading word(s) missing, or one word off, must not be delivered to a guess:
 *
 *  - a unique VIEW near-miss is performed (a view sends nothing);
 *  - a ROUTE near-miss is HELD: `cancelled: 'uncertain_address'` with the
 *    suggested action, so the words reach that agent's composer unsent;
 *  - candidates in two different workspaces are held with no suggestion.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { finalizeRoutedTranscript, MAIN_CHAT_WORKSPACE_ID } from '../scripts/core/voice-routing.js';

const routing = (extra = {}) => ({
  mode: 'multi',
  unaddressed: 'current',
  agents: [
    { phrase: 'agent anita', workspaceId: 'fw-anita' },
    { phrase: 'agent church', workspaceId: 'fw-church' },
    { phrase: 'agent chat', workspaceId: MAIN_CHAT_WORKSPACE_ID },
    { phrase: 'dictate', action: 'dictate' },
  ],
  ...extra,
});
const fin = (text, r = routing()) => finalizeRoutedTranscript(text, { routing: r });

test('a clipped "switch to anita" ("To Anita") is performed as the VIEW, sending nothing', () => {
  const out = fin('To Anita');
  assert.equal(out.cancelled, null);
  assert.deepEqual(out.action, { type: 'view', workspaceId: 'fw-anita', phrase: 'switch to anita' });
  assert.equal(out.text, '');
  assert.equal(out.nearMiss, true);
});

test('a clipped route ("Church, reply ...") is HELD for that agent, never sent', () => {
  const out = fin('Church, reply with the word olive');
  assert.equal(out.action, null);
  assert.equal(out.cancelled, 'uncertain_address');
  assert.deepEqual(out.suggestion, { type: 'route', workspaceId: 'fw-church', phrase: 'agent church' });
  assert.equal(out.text, 'reply with the word olive');
});

test('a clipped main-chat address ("Chat, what is ...") is held for the main chat', () => {
  const out = fin('Chat, what is 2 plus 2?');
  assert.equal(out.cancelled, 'uncertain_address');
  assert.deepEqual(out.suggestion, { type: 'route', workspaceId: MAIN_CHAT_WORKSPACE_ID, phrase: 'agent chat' });
  assert.equal(out.text, 'what is 2 plus 2?');
});

test('a bare clipped name with no payload is a VIEW of that agent', () => {
  const out = fin('Church.');
  assert.equal(out.cancelled, null);
  assert.equal(out.action.type, 'view');
  assert.equal(out.action.workspaceId, 'fw-church');
});

test('one word off ("agent anito, ...") is held for the closest agent', () => {
  const out = fin('Agent anito, check the deploy');
  assert.equal(out.cancelled, 'uncertain_address');
  assert.equal(out.suggestion.workspaceId, 'fw-anita');
  assert.equal(out.text, 'check the deploy');
});

test('the wake-word tail ahead of a clipped address is still absorbed', () => {
  const out = fin('Jarvis, church, reply with the word olive');
  assert.equal(out.cancelled, 'uncertain_address');
  assert.equal(out.suggestion.workspaceId, 'fw-church');
});

test('candidates in two different workspaces are held with NO suggestion', () => {
  const r = routing({
    agents: [
      { phrase: 'agent church', workspaceId: 'fw-church' },
      { phrase: 'context church', workspaceId: 'fw-other' },
    ],
  });
  const out = fin('Church, reply with the word olive', r);
  assert.equal(out.cancelled, 'uncertain_address');
  assert.equal(out.suggestion, null);
  assert.equal(out.text, 'Church, reply with the word olive');
});

test('an ordinary unaddressed turn still falls back to the displayed chat', () => {
  const out = fin('With the word lemon');
  assert.equal(out.cancelled, null);
  assert.equal(out.action.type, 'fallback');
  assert.equal(out.nearMiss, undefined);
});

test('a short word that merely resembles nothing is not a near-miss ("yes, do it")', () => {
  const out = fin('Yes, do it');
  assert.equal(out.action.type, 'fallback');
});

test('an exact address is untouched by the near-miss pass', () => {
  const out = fin('Agent church, reply with the word olive');
  assert.deepEqual(out.action, { type: 'route', workspaceId: 'fw-church', phrase: 'agent church' });
  assert.equal(out.cancelled, null);
  assert.equal(out.nearMiss, undefined);
});

test('under the cancel policy a route near-miss is still held WITH its suggestion', () => {
  const out = fin('Church, reply with the word olive', routing({ unaddressed: 'cancel' }));
  assert.equal(out.cancelled, 'uncertain_address');
  assert.equal(out.suggestion.workspaceId, 'fw-church');
});

test('single mode never runs the near-miss pass', () => {
  const out = finalizeRoutedTranscript('Church, reply', { routing: { ...routing(), mode: 'single' } });
  assert.equal(out.action, null);
  assert.equal(out.cancelled, null);
  assert.equal(out.text, 'Church, reply');
});
