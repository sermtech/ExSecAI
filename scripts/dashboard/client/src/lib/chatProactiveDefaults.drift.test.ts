// @vitest-environment node
import { describe, it, expect } from 'vitest';
// @ts-expect-error -- untyped server module, imported for comparison only
import { CHAT_PROACTIVE_DEFAULT_MS as SERVER_DEFAULT } from '../../../../core/chat-screen-contract.js';
// @ts-expect-error -- untyped server module, imported for comparison only
import { CHAT_PROACTIVE_MIN_MS as SERVER_MIN } from '../../../../core/chat-screen-contract.js';
import { CHAT_PROACTIVE_DEFAULT_MS, CHAT_PROACTIVE_MIN_MS } from './chatProactiveDefaults';

/**
 * `chatProactiveDefaults.ts` is a HAND MIRROR of the server's contract: the
 * client cannot import that module at build time (it sits outside the Vite
 * root), but the share hook needs the same interval.
 *
 * This test is what makes the mirror safe, and it IMPORTS BOTH rather than
 * parsing the file -- an earlier version read the source with a regex whose
 * escapes were mangled on the way to disk, matched a literal 's', and reported
 * drift that did not exist. A hand-mirrored default has genuinely drifted in
 * this repo before (the voice path ran two different values with nothing saying
 * so); here it would mean the browser firing interjections far more often than
 * the contract the server was written against.
 */
describe('the proactive interval does not drift from the server contract', () => {
  it('matches CHAT_PROACTIVE_DEFAULT_MS', () => {
    expect(CHAT_PROACTIVE_DEFAULT_MS).toBe(SERVER_DEFAULT);
  });

  it('matches CHAT_PROACTIVE_MIN_MS', () => {
    expect(CHAT_PROACTIVE_MIN_MS).toBe(SERVER_MIN);
  });

  it('the default is not below the floor', () => {
    expect(CHAT_PROACTIVE_DEFAULT_MS).toBeGreaterThanOrEqual(CHAT_PROACTIVE_MIN_MS);
  });
});
