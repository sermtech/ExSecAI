/**
 * `max_parallel_chats` -- the GLOBAL cap on workspace agent chats running a turn
 * at once, read per call by `WorkspaceAgentManager._maxParallelChats()`. An
 * unlisted settings key persists UNCHECKED, and the cap feeds a `<` comparison,
 * so a non-number would queue every chat forever (the max_parallel_threads
 * scar). It must be an INTEGER in 1..16: 2.5 chats is not a thing a turn
 * counter can compare against honestly.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateSettings, DEFAULT_SETTINGS } from '../scripts/dashboard/server/routes/system/settings.js';

test('sane caps are accepted', () => {
  for (const v of [1, 4, 16]) assert.equal(validateSettings({ max_parallel_chats: v }), null);
});

test('a non-number is refused', () => {
  assert.match(validateSettings({ max_parallel_chats: 'abc' }) || '', /must be a number/);
  assert.match(validateSettings({ max_parallel_chats: '4' }) || '', /must be a number/);
});

test('out of range is refused', () => {
  assert.match(validateSettings({ max_parallel_chats: 0 }) || '', /at least 1/);
  assert.match(validateSettings({ max_parallel_chats: 17 }) || '', /at most 16/);
});

test('a fraction is refused', () => {
  assert.match(validateSettings({ max_parallel_chats: 2.5 }) || '', /must be an integer/);
});

test('the shipped default is 4 and inside the accepted range', () => {
  assert.equal(DEFAULT_SETTINGS.max_parallel_chats, 4);
  assert.equal(validateSettings({ max_parallel_chats: DEFAULT_SETTINGS.max_parallel_chats }), null);
});
