/**
 * Validation for the `whatsapp_tools` settings block.
 *
 * Both gates are read as `=== true`, which fails SAFE -- a string "true" leaves
 * sending switched off. That is the right direction and the wrong experience:
 * the owner sets a value, the UI echoes it back, and nothing works, with no
 * error anywhere. Refusing the write is how the mistake surfaces at the moment
 * it is made.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { validateSettings } from '../scripts/dashboard/server/routes/system/settings.js';

test('a well-formed whatsapp_tools block is accepted', () => {
  assert.equal(
    validateSettings({ whatsapp_tools: { read_enabled: true, send_enabled: false, send_rate_per_minute: 10 } }),
    null
  );
});

test('an absent block is accepted -- this is every existing install', () => {
  assert.equal(validateSettings({}), null);
});

test('a partial block is accepted', () => {
  assert.equal(validateSettings({ whatsapp_tools: { read_enabled: true } }), null);
});

test('a non-boolean gate is REFUSED rather than silently leaving the gate shut', () => {
  const err = validateSettings({ whatsapp_tools: { send_enabled: 'true' } });
  assert.match(String(err), /send_enabled/);
});

test('a non-boolean read gate is refused', () => {
  assert.match(String(validateSettings({ whatsapp_tools: { read_enabled: 1 } })), /read_enabled/);
});

test('a rate limit that is not a positive number is refused', () => {
  assert.match(String(validateSettings({ whatsapp_tools: { send_rate_per_minute: 0 } })), /send_rate_per_minute/);
  assert.match(String(validateSettings({ whatsapp_tools: { send_rate_per_minute: -5 } })), /send_rate_per_minute/);
  assert.match(String(validateSettings({ whatsapp_tools: { send_rate_per_minute: 'ten' } })), /send_rate_per_minute/);
});

test('an absurd rate limit is refused -- the limit exists to be a limit', () => {
  assert.match(String(validateSettings({ whatsapp_tools: { send_rate_per_minute: 5000 } })), /send_rate_per_minute/);
});

test('whatsapp_tools must be an object', () => {
  assert.match(String(validateSettings({ whatsapp_tools: 'on' })), /whatsapp_tools/);
});
