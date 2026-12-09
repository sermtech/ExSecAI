/**
 * The capture claim: one microphone at a time per connection.
 *
 * The rule it encodes is FIRST-WINS, and the reason it is first-wins rather than
 * last-wins is a mis-delivery, not a preference -- see the module header.
 */
import { describe, it, expect } from 'vitest';
import { createCaptureClaim } from './captureClaim';

describe('createCaptureClaim', () => {
  it('hands the stream to the first claimant', () => {
    const claim = createCaptureClaim();
    const composer = {};
    expect(claim.claim(composer, 'composer')).toBe(true);
    expect(claim.heldBy()).toBe('composer');
  });

  it('DENIES a second claimant while the first still holds it', () => {
    const claim = createCaptureClaim();
    const composer = {};
    const wake = {};
    claim.claim(composer, 'composer');
    expect(claim.claim(wake, 'wake agent')).toBe(false);
    // Denied means DENIED -- the holder is unchanged, so the loser cannot stream
    // into a stream that is not its own.
    expect(claim.heldBy()).toBe('composer');
  });

  it('lets the CURRENT holder re-claim (continuous dictation cycles its turn)', () => {
    const claim = createCaptureClaim();
    const composer = {};
    claim.claim(composer, 'composer');
    expect(claim.claim(composer, 'composer')).toBe(true);
    expect(claim.heldBy()).toBe('composer');
  });

  it('frees it on release, and the loser can then take it', () => {
    const claim = createCaptureClaim();
    const composer = {};
    const wake = {};
    claim.claim(composer, 'composer');
    claim.release(composer);
    expect(claim.heldBy()).toBe(null);
    expect(claim.claim(wake, 'wake agent')).toBe(true);
  });

  it('ignores a release from somebody who does not hold it', () => {
    // A late teardown of a session that already lost the claim must not hand the
    // microphone away from whoever holds it NOW.
    const claim = createCaptureClaim();
    const composer = {};
    const wake = {};
    claim.claim(composer, 'composer');
    claim.release(wake);
    expect(claim.heldBy()).toBe('composer');
    expect(claim.claim(wake, 'wake agent')).toBe(false);
  });
});
