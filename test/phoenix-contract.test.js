/**
 * The Phoenix write-confirmation contract: the injected system-prompt block must
 * make the agent HOLD a state-changing action and ask first, and it must ask in
 * PLAIN SPEECH.
 *
 * The block used to demand a machine-readable `<phoenix-confirm>` tag around the
 * question. The client parser that tag existed for had zero production consumers
 * (its only caller, usePhoenix, was deleted in Phase 4e), while
 * `useSpeechOutput.speak()` hands the reply text to TTS with no stripping -- so
 * the one thing the tag reliably did was get its angle brackets read aloud. The
 * tag was removed on 2026-08-20 and the confirmation committed to prose.
 *
 * This test is now the guard in the other direction: NO markup may re-enter the
 * block, because every character of it can end up spoken in a room.
 */

import { test } from 'node:test';
import assert from 'node:assert';
import * as contract from '../scripts/core/phoenix-contract.js';
import {
  PHOENIX_CONFIRM_BLOCK,
  phoenixBlockOrEmpty,
} from '../scripts/core/phoenix-contract.js';

test('the block carries no markup for the agent to speak aloud', () => {
  assert.ok(
    !/[<>]/.test(PHOENIX_CONFIRM_BLOCK),
    'the block must contain no angle brackets: TTS speaks this text verbatim',
  );
  assert.ok(
    !PHOENIX_CONFIRM_BLOCK.toLowerCase().includes('phoenix-confirm'),
    'the phoenix-confirm tag is gone -- confirmation is prose',
  );
});

test('the tag constants are gone, not merely unused', () => {
  assert.equal(contract.PHOENIX_CONFIRM_OPEN, undefined);
  assert.equal(contract.PHOENIX_CONFIRM_CLOSE, undefined);
});

test('the block tells the agent to perform read-only actions but confirm writes', () => {
  const lower = PHOENIX_CONFIRM_BLOCK.toLowerCase();
  assert.ok(lower.includes('read-only'), 'must mention read-only actions run freely');
  assert.ok(lower.includes('do not perform it yet'), 'must tell the agent to hold writes');
});

// Narrowed 2026-10-25 (owner): the old wording held "running a command" and any
// "send", so a coding agent asked before nearly every step -- once even before
// showing the owner a file. Only irreversible or outward-facing actions wait.
test('the block holds only irreversible or outward-facing actions', () => {
  const lower = PHOENIX_CONFIRM_BLOCK.toLowerCase();
  assert.ok(!lower.includes('running a command'), 'a command alone must not need confirmation');
  assert.ok(lower.includes('cannot be undone'), 'must name irreversibility as the test');
  assert.ok(lower.includes('another person'), 'must name outward-facing sends as the test');
  assert.ok(lower.includes('can be undone'), 'must say reversible local work just happens');
  assert.ok(lower.includes('is never a send'), 'showing the owner something must not count as sending');
});

test('the block asks for one spoken question and a stop', () => {
  const lower = PHOENIX_CONFIRM_BLOCK.toLowerCase();
  assert.ok(lower.includes('plain speech'), 'must say the question is spoken, not written');
  assert.ok(lower.includes('wait'), 'must tell the agent to stop and wait for an answer');
});

test('phoenixBlockOrEmpty toggles on the active flag', () => {
  assert.equal(phoenixBlockOrEmpty(true), PHOENIX_CONFIRM_BLOCK);
  assert.equal(phoenixBlockOrEmpty(false), '');
  assert.equal(phoenixBlockOrEmpty(undefined), '');
});
