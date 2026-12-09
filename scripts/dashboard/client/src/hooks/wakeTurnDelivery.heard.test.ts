/**
 * WHAT A FALLBACK TURN HEARD (2026-11-01). 152 of 172 voice sends went to the chat
 * on screen as `sentFallback`, and the trace carried only `chars=`, so a misheard
 * "switch to agent chat" could not be told from a real unaddressed turn. The trace
 * now carries the turn's first words -- enough to see the address, not the body.
 */
import { describe, it, expect } from 'vitest';
import { heardHeadOf } from './wakeTurnDelivery';

describe('heardHeadOf', () => {
  it('keeps the first six words, quoted', () => {
    expect(heardHeadOf('Swiss to agent chat send it please now and then more')).toBe('"Swiss to agent chat send it..."');
  });
  it('keeps a short turn whole, and collapses whitespace', () => {
    expect(heardHeadOf('  hello   there ')).toBe('"hello there"');
  });
});
