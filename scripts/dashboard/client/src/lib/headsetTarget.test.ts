import { describe, it, expect, afterEach, vi } from 'vitest';
import { registerHeadsetTarget, pressHeadsetTarget, resetHeadsetTargetsForTest } from './headsetTarget';

afterEach(() => resetHeadsetTargetsForTest());

const target = () => ({ press: vi.fn(), isListening: () => false });

describe('headsetTarget registry', () => {
  it('reports no_target when nothing is registered', () => {
    expect(pressHeadsetTarget('composer')).toBe('no_target');
  });

  it('presses the registered target with the output', () => {
    const t = target();
    registerHeadsetTarget(t);
    expect(pressHeadsetTarget('composer_send')).toBe('pressed');
    expect(t.press).toHaveBeenCalledWith('composer_send');
  });

  it('the last registration wins', () => {
    const a = target();
    const b = target();
    registerHeadsetTarget(a);
    registerHeadsetTarget(b);
    pressHeadsetTarget('composer');
    expect(b.press).toHaveBeenCalledTimes(1);
    expect(a.press).not.toHaveBeenCalled();
  });

  it('an unregister removes only its own entry, never a newer one', () => {
    const a = target();
    const b = target();
    const offA = registerHeadsetTarget(a);
    registerHeadsetTarget(b);
    // A remount registers the replacement before the old cleanup runs.
    offA();
    pressHeadsetTarget('composer');
    expect(b.press).toHaveBeenCalledTimes(1);
  });

  it('when the newest unregisters, the one before it is the target again', () => {
    const a = target();
    const b = target();
    registerHeadsetTarget(a);
    const offB = registerHeadsetTarget(b);
    offB();
    pressHeadsetTarget('composer');
    expect(a.press).toHaveBeenCalledTimes(1);
    offB(); // twice is harmless
    expect(pressHeadsetTarget('composer')).toBe('pressed');
  });
});
