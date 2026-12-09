// @vitest-environment jsdom
/**
 * The workspace agent socket's voice surface.
 *
 * This exists for ONE assertion, and it guards a failure that is invisible at
 * runtime. `VoiceSocket.captureClaim` is optional, and a socket that omits it is
 * ASSERTING that it carries exactly one capture session (see useVoiceSession).
 * That was true here while AgentLane owned the only microphone; the terminal
 * surface makes it false. Two unarbitrated sessions feed the connection's single
 * server-side STT stream, so whichever spoke last is what the other's turn
 * finalizes -- no error, no warning, just one surface speaking the other's words.
 *
 * Deleting `captureClaim` from the bundle would break nothing that type-checks
 * and nothing that renders. It breaks this.
 */
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useWorkspaceAgentSocket } from './useWorkspaceAgentSocket';

/** The server-message handler the hook registered, so a test can deliver one. */
let deliver: ((msg: Record<string, unknown>) => void) | null = null;
vi.mock('./useWebSocketBase', () => ({
  useWebSocketBase: (opts: { onMessage: (msg: Record<string, unknown>) => void }) => {
    deliver = opts.onMessage;
    return ({
    isConnected: true,
    send: vi.fn(),
    sendBinary: vi.fn(),
    wsRef: { current: null },
    scheduleUpdate: (fn: () => void) => fn(),
    droppedBinaryFrames: 0,
  });
  },
}));

vi.mock('./useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));

describe('useWorkspaceAgentSocket voice surface', () => {
  it('arbitrates the connection\'s one capture stream', () => {
    const { result } = renderHook(() => useWorkspaceAgentSocket('ws-1', { chatId: 'ac-1' }));
    const claim = result.current.voiceSocket.captureClaim;

    expect(claim).toBeDefined();

    // First-wins, which is what stops the second microphone from replacing the
    // live stream and destroying the finalize carrying the first's transcript.
    const lane = {};
    const terminal = {};
    expect(claim!.claim(lane, 'the agent lane microphone')).toBe(true);
    expect(claim!.claim(terminal, 'the terminal microphone')).toBe(false);
    expect(claim!.heldBy()).toBe('the agent lane microphone');

    claim!.release(lane);
    expect(claim!.claim(terminal, 'the terminal microphone')).toBe(true);
  });

  it('bundles every field a microphone needs, so no caller hand-builds one', () => {
    const { result } = renderHook(() => useWorkspaceAgentSocket('ws-1', { chatId: 'ac-1' }));
    const s = result.current.voiceSocket;

    expect(typeof s.startStt).toBe('function');
    expect(typeof s.stopStt).toBe('function');
    expect(typeof s.sendAudioBinary).toBe('function');
    expect(typeof s.checkTurn).toBe('function');
    expect(s.sttPeek).toBeDefined();
    expect(s.isConnected).toBe(true);
  });

  it('keeps the SAME claim across re-renders', () => {
    // A claim rebuilt on render would be held by an owner object nobody can
    // release, leaving every microphone on this socket permanently denied.
    const { result, rerender } = renderHook(() => useWorkspaceAgentSocket('ws-1', { chatId: 'ac-1' }));
    const first = result.current.voiceSocket.captureClaim;
    rerender();

    expect(result.current.voiceSocket.captureClaim).toBe(first);
  });

  it('carries stt_error with its turn, like sttAccepted, so a final wait can end early', () => {
    // 2026-10-08: the server's finalize watchdog answers a wedged worker with
    // stt_error and no final. A lane that cannot see it waits out the deadline.
    const { result } = renderHook(() => useWorkspaceAgentSocket('ws-1', { chatId: 'ac-1' }));
    expect(result.current.voiceSocket.sttError).toBeNull();
    act(() => { deliver!({ type: 'stt_error', turnId: 4, message: 'finalize timed out' }); });
    expect(result.current.voiceSocket.sttError).toMatchObject({ turnId: 4, message: 'finalize timed out' });
  });
});
