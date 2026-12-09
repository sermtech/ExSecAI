// @vitest-environment jsdom
/**
 * Where the agent socket's notices go (2026-11-09). An agent error is already a
 * system message in the conversation, so it no longer ALSO toasts: the toast sat
 * under the app header, over the chat header, on a phone. A refused send says so
 * on the chat's own notice line when the socket runs inside the chat panel
 * (ChatNoticeScope), and as a toast anywhere else (the workspace page).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { renderHook, act } from '@testing-library/react';
import { useWorkspaceAgentSocket } from './useWorkspaceAgentSocket';
import { ChatNoticeScope } from '../contexts/chat-notice-scope';

const showToast = vi.fn();
vi.mock('./useToast', () => ({ useToast: () => ({ showToast }) }));
const showChatNotice = vi.fn();
vi.mock('../lib/chat-notice', () => ({ showChatNotice: (...a: unknown[]) => showChatNotice(...a) }));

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
  /** Deliver a server frame to the hook. */
  deliver(msg: Record<string, unknown>) { this.onmessage?.({ data: JSON.stringify(msg) }); }
}

const mounted: Array<{ unmount: () => void }> = [];
const inChatPanel = ({ children }: { children: ReactNode }) => createElement(ChatNoticeScope.Provider, { value: true }, children);

function mount(open: boolean, wrapper?: (p: { children: ReactNode }) => ReturnType<typeof createElement>) {
  const view = renderHook(() => useWorkspaceAgentSocket('fw-work', { chatId: 'ac-1' }), wrapper ? { wrapper } : undefined);
  mounted.push(view);
  const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
  if (open) act(() => { ws.triggerOpen(); });
  return { view, ws };
}

beforeEach(() => {
  FakeWebSocket.instances = [];
  showToast.mockClear();
  showChatNotice.mockClear();
  vi.stubGlobal('WebSocket', FakeWebSocket);
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
});

afterEach(() => {
  for (const view of mounted.splice(0)) view.unmount();
  vi.unstubAllGlobals();
});

describe('workspace agent socket notices', () => {
  // The voice roster's background sockets render no transcript: the toast is the
  // only sign a hands-free turn failed (and the workspace page keeps its toast).
  it('outside the chat panel an agent error is still a toast', () => {
    const { ws } = mount(true);
    act(() => { ws.deliver({ type: 'error', chatId: 'ac-1', error: 'model refused' }); });
    expect(showToast).toHaveBeenCalledWith('error', 'Agent error: model refused');
  });

  it('in the chat panel an agent error is a system message in the chat and NOT a toast', () => {
    const { view, ws } = mount(true, inChatPanel);
    act(() => { ws.deliver({ type: 'error', chatId: 'ac-1', error: 'model refused' }); });
    expect(view.result.current.messages.some((m) => m.role === 'system' && m.content === 'model refused')).toBe(true);
    expect(showToast).not.toHaveBeenCalled();
    expect(showChatNotice).not.toHaveBeenCalled();
  });

  it('a skipped memory lookup is a chat notice and leaves the running turn alone', () => {
    const { view, ws } = mount(true, inChatPanel);
    const before = view.result.current.messages.length;
    act(() => { ws.deliver({ type: 'memory_skipped', chatId: 'ac-1', message: 'Answering without memory' }); });
    expect(showChatNotice).toHaveBeenCalledWith('warning', 'Answering without memory');
    expect(view.result.current.messages.length).toBe(before);
    expect(showToast).not.toHaveBeenCalled();
  });

  it('a refused send inside the chat panel goes to the chat notice line, not a toast', () => {
    const { view } = mount(false, inChatPanel);
    let sent = true;
    act(() => { sent = view.result.current.sendPrompt('hello'); });
    expect(sent).toBe(false);
    expect(showChatNotice).toHaveBeenCalledWith('error', expect.stringMatching(/Not connected yet/));
    expect(showToast).not.toHaveBeenCalled();
  });

  it('a refused send outside the chat panel (workspace page) is still a toast', () => {
    const { view } = mount(false);
    act(() => { view.result.current.sendPrompt('hello'); });
    expect(showToast).toHaveBeenCalledWith('error', expect.stringMatching(/Not connected yet/));
    expect(showChatNotice).not.toHaveBeenCalled();
  });
});
