// @vitest-environment jsdom
/**
 * The chat-BOUND socket (`?ws=<id>&chat=<chatId>`, plan
 * 2026-09-27-project-chat-panel.md Task 2.3) and the two replies only a bound
 * socket gets: `chat_created` (a new chat was made from this one -- the panel
 * opens it as a NEW tab, it does not morph this one) and `chat_deleted` (the
 * chat this socket IS no longer exists -- the panel closes its tab).
 *
 * Plus the in-flight answer seed: the panel mounts only the ACTIVE tab's view,
 * so switching back to a running chat is a fresh socket mid-answer, and
 * `agent_history.streamText` is the only way the text streamed so far gets back
 * on screen. The server half is pinned in test/workspace-agent-parallel.test.js.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useWorkspaceAgentSocket, type UseWorkspaceAgentSocketOptions } from './useWorkspaceAgentSocket';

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
  /** Deliver a server frame to the hook. */
  deliver(msg: Record<string, unknown>) { this.onmessage?.({ data: JSON.stringify(msg) }); }
}

const mounted: Array<{ unmount: () => void }> = [];

function connect(options: UseWorkspaceAgentSocketOptions) {
  const view = renderHook(() => useWorkspaceAgentSocket('fw-work', options));
  mounted.push(view);
  const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
  act(() => { ws.triggerOpen(); });
  return { view, ws };
}

const sentOfType = (ws: FakeWebSocket, type: string) =>
  ws.sent.map((s) => JSON.parse(String(s)) as Record<string, unknown>).filter((m) => m.type === type);

beforeEach(() => {
  FakeWebSocket.instances = [];
  vi.stubGlobal('WebSocket', FakeWebSocket);
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
});

afterEach(() => {
  for (const view of mounted.splice(0)) view.unmount();
  vi.unstubAllGlobals();
});

describe('binding', () => {
  it('puts the chat on the URL when a chatId is given', () => {
    const { ws } = connect({ chatId: 'ac-7' });
    expect(ws.url).toContain('/ws/workspace-agent?ws=fw-work&chat=ac-7');
  });

  // Every socket is bound (2026-10-15). An unbound socket routed a prompt to a
  // server-side "viewed chat" that could differ from the one on screen.
  it('opens NO socket until it has a chat id -- it never lets the server pick one', () => {
    const view = renderHook(() => useWorkspaceAgentSocket('fw-work', { chatId: null }));
    mounted.push(view);
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(view.result.current.sendPrompt('hi')).toBe(false);
  });

  it('a reconnect re-opens the SAME chat, never a default', async () => {
    const { ws } = connect({ chatId: 'ac-7' });
    act(() => { ws.close(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 1100)); });
    const next = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    expect(next).not.toBe(ws);
    expect(next.url).toContain('chat=ac-7');
  });

  it('drops an agent_history naming another chat (a broken server contract)', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { view, ws } = connect({ chatId: 'ac-7' });
    act(() => { ws.deliver({ type: 'agent_history', chatId: 'ac-9', chats: [], messages: [{ id: 'x', role: 'user', content: 'not mine' }] }); });
    expect(view.result.current.messages).toHaveLength(0);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it('takes the chat id from agent_history', () => {
    const { view, ws } = connect({ chatId: 'ac-7' });
    act(() => { ws.deliver({ type: 'agent_history', chatId: 'ac-7', chats: [], messages: [] }); });
    expect(view.result.current.chatId).toBe('ac-7');
  });
});

describe('sendPrompt reports whether it reached the server', () => {
  it('returns false, shows nothing and sends nothing while the socket is still CONNECTING', () => {
    const view = renderHook(() => useWorkspaceAgentSocket('fw-work', { chatId: 'ac-7' }));
    mounted.push(view);
    const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    let ok: boolean | undefined;
    act(() => { ok = view.result.current.sendPrompt('typed right after a tab switch'); });
    expect(ok).toBe(false);
    expect(view.result.current.messages).toHaveLength(0);
    expect(view.result.current.isStreaming).toBe(false);
    expect(ws.sent).toHaveLength(0);
  });

  it('returns true and shows the message once OPEN', () => {
    const { view, ws } = connect({ chatId: 'ac-7' });
    let ok: boolean | undefined;
    act(() => { ok = view.result.current.sendPrompt('hello'); });
    expect(ok).toBe(true);
    expect(view.result.current.messages.map((m) => m.content)).toEqual(['hello']);
    expect(sentOfType(ws, 'prompt')).toHaveLength(1);
  });
});

describe('createChat and the bound-only replies', () => {
  it('createChat sends create_chat with the harness', () => {
    const { view, ws } = connect({ chatId: 'ac-7' });
    act(() => { view.result.current.createChat('claude-code'); });
    expect(sentOfType(ws, 'create_chat')).toEqual([{ type: 'create_chat', backend: 'claude-code' }]);
  });

  it('chat_created reports the NEW chat and applies the list, leaving this chat alone', () => {
    const onChatCreated = vi.fn();
    const { view, ws } = connect({ chatId: 'ac-7', onChatCreated });
    act(() => { ws.deliver({ type: 'agent_history', chatId: 'ac-7', chats: [{ id: 'ac-7' }], messages: [{ id: 'm1', role: 'user', content: 'hi' }] }); });
    act(() => { ws.deliver({ type: 'chat_created', chatId: 'ac-8', backend: 'pi', chats: [{ id: 'ac-8' }, { id: 'ac-7' }] }); });
    expect(onChatCreated).toHaveBeenCalledWith('ac-8', 'pi', undefined);
    expect(view.result.current.chats.map((c) => c.id)).toEqual(['ac-8', 'ac-7']);
    expect(view.result.current.chatId).toBe('ac-7');
    expect(view.result.current.messages).toHaveLength(1);
  });

  it('chat_created from a harness switch names the chat it CONTINUES (continuedFrom)', () => {
    const onChatCreated = vi.fn();
    const { ws } = connect({ chatId: 'ac-7', onChatCreated });
    act(() => { ws.deliver({ type: 'chat_created', chatId: 'ac-8', backend: 'claude-code', chats: [], continuedFrom: { chatId: 'ac-7', title: 'Redesign' } }); });
    expect(onChatCreated).toHaveBeenCalledWith('ac-8', 'claude-code', { chatId: 'ac-7', title: 'Redesign' });
  });

  it('chat_deleted reports the deleted chat', () => {
    const onChatDeleted = vi.fn();
    const { ws } = connect({ chatId: 'ac-7', onChatDeleted });
    act(() => { ws.deliver({ type: 'chat_deleted', chatId: 'ac-7', chats: [] }); });
    expect(onChatDeleted).toHaveBeenCalledWith('ac-7');
  });

  it('chat_rewritten (another socket rewound this chat) asks for the history again', () => {
    const { ws } = connect({ chatId: 'ac-7' });
    const before = sentOfType(ws, 'subscribe').length;
    act(() => { ws.deliver({ type: 'chat_rewritten', chatId: 'ac-7' }); });
    expect(sentOfType(ws, 'subscribe').length).toBe(before + 1);
  });

  it('reads the LATEST callbacks, not the ones from the first render', () => {
    const first = vi.fn();
    const second = vi.fn();
    let cb = first;
    const view = renderHook(() => useWorkspaceAgentSocket('fw-work', { chatId: 'ac-7', onChatCreated: cb }));
    mounted.push(view);
    const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    act(() => { ws.triggerOpen(); });
    cb = second;
    view.rerender();
    act(() => { ws.deliver({ type: 'chat_created', chatId: 'ac-9', backend: 'pi', chats: [] }); });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith('ac-9', 'pi', undefined);
  });
});

describe('the in-flight answer on (re)attach', () => {
  it('seeds the stream buffer from agent_history.streamText', () => {
    const { view, ws } = connect({ chatId: 'ac-7' });
    act(() => { ws.deliver({ type: 'agent_history', chatId: 'ac-7', chats: [], messages: [], turnActive: true, streamText: 'The first half' }); });
    expect(view.result.current.currentStreamText).toBe('The first half');
    expect(view.result.current.isStreaming).toBe(true);
  });

  it('appends later deltas to the seed, and turn_end settles the whole answer', () => {
    const { view, ws } = connect({ chatId: 'ac-7' });
    act(() => { ws.deliver({ type: 'agent_history', chatId: 'ac-7', chats: [], messages: [], turnActive: true, streamText: 'The first half' }); });
    act(() => { ws.deliver({ type: 'text_delta', delta: ', then the rest' }); });
    act(() => { ws.deliver({ type: 'turn_end' }); });
    const last = view.result.current.messages[view.result.current.messages.length - 1];
    expect(last.content).toBe('The first half, then the rest');
    expect(view.result.current.currentStreamText).toBe('');
  });

  it('an idle snapshot leaves an empty buffer', () => {
    const { view, ws } = connect({ chatId: 'ac-7' });
    act(() => { ws.deliver({ type: 'agent_history', chatId: 'ac-7', chats: [], messages: [], turnActive: false, streamText: '' }); });
    expect(view.result.current.currentStreamText).toBe('');
  });
});

// Unread is decided by WATCHING, not by having a socket (2026-10-20): the voice
// roster holds sockets on chats nobody looks at, so only `watching` counts.
// Server half: test/chat-unread-watch.test.js.
describe('watching', () => {
  it('a socket that is not watching never says it is', () => {
    const { ws } = connect({ chatId: 'ac-7' });
    expect(sentOfType(ws, 'watch')).toEqual([]);
  });

  it('says watch:true on open, false and true again on change, and again on a reconnect', () => {
    const view = renderHook((p: { watching: boolean }) => useWorkspaceAgentSocket('fw-work', { chatId: 'ac-7', watching: p.watching }), {
      initialProps: { watching: true },
    });
    mounted.push(view);
    const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    act(() => { ws.triggerOpen(); });
    expect(sentOfType(ws, 'watch')).toEqual([{ type: 'watch', watching: true }]);

    view.rerender({ watching: false });
    view.rerender({ watching: true });
    expect(sentOfType(ws, 'watch').map((m) => m.watching)).toEqual([true, false, true]);

    vi.useFakeTimers();
    act(() => { ws.close(); });
    act(() => { vi.advanceTimersByTime(30000); });
    vi.useRealTimers();
    const next = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    expect(next).not.toBe(ws);
    act(() => { next.triggerOpen(); });
    expect(sentOfType(next, 'watch')).toEqual([{ type: 'watch', watching: true }]);
  });
});
