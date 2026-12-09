// @vitest-environment jsdom
/**
 * The workspace agent socket's WIRE: the per-turn `{ phoenix: true }` flag.
 *
 * Mirror of useChatSocket.test.ts's phoenix pin, for the same reason that one
 * exists: the server reads `msg.phoenix` on `/ws/workspace-agent` to inject the
 * spoken write-confirmation contract (design decision 7.2 -- a voice-routed
 * turn to a workspace agent has a working directory and write powers, so it
 * must carry the same contract a chat voice turn does). A test against a
 * caller's own socket mock would let the line that puts the flag on the payload
 * be deleted green; this drives the REAL send path down to the WebSocket frame.
 * The server half is pinned in test/workspace-agent-phoenix-flag.test.js.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useWorkspaceAgentSocket } from './useWorkspaceAgentSocket';

vi.mock('./useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  url: string;
  readyState = FakeWebSocket.CONNECTING;
  binaryType = 'blob';
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  sent: unknown[] = [];

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  send(data: unknown) { this.sent.push(data); }
  close() { this.readyState = FakeWebSocket.CLOSED; this.onclose?.(); }

  triggerOpen() { this.readyState = FakeWebSocket.OPEN; this.onopen?.(); }
  /** The JSON frames this client sent, parsed. */
  frames(): Array<Record<string, unknown>> {
    return this.sent
      .filter((f): f is string => typeof f === 'string')
      .map((f) => JSON.parse(f) as Record<string, unknown>);
  }
}

const mounted: Array<{ unmount: () => void }> = [];

function connect() {
  const view = renderHook(() => useWorkspaceAgentSocket('fw-work', { chatId: 'ac-1' }));
  mounted.push(view);
  const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
  act(() => { ws.triggerOpen(); });
  return { view, ws };
}

beforeEach(() => {
  FakeWebSocket.instances = [];
  vi.stubGlobal('WebSocket', FakeWebSocket);
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
});

afterEach(() => {
  for (const view of mounted.splice(0)) view.unmount();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the per-turn voice flag on the workspace-agent wire', () => {
  it('puts { phoenix: true } on the prompt payload', () => {
    const { view, ws } = connect();
    act(() => {
      view.result.current.sendPrompt('delete the temp files', undefined, undefined, { phoenix: true });
    });

    const prompt = ws.frames().find((f) => f.type === 'prompt');
    expect(prompt, 'a prompt frame must have been sent').toBeTruthy();
    expect(prompt!.text).toBe('delete the temp files');
    // The server reads exactly this key. Without it a voice-routed turn reaches
    // a writing agent with no confirmation contract, and nothing would notice.
    expect(prompt!.phoenix).toBe(true);
  });

  it('does NOT set it on an ordinary typed turn', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('list the branches'); });

    const prompt = ws.frames().find((f) => f.type === 'prompt')!;
    expect('phoenix' in prompt).toBe(false);
  });

  it('keeps backend opts and the flag independent -- both ride the same frame', () => {
    const { view, ws } = connect();
    act(() => {
      view.result.current.sendPrompt('check the deploy', undefined, { contextLevel: 'standard' }, { phoenix: true });
    });

    const prompt = ws.frames().find((f) => f.type === 'prompt')!;
    expect(prompt.opts).toEqual({ contextLevel: 'standard' });
    expect(prompt.phoenix).toBe(true);
  });

  it('a caller-supplied messageId is the id on screen AND on the wire (voice Undo, 2026-10-29)', () => {
    const { view, ws } = connect();
    act(() => {
      view.result.current.sendPrompt('undo me', undefined, undefined, { phoenix: true, messageId: 'msg-1-voice' });
    });

    const prompt = ws.frames().find((f) => f.type === 'prompt')!;
    expect(prompt.messageId).toBe('msg-1-voice');
    expect(view.result.current.messages.some((m) => m.id === 'msg-1-voice')).toBe(true);
  });
});
