import { describe, it, expect } from 'vitest';
import { createEchoLog } from './editor-echo';

describe('createEchoLog', () => {
  it('recognises a value the editor emitted', () => {
    const log = createEchoLog();
    log.remember('abc');
    expect(log.authored('abc')).toBe(true);
  });

  it('does not claim a value the editor never emitted', () => {
    const log = createEchoLog();
    log.remember('abc');
    expect(log.authored('something an agent wrote')).toBe(false);
  });

  // This is the whole point: React can hand the editor an OLD value it emitted
  // several keystrokes ago, because the render that carries it lost the race
  // with the user's typing. That stale echo must still be recognised as ours.
  it('recognises a STALE emission, not just the newest one', () => {
    const log = createEchoLog();
    log.remember('a');
    log.remember('ab');
    log.remember('abc');
    expect(log.authored('a')).toBe(true);
    expect(log.authored('ab')).toBe(true);
  });

  it('forgets everything once an external value has been applied', () => {
    const log = createEchoLog();
    log.remember('a');
    log.reset();
    expect(log.authored('a')).toBe(false);
  });

  it('drops the oldest entries past the count cap', () => {
    const log = createEchoLog({ maxEntries: 3 });
    log.remember('1'); log.remember('2'); log.remember('3'); log.remember('4');
    expect(log.authored('1')).toBe(false);
    expect(log.authored('4')).toBe(true);
    expect(log.authored('2')).toBe(true);
  });

  // The regression this class exists to prevent. A 110 KB document held under
  // a byte budget kept only ~18 revisions, so a burst of 30 keystrokes evicted
  // an entry that was still in flight and the caret jumped again. History
  // depth must not shrink as the document grows -- that is exactly when the
  // race happens.
  it('keeps a deep history regardless of document size', () => {
    const log = createEchoLog();
    const big = 'x'.repeat(110_000);
    for (let i = 0; i < 200; i++) log.remember(big + i);
    expect(log.authored(big + 0)).toBe(true);
    expect(log.authored(big + 199)).toBe(true);
  });

  // Fingerprinting is only safe if it still tells same-length documents apart
  // -- an external change that merely edits a character in place is exactly
  // the case a length-only check would swallow.
  it('tells apart two documents of identical length', () => {
    const log = createEchoLog();
    log.remember('the quick brown fox');
    expect(log.authored('the quick brown FOX')).toBe(false);
    expect(log.authored('xof nworb kciuq eht')).toBe(false);
    expect(log.authored('the quick brown fox')).toBe(true);
  });

  it('tells apart large documents differing by one character in the middle', () => {
    const log = createEchoLog();
    const a = 'x'.repeat(50_000) + 'a' + 'y'.repeat(50_000);
    const b = 'x'.repeat(50_000) + 'b' + 'y'.repeat(50_000);
    log.remember(a);
    expect(log.authored(a)).toBe(true);
    expect(log.authored(b)).toBe(false);
  });
});
