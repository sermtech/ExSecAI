import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isGateReply } from '../scripts/dashboard/server/lib/whatsapp-gate-reply.js';

const reply = (quoted) => ({ message: { extendedTextMessage: { text: 'ok', contextInfo: { quotedMessage: quoted } } } });

test('swipe-reply to a gate message is a gate reply', () => {
  assert.equal(isGateReply(reply({ conversation: '[gate s05/US-012 #k7f2] US-012 is ready' })), true);
});
test('reply to the echo (same tag) is a gate reply', () => {
  assert.equal(isGateReply(reply({ extendedTextMessage: { text: 'Recorded: REJECT [gate s05/US-012 #k7f2]' } })), true);
});
test('ordinary messages and replies are not', () => {
  assert.equal(isGateReply({ message: { conversation: 'hello' } }), false);
  assert.equal(isGateReply(reply({ conversation: 'what about lunch?' })), false);
});
