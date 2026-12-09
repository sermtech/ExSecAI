// @vitest-environment jsdom
/**
 * The main chat socket's "this tab started the running turn"
 * (docs/plans/2026-10-27-tts-per-device-spec.md D1). Set by sendPrompt -- the
 * one path typed, dictated and wake-word turns all take -- BEFORE the prompt
 * frame, so useChatTts's live opt-in (`tts_auto`) leaves first; cleared at
 * agent_end (after onAgentEndRef), a stop, an error, a turn-over snapshot or a
 * move to another chat. A turn this tab did not send never sets it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useChatSocket } from './useChatSocket';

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
      .filter((t) => t !== 'ping' && t !== 'watch');
  }
}

const mounted: Array<{ unmount: () => void }> = [];

function connect(options?: Parameters<typeof useChatSocket>[0]) {
  const view = renderHook(() => useChatSocket(options));
  mounted.push(view);
  const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
  act(() => { ws.triggerOpen(); });
  act(() => { ws.deliver({ type: 'chat_history', chatId: 'chat-1', messages: [] }); });
  // What useChatTts installs: opt this socket in to live speech.
  view.result.current.onOwnTurnStartRef.current = () => {
    view.result.current.setTtsAuto(true, 'browser', true);
  };
  return { view, ws };
}

beforeEach(() => {
  FakeWebSocket.instances = [];
  sessionStorage.clear();
  vi.stubGlobal('WebSocket', FakeWebSocket);
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
});

afterEach(() => {
  for (const view of mounted.splice(0)) view.unmount();
  vi.unstubAllGlobals();
});

describe('useChatSocket: this tab started the running turn', () => {
  it('sendPrompt sends the live opt-in BEFORE the prompt frame, and marks the turn own', () => {
    const { view, ws } = connect();
    expect(view.result.current.ownTurn).toBe(false);
    act(() => { view.result.current.sendPrompt('hello'); });
    const types = ws.types();
    expect(types.indexOf('tts_auto')).toBeGreaterThanOrEqual(0);
    expect(types.indexOf('tts_auto')).toBeLessThan(types.indexOf('prompt'));
    expect(view.result.current.ownTurn).toBe(true);
  });

  it('a wake-word turn (phoenix) takes the same path', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('what time is it', undefined, { phoenix: true }); });
    const types = ws.types();
    expect(types.indexOf('tts_auto')).toBeLessThan(types.indexOf('prompt'));
    expect(view.result.current.ownTurn).toBe(true);
  });

  it('with a location source the opt-in still leaves before the (later) prompt frame', async () => {
    const { view, ws } = connect({ locationForTurn: async () => ({ status: 'off' }) as never });
    await act(async () => { view.result.current.sendPrompt('near me?'); });
    const types = ws.types();
    expect(types.indexOf('prompt')).toBeGreaterThan(types.indexOf('tts_auto'));
  });

  it('agent_end: onAgentEndRef still sees the own turn, then it clears', () => {
    const { view, ws } = connect();
    let seen: boolean | null = null;
    view.result.current.onAgentEndRef.current = () => { seen = view.result.current.isOwnTurn(); };
    act(() => { view.result.current.sendPrompt('hello'); });
    act(() => { ws.deliver({ type: 'text_delta', delta: 'Hi.', chatId: 'chat-1' }); });
    act(() => { ws.deliver({ type: 'turn_end', chatId: 'chat-1' }); });
    act(() => { ws.deliver({ type: 'agent_end', chatId: 'chat-1' }); });
    expect(seen).toBe(true);
    expect(view.result.current.ownTurn).toBe(false);
    expect(view.result.current.isOwnTurn()).toBe(false);
  });

  it('a turn another device started is never own', () => {
    const { view, ws } = connect();
    let seen: boolean | null = null;
    view.result.current.onAgentEndRef.current = () => { seen = view.result.current.isOwnTurn(); };
    act(() => {
      ws.deliver({ type: 'user_message_received', chatId: 'chat-1', message: { id: 'msg-other', role: 'user', content: 'hi' } });
    });
    act(() => { ws.deliver({ type: 'text_delta', delta: 'Hello.', chatId: 'chat-1' }); });
    expect(view.result.current.ownTurn).toBe(false);
    act(() => { ws.deliver({ type: 'agent_end', chatId: 'chat-1' }); });
    expect(seen).toBe(false);
    expect(ws.types()).not.toContain('tts_auto');
  });

  it('a stop ends it (the press, and the server confirming)', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('long job'); });
    act(() => { view.result.current.abort(); });
    expect(view.result.current.ownTurn).toBe(false);

    act(() => { view.result.current.sendPrompt('again'); });
    expect(view.result.current.ownTurn).toBe(true);
    act(() => { ws.deliver({ type: 'turn_stopped', chatId: 'chat-1', restored: [], cancelled: 0 }); });
    expect(view.result.current.ownTurn).toBe(false);
  });

  it('an error or api_error ends it', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('x'); });
    act(() => { ws.deliver({ type: 'error', error: 'boom' }); });
    expect(view.result.current.ownTurn).toBe(false);

    act(() => { view.result.current.sendPrompt('y'); });
    act(() => { ws.deliver({ type: 'api_error', error: 'rate limited', chatId: 'chat-1' }); });
    expect(view.result.current.ownTurn).toBe(false);
  });

  it('moving to another chat ends it', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('x'); });
    act(() => { ws.deliver({ type: 'chat_history', chatId: 'chat-2', messages: [] }); });
    expect(view.result.current.ownTurn).toBe(false);
  });

  it('a snapshot saying the chat is idle ends it (a reconnect after the turn ended offline)', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('x'); });
    act(() => { ws.deliver({ type: 'chat_status', isStreaming: false, chatId: 'chat-1' }); });
    expect(view.result.current.ownTurn).toBe(false);
  });

  it('a refused send (no chat yet) marks nothing and sends no opt-in', () => {
    const view = renderHook(() => useChatSocket());
    mounted.push(view);
    const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    act(() => { ws.triggerOpen(); });
    view.result.current.onOwnTurnStartRef.current = () => view.result.current.setTtsAuto(true, 'browser', true);
    let ok = true;
    act(() => { ok = view.result.current.sendPrompt('x'); });
    expect(ok).toBe(false);
    expect(view.result.current.ownTurn).toBe(false);
    expect(ws.types()).not.toContain('tts_auto');
  });
});
