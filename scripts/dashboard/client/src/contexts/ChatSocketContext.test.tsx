// @vitest-environment jsdom
/**
 * THE WIRE BETWEEN THE TWO PROVIDERS.
 *
 * `useChatSocket` attaches a position only if it was GIVEN a source, and the one
 * place that gives it one is `ChatSocketProvider`. Both halves can be perfectly
 * correct while the line joining them is missing -- and that is not hypothetical:
 * deleting the argument here leaves every unit test in `useChatSocket.test.ts`
 * and `LocationProvider.test.tsx` green, the app compiling, and every chat turn
 * silently carrying nothing. This repo's most-repeated defect is a working
 * capability behind a missing wire, so the wire gets its own test.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ChatSocketProvider } from './ChatSocketContext';
import { useSharedChatSocket } from '../hooks/useSharedChatSocket';
import { useSharedLocation } from '../hooks/useSharedLocation';
import { fetchSettings, updateSettings } from '../lib/api';

vi.mock('../lib/api', () => ({
  fetchSettings: vi.fn(),
  updateSettings: vi.fn(),
}));

class FakeWebSocket {
  static OPEN = 1;
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  binaryType = 'blob';
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  sent: unknown[] = [];
  url: string;
  constructor(url: string) { this.url = url; FakeWebSocket.instances.push(this); }
  send(data: unknown) { this.sent.push(data); }
  close() { this.readyState = 3; this.onclose?.(); }
  open() { this.readyState = FakeWebSocket.OPEN; this.onopen?.(); }
  frames(): Array<Record<string, unknown>> {
    return this.sent
      .filter((f): f is string => typeof f === 'string')
      .map((f) => JSON.parse(f) as Record<string, unknown>);
  }
}

function Sender() {
  const { sendPrompt } = useSharedChatSocket();
  // Sharing hydrates from the ['settings'] query, so clicking before it lands
  // would test nothing. This reports when it is genuinely on.
  const { enabled } = useSharedLocation();
  return (
    <>
      <div data-testid="sharing">{enabled ? 'on' : 'off'}</div>
      <button data-testid="go" onClick={() => sendPrompt('where am I', undefined, { phoenix: true })}>go</button>
    </>
  );
}

beforeEach(() => {
  FakeWebSocket.instances = [];
  vi.stubGlobal('WebSocket', FakeWebSocket);
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
  vi.mocked(fetchSettings).mockReset();
  vi.mocked(updateSettings).mockReset();
  vi.mocked(fetchSettings).mockResolvedValue({ location_enabled: true } as never);
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: {
      getCurrentPosition: (ok: (p: unknown) => void) =>
        ok({ coords: { latitude: 38.4557, longitude: -97.6885, accuracy: 14 }, timestamp: Date.now() }),
    },
  });
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('ChatSocketProvider', () => {
  it('gives the socket its location source, so a spoken turn carries coordinates', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ChatSocketProvider><Sender /></ChatSocketProvider>
      </QueryClientProvider>,
    );

    const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    act(() => { ws.open(); });
    // As the real server does on connect: name the chat on screen, which every
    // prompt must carry (2026-10-15).
    act(() => { ws.onmessage?.({ data: JSON.stringify({ type: 'chat_history', chatId: 'chat-1', messages: [] }) }); });
    // Let the ['settings'] query resolve, or sharing still reads as off.
    await waitFor(() => expect(screen.getByTestId('sharing').textContent).toBe('on'));
    await act(async () => { screen.getByTestId('go').click(); });

    const prompt = await waitFor(() => {
      const f = ws.frames().find((x) => x.type === 'prompt');
      expect(f).toBeTruthy();
      return f!;
    });
    expect(prompt.phoenix).toBe(true);
    expect(prompt.location).toEqual({ latitude: 38.4557, longitude: -97.6885, accuracy: 14 });
  });
});
