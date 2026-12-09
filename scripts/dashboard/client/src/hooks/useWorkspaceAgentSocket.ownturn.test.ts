// @vitest-environment jsdom
/**
 * The workspace-agent socket's "this tab started the running turn"
 * (docs/plans/2026-10-27-tts-per-device-spec.md D1), the same contract as the
 * main chat socket's (useChatSocket.ownturn.test.ts). Plus the cross-socket
 * half: a wake turn delivered on the voice roster's socket counts as own on the
 * socket of the surface that DISPLAYS that chat, which is where useChatTts lives.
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
  deliver(msg: Record<string, unknown>) { this.onmessage?.({ data: JSON.stringify(msg) }); }
  types(): string[] {
    return this.sent
      .filter((f): f is string => typeof f === 'string')
      .map((f) => (JSON.parse(f) as { type: string }).type)
      .filter((t) => t !== 'ping' && t !== 'watch' && t !== 'subscribe');
  }
}

const mounted: Array<{ unmount: () => void }> = [];

function connect(chatId = 'ac-1', open = true) {
  const view = renderHook(() => useWorkspaceAgentSocket('fw-work', { chatId }));
  mounted.push(view);
  const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
  if (open) act(() => { ws.triggerOpen(); });
  view.result.current.onOwnTurnStartRef.current = () => {
    view.result.current.setTtsAuto(true, 'browser', true);
  };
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
});

describe('useWorkspaceAgentSocket: this tab started the running turn', () => {
  it('sendPrompt sends the live opt-in BEFORE the prompt frame, and marks the turn own', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('hello'); });
    const types = ws.types();
    expect(types.indexOf('tts_auto')).toBeGreaterThanOrEqual(0);
    expect(types.indexOf('tts_auto')).toBeLessThan(types.indexOf('prompt'));
    expect(view.result.current.ownTurn).toBe(true);
  });

  it('a send the socket did not take marks nothing', () => {
    const { view } = connect('ac-1', false);
    let ok = true;
    act(() => { ok = view.result.current.sendPrompt('hello'); });
    expect(ok).toBe(false);
    expect(view.result.current.ownTurn).toBe(false);
  });

  it('agent_end: onAgentEndRef still sees the own turn, then it clears', () => {
    const { view, ws } = connect();
    let seen: boolean | null = null;
    view.result.current.onAgentEndRef.current = () => { seen = view.result.current.isOwnTurn(); };
    act(() => { view.result.current.sendPrompt('hello'); });
    act(() => { ws.deliver({ type: 'agent_end' }); });
    expect(seen).toBe(true);
    expect(view.result.current.ownTurn).toBe(false);
  });

  it('a turn another socket of ANOTHER tab started (only its echo arrives) is never own', () => {
    const { view, ws } = connect();
    act(() => {
      ws.deliver({ type: 'user_message_received', message: { id: 'm-other', role: 'user', content: 'hi' } });
    });
    expect(view.result.current.ownTurn).toBe(false);
    expect(ws.types()).not.toContain('tts_auto');
  });

  it('a wake turn sent on the roster socket is own on the DISPLAYED socket of the same chat, opt-in first', () => {
    const displayed = connect('ac-1');
    const roster = connect('ac-1');
    const elsewhere = connect('ac-2');
    act(() => { roster.view.result.current.sendPrompt('hey agent', undefined, undefined, { phoenix: true }); });
    expect(displayed.view.result.current.ownTurn).toBe(true);
    expect(displayed.ws.types()).toContain('tts_auto');
    expect(elsewhere.view.result.current.ownTurn).toBe(false);
    expect(elsewhere.ws.types()).not.toContain('tts_auto');
  });

  it('a stop, a turn_stopped, an error or an idle snapshot ends it', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('a'); });
    act(() => { view.result.current.abort(); });
    expect(view.result.current.ownTurn).toBe(false);

    act(() => { view.result.current.sendPrompt('b'); });
    act(() => { ws.deliver({ type: 'turn_stopped', chatId: 'ac-1', restored: [], cancelled: 0 }); });
    expect(view.result.current.ownTurn).toBe(false);

    act(() => { view.result.current.sendPrompt('c'); });
    act(() => { ws.deliver({ type: 'error', error: 'boom' }); });
    expect(view.result.current.ownTurn).toBe(false);

    act(() => { view.result.current.sendPrompt('d'); });
    act(() => { ws.deliver({ type: 'agent_history', chatId: 'ac-1', messages: [], turnActive: false }); });
    expect(view.result.current.ownTurn).toBe(false);
  });
});

describe('a refused send tells no sibling', () => {
  it('the roster socket not yet open: the displayed socket stays not-own', () => {
    const displayed = connect('ac-1');
    const roster = connect('ac-1', false);
    act(() => { roster.view.result.current.sendPrompt('hey agent'); });
    expect(displayed.view.result.current.ownTurn).toBe(false);
    expect(displayed.ws.types()).not.toContain('tts_auto');
  });
});
