/**
 * `gm_confirm_cards` -- whether a General Manager chat's `spend` capability calls make
 * a confirm card. OFF by default (owner decision 2026-11-03,
 * docs/plans/2026-11-02-gm-super-agent-router.md). index.js reads it as `=== true`, so
 * a non-boolean would silently mean "off"; the validator refuses it at the write.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateSettings, DEFAULT_SETTINGS } from '../scripts/dashboard/server/routes/system/settings.js';

test('defaults to off', () => {
  assert.equal(DEFAULT_SETTINGS.gm_confirm_cards, false);
});

test('a boolean is accepted; anything else is refused', () => {
  assert.equal(validateSettings({ gm_confirm_cards: true }), null);
  assert.equal(validateSettings({ gm_confirm_cards: false }), null);
  for (const bad of ['true', 1, null]) {
    assert.match(String(validateSettings({ gm_confirm_cards: bad })), /gm_confirm_cards/, JSON.stringify(bad));
  }
});
