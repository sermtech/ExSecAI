import { describe, it, expect } from 'vitest';
import { parseTurnMessage } from './voiceTurn';

describe('parseTurnMessage', () => {
  it('reads a completed verdict', () => {
    expect(parseTurnMessage({ type: 'turn', id: 3, complete: true, p: 0.87, ms: 41 }))
      .toEqual({ id: 3, complete: true, p: 0.87 });
  });

  it('reads a keep-going verdict', () => {
    expect(parseTurnMessage({ type: 'turn', id: 4, complete: false, p: 0.12 }))
      .toEqual({ id: 4, complete: false, p: 0.12 });
  });

  it('carries the server error through as an incomplete verdict', () => {
    // The server answers EVERY check, including failures, precisely so the
    // client never waits on a verdict that will not come. A failed check must
    // therefore read as "keep going" and let the max-wait cap end the turn.
    const v = parseTurnMessage({ type: 'turn', id: 5, complete: false, p: 0, error: 'worker died' });
    expect(v).toEqual({ id: 5, complete: false, p: 0, error: 'worker died' });
  });

  it('rejects a message with no usable id, since a verdict cannot be matched to a check', () => {
    expect(parseTurnMessage({ type: 'turn', complete: true, p: 1 })).toBeNull();
    expect(parseTurnMessage({ type: 'turn', id: 'three', complete: true, p: 1 })).toBeNull();
    expect(parseTurnMessage(null)).toBeNull();
  });

  it('treats a missing or non-numeric p as zero rather than NaN', () => {
    expect(parseTurnMessage({ type: 'turn', id: 1, complete: false })).toEqual({
      id: 1, complete: false, p: 0,
    });
  });

  it('coerces a missing complete flag to false', () => {
    expect(parseTurnMessage({ type: 'turn', id: 1, p: 0.9 })).toEqual({
      id: 1, complete: false, p: 0.9,
    });
  });
});
