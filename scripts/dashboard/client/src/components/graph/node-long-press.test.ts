import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createNodeLongPress, LONG_PRESS_MS } from './node-long-press';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('createNodeLongPress (touch path to the node menu, C-318)', () => {
  it('fires once the finger has rested on a node long enough', () => {
    const onFire = vi.fn();
    const lp = createNodeLongPress(onFire);
    lp.down('n1', 100, 100);
    vi.advanceTimersByTime(LONG_PRESS_MS - 1);
    expect(onFire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onFire).toHaveBeenCalledWith('n1');
  });

  it('does not fire when the finger lifts first (that is a tap)', () => {
    const onFire = vi.fn();
    const lp = createNodeLongPress(onFire);
    lp.down('n1', 100, 100);
    lp.up();
    vi.advanceTimersByTime(LONG_PRESS_MS * 2);
    expect(onFire).not.toHaveBeenCalled();
    expect(lp.consumeClick()).toBe(false);
  });

  it('does not fire when the finger travels (that is a pan)', () => {
    const onFire = vi.fn();
    const lp = createNodeLongPress(onFire);
    lp.down('n1', 100, 100);
    lp.move(104, 103); // jitter is tolerated
    lp.move(130, 100); // a pan is not
    vi.advanceTimersByTime(LONG_PRESS_MS * 2);
    expect(onFire).not.toHaveBeenCalled();
  });

  it('swallows exactly the one tap that ends a long press', () => {
    const lp = createNodeLongPress(() => {});
    lp.down('n1', 0, 0);
    vi.advanceTimersByTime(LONG_PRESS_MS);
    lp.up();
    expect(lp.consumeClick()).toBe(true);
    expect(lp.consumeClick()).toBe(false);
  });

  it('cancel() stops a pending press', () => {
    const onFire = vi.fn();
    const lp = createNodeLongPress(onFire);
    lp.down('n1', 0, 0);
    lp.cancel();
    vi.advanceTimersByTime(LONG_PRESS_MS * 2);
    expect(onFire).not.toHaveBeenCalled();
  });
});
