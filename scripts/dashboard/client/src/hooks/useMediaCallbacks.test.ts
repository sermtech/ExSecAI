// @vitest-environment jsdom
/**
 * useMediaCallbacks is the ONE place the three voice sockets (chat, workspace
 * agent, live assist) build their outbound voice messages. `checkTurn` is the
 * client half of the end-of-turn protocol the server has answered since Phase 1b
 * (realtime-av.js `check_turn` -> `turn`) with nothing asking the question.
 */
import { describe, it, expect, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useMediaCallbacks } from './useMediaCallbacks';

function setup() {
  const send = vi.fn();
  const { result } = renderHook(() => useMediaCallbacks({ send }));
  return { send, result };
}

describe('useMediaCallbacks.checkTurn', () => {
  it('asks the server whether the utterance so far sounds finished', () => {
    const { send, result } = setup();
    result.current.checkTurn(7);
    expect(send).toHaveBeenCalledWith({ type: 'check_turn', id: 7 });
  });

  it('carries the caller id verbatim, so a stale verdict can be discarded', () => {
    // The server echoes `id` back on the `turn` message. Without it, a verdict
    // for a pause the user has already spoken past would end the wrong turn.
    const { send, result } = setup();
    result.current.checkTurn(1);
    result.current.checkTurn(2);
    expect(send.mock.calls.map((c) => (c[0] as { id: number }).id)).toEqual([1, 2]);
  });
});

describe('useMediaCallbacks -- existing senders are unchanged', () => {
  it('still sends stt_start with its config and stt_stop bare', () => {
    const { send, result } = setup();
    result.current.startStt({ language: 'es-ES' });
    result.current.stopStt();
    expect(send).toHaveBeenNthCalledWith(1, { type: 'stt_start', config: { language: 'es-ES' } });
    expect(send).toHaveBeenNthCalledWith(2, { type: 'stt_stop' });
  });
});
