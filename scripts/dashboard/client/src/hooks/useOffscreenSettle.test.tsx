// @vitest-environment jsdom
/**
 * The main chat finishing while an agent is on screen (2026-10-25): its reply
 * is no longer read aloud (useChatTts `displayed`), so Layout plays the
 * replyFinished cue instead -- the same treatment an off-screen agent gets.
 */
import { describe, it, expect, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useOffscreenSettle } from './useOffscreenSettle';

function mount(busy: boolean, displayed: boolean) {
  const onSettled = vi.fn();
  const view = renderHook((p: { busy: boolean; displayed: boolean }) => useOffscreenSettle(p.busy, p.displayed, onSettled),
    { initialProps: { busy, displayed } });
  return { onSettled, view };
}

describe('useOffscreenSettle', () => {
  it('fires once when a busy chat goes idle off screen', () => {
    const { onSettled, view } = mount(true, false);
    view.rerender({ busy: false, displayed: false });
    view.rerender({ busy: false, displayed: false });
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it('stays quiet when the chat is on screen: the chat speaks for itself', () => {
    const { onSettled, view } = mount(true, true);
    view.rerender({ busy: false, displayed: true });
    expect(onSettled).not.toHaveBeenCalled();
  });

  it('a view change alone is not a finish', () => {
    const { onSettled, view } = mount(false, true);
    view.rerender({ busy: false, displayed: false });
    view.rerender({ busy: false, displayed: true });
    expect(onSettled).not.toHaveBeenCalled();
  });

  it('idle at mount is not a finish', () => {
    const { onSettled } = mount(false, false);
    expect(onSettled).not.toHaveBeenCalled();
  });
});
