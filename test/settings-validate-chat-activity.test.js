/**
 * `chat_activity_save` -- what of an agent's activity is written to disk with each
 * reply (plan docs/plans/2026-09-28-agent-activity.md section 6). The legal values
 * come from ONE place, `core/agent-activity.js` SAVE_LEVELS; the default is
 * DEFAULT_SAVE_LEVEL ('steps': tool output never saved -- owner ruling 2026-09-28).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateSettings } from '../scripts/dashboard/server/routes/system/settings.js';
import { SAVE_LEVELS, DEFAULT_SAVE_LEVEL } from '../scripts/core/agent-activity.js';
import { DEFAULT_SETTINGS } from '../scripts/core/default-settings.js';

test('every save level is accepted', () => {
  for (const level of SAVE_LEVELS) assert.equal(validateSettings({ chat_activity_save: level }), null, level);
});

test('anything else is refused, naming the key', () => {
  for (const bad of ['all', 'STEPS', '', 5, null, true, ['steps']]) {
    assert.match(validateSettings({ chat_activity_save: bad }) || '', /chat_activity_save/, JSON.stringify(bad));
  }
});

test('the shipped default is the core default, and it does not save tool output', () => {
  assert.equal(DEFAULT_SETTINGS.chat_activity_save, DEFAULT_SAVE_LEVEL);
  assert.equal(DEFAULT_SAVE_LEVEL, 'steps');
});
