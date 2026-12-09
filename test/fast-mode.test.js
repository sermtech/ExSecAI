import { test } from 'node:test';
import assert from 'node:assert';
import { FAST_MODE_BLOCK, resolveFast, fastBlockOrEmpty } from '../scripts/core/fast-mode.js';

test('resolveFast: global off, no override -> off', () => {
  assert.equal(resolveFast(false, undefined), false);
  assert.equal(resolveFast(false, null), false);
});

test('resolveFast: global on, no override -> on', () => {
  assert.equal(resolveFast(true, undefined), true);
  assert.equal(resolveFast(true, null), true);
});

test('resolveFast: chat override forces ON when global off', () => {
  assert.equal(resolveFast(false, true), true);
});

test('resolveFast: chat override forces OFF when global on', () => {
  assert.equal(resolveFast(true, false), false);
});

test('resolveFast: coerces truthy/falsy global to boolean', () => {
  assert.equal(resolveFast(undefined, undefined), false);
  assert.equal(resolveFast(1, null), true);
});

test('fastBlockOrEmpty: returns the block when active, empty string when not', () => {
  assert.equal(fastBlockOrEmpty(true), FAST_MODE_BLOCK);
  assert.equal(fastBlockOrEmpty(false), '');
});

test('FAST_MODE_BLOCK is a short hurry rule: answer once the needed facts are in, no guessing', () => {
  assert.match(FAST_MODE_BLOCK, /FAST MODE/);
  assert.match(FAST_MODE_BLOCK, /hurry/i);
  assert.match(FAST_MODE_BLOCK, /as soon as you have/i);
  assert.match(FAST_MODE_BLOCK, /subagents only when they make\s+the answer faster/i);
  // speed never buys a guessed fact
  assert.match(FAST_MODE_BLOCK, /never guess/i);
  assert.ok(FAST_MODE_BLOCK.length < 600, `block is ${FAST_MODE_BLOCK.length} chars; it must stay short`);
});

test('FAST_MODE_BLOCK no longer asks for the shrink de-anchor pass or a fixed reply shape', () => {
  assert.doesNotMatch(FAST_MODE_BLOCK, /de-anchor|crux|Underlying need/i);
});
