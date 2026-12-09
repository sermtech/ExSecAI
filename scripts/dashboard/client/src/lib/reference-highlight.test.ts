import { describe, it, expect, afterEach, vi } from 'vitest';

import { referenceHighlight, useReferenceHighlight } from './reference-highlight';

afterEach(() => referenceHighlight.clear());

describe('reference highlight store', () => {
  it('lights the named nodes and dims every other; clear restores', () => {
    expect(referenceHighlight.stateOf('a')).toBeNull();
    referenceHighlight.highlight(['a']);
    expect(referenceHighlight.stateOf('a')).toBe('on');
    expect(referenceHighlight.stateOf('b')).toBe('dim');
    referenceHighlight.clear();
    expect(referenceHighlight.stateOf('b')).toBeNull();
  });

  it('ignores null ids, and a reference with no source lights nothing', () => {
    referenceHighlight.highlight([null, undefined]);
    expect(referenceHighlight.stateOf('a')).toBeNull();
    referenceHighlight.highlight([null, 'a']);
    expect(referenceHighlight.stateOf('a')).toBe('on');
  });

  it('notifies only on a real change', () => {
    const l = vi.fn();
    const off = referenceHighlight.subscribe(l);
    referenceHighlight.highlight(['a', 'b']);
    referenceHighlight.highlight(['b', 'a']);
    expect(l).toHaveBeenCalledTimes(1);
    referenceHighlight.clear();
    referenceHighlight.clear();
    expect(l).toHaveBeenCalledTimes(2);
    off();
  });

  it('the actions object the inspector uses is the same every render', () => {
    expect(useReferenceHighlight()).toBe(useReferenceHighlight());
  });
});
