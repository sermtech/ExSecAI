// @vitest-environment jsdom
/**
 * LIBB-20: a finished Live Assist card shows the PARSED content the server sends
 * on `card_end`, never the raw streamed response with its TITLE/SUMMARY/CONTENT
 * markers. The streamed text is only the live preview while the card is open.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useLiveAssistSocket } from './useLiveAssistSocket';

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

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  send() {}
  close() { this.readyState = FakeWebSocket.CLOSED; this.onclose?.(); }
  triggerOpen() { this.readyState = FakeWebSocket.OPEN; this.onopen?.(); }
  deliver(msg: unknown) { this.onmessage?.({ data: JSON.stringify(msg) }); }
}

beforeEach(() => {
  FakeWebSocket.instances = [];
  vi.stubGlobal('WebSocket', FakeWebSocket);
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useLiveAssistSocket card content (LIBB-20)', () => {
  it('a finished card holds card_end.content, not the raw streamed markers', () => {
    const view = renderHook(() => useLiveAssistSocket());
    const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    act(() => { ws.triggerOpen(); });
    act(() => {
      ws.deliver({ type: 'session_started', sessionId: 's1' });
      ws.deliver({ type: 'card_start', cardId: 'c1', chunkId: 'k1' });
      ws.deliver({ type: 'card_delta', cardId: 'c1', text: 'TITLE: Reminder captured\nSUMMARY: Call Bob.\nCONTENT:\n' });
      ws.deliver({ type: 'card_delta', cardId: 'c1', text: 'Reminder captured - call Bob.' });
      ws.deliver({ type: 'card_end', cardId: 'c1', title: 'Reminder captured', summary: 'Call Bob.', content: 'Reminder captured - call Bob.' });
    });
    const card = view.result.current.cards.find((c) => c.cardId === 'c1');
    expect(card?.fullContent).toBe('Reminder captured - call Bob.');
    expect(card?.title).toBe('Reminder captured');
    view.unmount();
  });
});
