// @vitest-environment jsdom
/**
 * useChatScroll -- the stick-to-bottom behaviour extracted from ChatPanel,
 * AgentLane and AgentDock in Phase 1 of the chat-surface consolidation.
 *
 * The three surfaces' own characterization suites do not cover this: they stub
 * ChatMessageList, so nothing there ever produces a scroll container. These
 * tests are what make the extraction safe, and in particular they are the only
 * cover for ChatPanel's `enabled` gate, which had no test before the hook
 * existed.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useChatScroll } from './useChatScroll';

/** jsdom implements no layout and no scrollIntoView. */
function attachEnd(result: { current: ReturnType<typeof useChatScroll> }) {
  const el = document.createElement('div');
  el.scrollIntoView = vi.fn();
  (result.current.messagesEndRef as { current: HTMLDivElement | null }).current = el;
  return el;
}

/** A container reporting a geometry, since jsdom computes none. */
function attachContainer(
  result: { current: ReturnType<typeof useChatScroll> },
  geom: { scrollHeight: number; scrollTop: number; clientHeight: number },
) {
  const el = document.createElement('div');
  Object.defineProperty(el, 'scrollHeight', { value: geom.scrollHeight, configurable: true });
  Object.defineProperty(el, 'clientHeight', { value: geom.clientHeight, configurable: true });
  el.scrollTop = geom.scrollTop;
  (result.current.messagesContainerRef as { current: HTMLDivElement | null }).current = el;
  return el;
}

beforeEach(() => { vi.clearAllMocks(); });

describe('useChatScroll', () => {
  it('scrolls to the end when the transcript grows', () => {
    const { result, rerender } = renderHook(
      ({ messages }) => useChatScroll({ messages, streamText: '' }),
      { initialProps: { messages: ['a'] } },
    );
    const end = attachEnd(result);
    rerender({ messages: ['a', 'b'] });
    expect(end.scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth' });
  });

  it('scrolls as streaming text grows, not only on whole messages', () => {
    const { result, rerender } = renderHook(
      ({ streamText }) => useChatScroll({ messages: [], streamText }),
      { initialProps: { streamText: 'partial' } },
    );
    const end = attachEnd(result);
    rerender({ streamText: 'partial answer' });
    expect(end.scrollIntoView).toHaveBeenCalledTimes(1);
  });

  /**
   * ChatPanel's gate. Its transcript stays MOUNTED while the Terminal tab is
   * showing so the PTY survives, and yanking a hidden transcript around on
   * every streamed token is work nobody can see.
   */
  it('does not scroll while disabled', () => {
    const { result, rerender } = renderHook(
      ({ messages }) => useChatScroll({ messages, streamText: '', enabled: false }),
      { initialProps: { messages: ['a'] } },
    );
    const end = attachEnd(result);
    rerender({ messages: ['a', 'b'] });
    expect(end.scrollIntoView).not.toHaveBeenCalled();
  });

  it('catches up as soon as it is re-enabled', () => {
    const { result, rerender } = renderHook(
      ({ enabled }) => useChatScroll({ messages: ['a'], streamText: '', enabled }),
      { initialProps: { enabled: false } },
    );
    const end = attachEnd(result);
    rerender({ enabled: true });
    expect(end.scrollIntoView).toHaveBeenCalled();
  });

  // CHAT-01 (calm fixes, 2026-10-27): a chat opened from a background tab on a
  // phone landed near the TOP (scrollTop 768 of 14842). A transcript that comes
  // back into view jumps to its newest message: instantly, because a smooth
  // scroll over 14000px is still running when the next render moves the end,
  // and its own scroll events set the latch half-way down.
  it('jumps INSTANTLY to the newest message when it comes back into view', () => {
    const { result, rerender } = renderHook(
      ({ enabled }) => useChatScroll({ messages: ['a'], streamText: '', enabled }),
      { initialProps: { enabled: false } },
    );
    const end = attachEnd(result);
    rerender({ enabled: true });
    expect(end.scrollIntoView).toHaveBeenCalledWith({ block: 'end', behavior: 'auto' });
  });

  it('coming back into view clears a latch left from before it was hidden', () => {
    const { result, rerender } = renderHook(
      ({ enabled, messages }) => useChatScroll({ messages, streamText: '', enabled }),
      { initialProps: { enabled: true, messages: ['a'] } },
    );
    const end = attachEnd(result);
    attachContainer(result, { scrollHeight: 1000, scrollTop: 0, clientHeight: 300 });
    act(() => { result.current.onScroll(); });
    rerender({ enabled: false, messages: ['a'] });
    rerender({ enabled: true, messages: ['a'] });
    expect(end.scrollIntoView).toHaveBeenCalledWith({ block: 'end', behavior: 'auto' });
    // ...and keeps following after that.
    (end.scrollIntoView as ReturnType<typeof vi.fn>).mockClear();
    rerender({ enabled: true, messages: ['a', 'b'] });
    expect(end.scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth' });
  });

  describe('the reader-scrolled-away latch', () => {
    it('stops following once the reader scrolls up', () => {
      const { result, rerender } = renderHook(
        ({ messages }) => useChatScroll({ messages, streamText: '' }),
        { initialProps: { messages: ['a'] } },
      );
      const end = attachEnd(result);
      // 1000 tall, viewing the top 300: 700px from the bottom, well past 60.
      attachContainer(result, { scrollHeight: 1000, scrollTop: 0, clientHeight: 300 });
      act(() => { result.current.onScroll(); });

      rerender({ messages: ['a', 'b'] });
      expect(end.scrollIntoView).not.toHaveBeenCalled();
    });

    it('resumes following when the reader returns to the bottom', () => {
      const { result, rerender } = renderHook(
        ({ messages }) => useChatScroll({ messages, streamText: '' }),
        { initialProps: { messages: ['a'] } },
      );
      const end = attachEnd(result);
      const container = attachContainer(result, { scrollHeight: 1000, scrollTop: 0, clientHeight: 300 });
      act(() => { result.current.onScroll(); });

      container.scrollTop = 700; // exactly at the end
      act(() => { result.current.onScroll(); });
      rerender({ messages: ['a', 'b'] });
      expect(end.scrollIntoView).toHaveBeenCalled();
    });

    it('treats within 60px of the end as still following', () => {
      const { result, rerender } = renderHook(
        ({ messages }) => useChatScroll({ messages, streamText: '' }),
        { initialProps: { messages: ['a'] } },
      );
      const end = attachEnd(result);
      // 40px from the bottom -- inside the threshold.
      attachContainer(result, { scrollHeight: 1000, scrollTop: 660, clientHeight: 300 });
      act(() => { result.current.onScroll(); });
      rerender({ messages: ['a', 'b'] });
      expect(end.scrollIntoView).toHaveBeenCalled();
    });

    it('markSent overrides the latch -- you always see your own reply', () => {
      const { result, rerender } = renderHook(
        ({ messages }) => useChatScroll({ messages, streamText: '' }),
        { initialProps: { messages: ['a'] } },
      );
      const end = attachEnd(result);
      attachContainer(result, { scrollHeight: 1000, scrollTop: 0, clientHeight: 300 });
      act(() => { result.current.onScroll(); });

      act(() => { result.current.markSent(); });
      rerender({ messages: ['a', 'b'] });
      expect(end.scrollIntoView).toHaveBeenCalled();
    });
  });

  it('does nothing rather than throwing when neither ref is attached', () => {
    const { result, rerender } = renderHook(
      ({ messages }) => useChatScroll({ messages, streamText: '' }),
      { initialProps: { messages: ['a'] } },
    );
    expect(() => {
      act(() => { result.current.onScroll(); });
      rerender({ messages: ['a', 'b'] });
    }).not.toThrow();
  });
});
