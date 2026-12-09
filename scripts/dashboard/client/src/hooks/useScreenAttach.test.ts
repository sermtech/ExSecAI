// @vitest-environment jsdom
/**
 * `useScreenAttach` -- the ONE screenshot-to-composer handler, shared by all
 * three composers (ChatPanel, AgentLane, AgentDock).
 *
 * Three copies of this would be three chances to get the cancelled-picker case
 * wrong, and that case is the common one: closing the picker is what a person
 * does most often after opening it, and it must not look like a failure.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const showToast = vi.fn();
vi.mock('./useToast', () => ({ useToast: () => ({ showToast, toasts: [], hideToast: vi.fn() }) }));

const captureOneFrame = vi.fn();
const canCaptureScreen = vi.fn(() => true);
vi.mock('../lib/captureOneFrame', () => ({
  captureOneFrame: (...a: unknown[]) => captureOneFrame(...a),
  canCaptureScreen: () => canCaptureScreen(),
}));

import { useScreenAttach } from './useScreenAttach';

beforeEach(() => {
  showToast.mockReset();
  canCaptureScreen.mockReturnValue(true);
  captureOneFrame.mockReset();
  captureOneFrame.mockResolvedValue({ data: 'QUJD', mimeType: 'image/jpeg', width: 1280, height: 720 });
});

afterEach(() => { vi.restoreAllMocks(); });

describe('useScreenAttach', () => {
  it('is UNDEFINED where the platform cannot capture a screen', () => {
    canCaptureScreen.mockReturnValue(false);
    const addImage = vi.fn();
    const { result } = renderHook(() => useScreenAttach(addImage));
    // Undefined, not a no-op function: ChatInputBar renders the button only
    // when the handler exists, so this is what hides it on a phone.
    expect(result.current).toBeUndefined();
  });

  it('captures a frame and hands it to the attachment lane', async () => {
    const addImage = vi.fn();
    const { result } = renderHook(() => useScreenAttach(addImage));
    await act(async () => { await result.current!(); });

    expect(captureOneFrame).toHaveBeenCalledTimes(1);
    expect(addImage).toHaveBeenCalledTimes(1);
    const arg = addImage.mock.calls[0][0];
    expect(arg.data).toBe('QUJD');
    expect(arg.mimeType).toBe('image/jpeg');
    expect(arg.name).toMatch(/\.jpg$/);
    expect(showToast).not.toHaveBeenCalled();
  });

  it('says NOTHING when the picker is cancelled', async () => {
    // Closing the picker is a decision, not a fault. A toast here would fire on
    // the most common outcome of pressing the button.
    captureOneFrame.mockRejectedValue(
      Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' }),
    );
    const addImage = vi.fn();
    const { result } = renderHook(() => useScreenAttach(addImage));
    await act(async () => { await result.current!(); });

    expect(addImage).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
  });

  it('reports a REAL failure, naming it, and attaches nothing', async () => {
    captureOneFrame.mockRejectedValue(new Error('That share produced no video.'));
    const addImage = vi.fn();
    const { result } = renderHook(() => useScreenAttach(addImage));
    await act(async () => { await result.current!(); });

    expect(addImage).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith('error', expect.stringMatching(/no video/i));
  });

  it('does not open a second picker while one is already open', async () => {
    // getDisplayMedia is modal, but a double click before the picker paints
    // would otherwise queue two, and the second one's frame would silently
    // arrive after the user thought they were done.
    let release: (v: unknown) => void = () => {};
    captureOneFrame.mockReturnValue(new Promise((r) => { release = r; }));
    const addImage = vi.fn();
    const { result } = renderHook(() => useScreenAttach(addImage));

    let first: Promise<void>;
    act(() => { first = result.current!(); });
    await act(async () => { await result.current!(); });
    expect(captureOneFrame).toHaveBeenCalledTimes(1);

    await act(async () => {
      release({ data: 'QUJD', mimeType: 'image/jpeg', width: 8, height: 8 });
      await first!;
    });
    expect(addImage).toHaveBeenCalledTimes(1);
  });
});
