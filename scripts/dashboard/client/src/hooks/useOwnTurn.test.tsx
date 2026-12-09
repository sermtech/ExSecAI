// @vitest-environment jsdom
/**
 * useOwnTurn -- "this tab started the turn now running in this chat"
 * (docs/plans/2026-10-27-tts-per-device-spec.md D1). A socket calls `begin()`
 * just before it sends a prompt frame; the hook's start callback runs FIRST and
 * synchronously (that is where useChatTts opts the socket in to live speech, so
 * the server's first sentence is not lost), and every other socket of THIS TAB
 * on the same chat is told too -- a wake turn delivered on the voice roster's
 * socket is spoken by the displayed surface, which holds its own socket.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';
import { useOwnTurn, ownTurnKey } from './useOwnTurn';

afterEach(() => { cleanup(); });

describe('useOwnTurn', () => {
  it('starts false; begin() marks it and runs the start callback before returning', () => {
    const { result } = renderHook(() => useOwnTurn('main/c1'));
    expect(result.current.ownTurn).toBe(false);
    expect(result.current.isOwnTurn()).toBe(false);

    const order: string[] = [];
    result.current.onOwnTurnStartRef.current = () => { order.push('opt-in'); };
    act(() => { result.current.begin(); order.push('prompt'); });

    expect(order).toEqual(['opt-in', 'prompt']);
    expect(result.current.ownTurn).toBe(true);
    expect(result.current.isOwnTurn()).toBe(true);
  });

  it('end() clears it', () => {
    const { result } = renderHook(() => useOwnTurn('main/c1'));
    act(() => { result.current.begin(); });
    act(() => { result.current.end(); });
    expect(result.current.ownTurn).toBe(false);
    expect(result.current.isOwnTurn()).toBe(false);
  });

  it('another socket of this tab on the SAME chat is marked too, and runs its own callback', () => {
    const sender = renderHook(() => useOwnTurn('ws1/c1'));
    const displayed = renderHook(() => useOwnTurn('ws1/c1'));
    const elsewhere = renderHook(() => useOwnTurn('ws1/c2'));
    const displayedStart = vi.fn();
    const elsewhereStart = vi.fn();
    displayed.result.current.onOwnTurnStartRef.current = displayedStart;
    elsewhere.result.current.onOwnTurnStartRef.current = elsewhereStart;

    act(() => { sender.result.current.begin(); });
    // Not before the frame was taken: a refused send must not mark the others.
    expect(displayed.result.current.ownTurn).toBe(false);
    act(() => { sender.result.current.share(); });

    expect(displayed.result.current.ownTurn).toBe(true);
    expect(displayedStart).toHaveBeenCalledTimes(1);
    expect(elsewhere.result.current.ownTurn).toBe(false);
    expect(elsewhereStart).not.toHaveBeenCalled();
  });

  it('each socket ends its OWN flag (no cross-socket race at agent_end)', () => {
    const sender = renderHook(() => useOwnTurn('ws1/c1'));
    const displayed = renderHook(() => useOwnTurn('ws1/c1'));
    act(() => { sender.result.current.begin(); sender.result.current.share(); });
    act(() => { sender.result.current.end(); });
    // The displayed socket's agent_end may arrive later; until then it still owns.
    expect(displayed.result.current.isOwnTurn()).toBe(true);
    act(() => { displayed.result.current.end(); });
    expect(displayed.result.current.isOwnTurn()).toBe(false);
  });

  it('moving to another chat clears it', () => {
    const { result, rerender } = renderHook(({ k }: { k: string | null }) => useOwnTurn(k), {
      initialProps: { k: 'main/c1' as string | null },
    });
    act(() => { result.current.begin(); });
    rerender({ k: 'main/c2' });
    expect(result.current.ownTurn).toBe(false);
    expect(result.current.isOwnTurn()).toBe(false);
  });

  it('a socket with no chat yet tells nobody', () => {
    const none = renderHook(() => useOwnTurn(null));
    const other = renderHook(() => useOwnTurn('main/c1'));
    act(() => { none.result.current.begin(); none.result.current.share(); });
    expect(other.result.current.ownTurn).toBe(false);
  });

  it('ownTurnKey separates the main chat from a workspace chat of the same id', () => {
    expect(ownTurnKey(null, 'c1')).not.toBe(ownTurnKey('ws1', 'c1'));
    expect(ownTurnKey(null, null)).toBeNull();
  });
});
