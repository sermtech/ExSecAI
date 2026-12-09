// @vitest-environment jsdom
/**
 * Queued messages on the main chat (chat UX plan L, 2026-10-29; finding P-1: a
 * second message sent while the agent worked showed as a normal bubble, drawn ABOVE
 * the first reply while it streamed). The server holds such a prompt and says so
 * (`prompt_queued`); it says when it starts (`prompt_dequeued`, then
 * `user_message_received`) or was taken back (`prompt_dequeued {cancelled: true}`).
 * The hook keeps `queuedIds` in queue order; the list draws those bubbles after the
 * running turn. Server half: test/chat-socket-parallel.test.js ("QUEUE").
 * Wire helpers: lib/prompt-queue.ts.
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
  frames(): Array<Record<string, unknown>> {
    return this.sent
      .filter((f): f is string => typeof f === 'string')
      .map((f) => JSON.parse(f) as Record<string, unknown>);
  }
}

const mounted: Array<{ unmount: () => void }> = [];

function connect(history: Record<string, unknown> = {}) {
  const view = renderHook(() => useChatSocket());
  mounted.push(view);
  const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
  act(() => { ws.triggerOpen(); });
  act(() => { ws.deliver({ type: 'chat_history', chatId: 'chat-1', messages: [], ...history }); });
  return { view, ws };
}

const lastPromptId = (ws: FakeWebSocket) => ws.frames().filter((f) => f.type === 'prompt').at(-1)!.messageId as string;
const ids = (view: { result: { current: { messages: Array<{ id: string }> } } }) => view.result.current.messages.map((m) => m.id);

/** One turn running ("first", streaming), then "second" sent and held by the server. */
function oneRunningOneHeld() {
  const env = connect();
  const { view, ws } = env;
  act(() => { view.result.current.sendPrompt('first'); });
  const first = lastPromptId(ws);
  act(() => { ws.deliver({ type: 'user_message_received', chatId: 'chat-1', message: { id: first, role: 'user', content: 'first', timestamp: 1 } }); });
  act(() => { ws.deliver({ type: 'text_delta', chatId: 'chat-1', delta: 'answer one' }); });
  act(() => { view.result.current.sendPrompt('second'); });
  const second = lastPromptId(ws);
  act(() => { ws.deliver({ type: 'prompt_queued', chatId: 'chat-1', messageId: second, text: 'second', position: 1 }); });
  return { ...env, first, second };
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

describe('a prompt sent while the agent works', () => {
  it('is marked queued at once (no flash above the reply) and stays queued when the server holds it', () => {
    const { view, second } = oneRunningOneHeld();
    expect(view.result.current.queuedIds).toEqual([second]);
    expect(view.result.current.isStreaming).toBe(true);
  });

  it('does not wipe the running turn\'s activity when it is sent', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('first'); });
    act(() => {
      ws.deliver({ type: 'activity', chatId: 'chat-1', harness: 'pi', reported: { thinking: true, tools: true }, event: { type: 'tool_start', stepId: 't1', tool: 'bash', input: null } });
    });
    const before = view.result.current.liveActivity;
    expect(before).not.toBeNull();
    act(() => { view.result.current.sendPrompt('second'); });
    expect(view.result.current.liveActivity).toBe(before);
  });

  it('when it starts: no longer queued, moved after the reply it waited behind, the chat busy again', () => {
    const { view, ws, first, second } = oneRunningOneHeld();
    act(() => { ws.deliver({ type: 'turn_end', chatId: 'chat-1' }); });
    act(() => { ws.deliver({ type: 'agent_end', chatId: 'chat-1' }); });
    expect(view.result.current.isStreaming).toBe(false);
    act(() => { ws.deliver({ type: 'prompt_dequeued', chatId: 'chat-1', messageId: second }); });
    expect(view.result.current.queuedIds).toEqual([]);
    expect(view.result.current.isStreaming).toBe(true);
    const order = ids(view);
    expect(order.indexOf(first)).toBe(0);
    expect(order.at(-1)).toBe(second);
    expect(view.result.current.messages[1].role).toBe('assistant');
  });

  it('started straight away by the server (it was idle after all): the echo clears the local mark', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('first'); });
    act(() => { view.result.current.sendPrompt('second'); });
    const second = lastPromptId(ws);
    expect(view.result.current.queuedIds).toEqual([second]);
    act(() => { ws.deliver({ type: 'user_message_received', chatId: 'chat-1', message: { id: second, role: 'user', content: 'second', timestamp: 1 } }); });
    expect(view.result.current.queuedIds).toEqual([]);
  });
});

describe('Remove and Edit', () => {
  it('Remove sends cancel_queued for that message; the answer takes the bubble away, the composer untouched', () => {
    const { view, ws, second } = oneRunningOneHeld();
    const restore = vi.fn();
    view.result.current.onRestoreDraftRef.current = restore;
    act(() => { view.result.current.cancelQueued(second); });
    expect(ws.frames().at(-1)).toEqual({ type: 'cancel_queued', chatId: 'chat-1', messageId: second });
    act(() => { ws.deliver({ type: 'prompt_dequeued', chatId: 'chat-1', messageId: second, cancelled: true, text: 'second' }); });
    expect(ids(view)).not.toContain(second);
    expect(view.result.current.queuedIds).toEqual([]);
    expect(restore).not.toHaveBeenCalled();
  });

  it('Edit takes it back AND puts its words in this tab\'s composer', () => {
    const { view, ws, second } = oneRunningOneHeld();
    const restore = vi.fn();
    view.result.current.onRestoreDraftRef.current = restore;
    act(() => { view.result.current.editQueued(second); });
    expect(ws.frames().at(-1)).toEqual({ type: 'cancel_queued', chatId: 'chat-1', messageId: second });
    act(() => { ws.deliver({ type: 'prompt_dequeued', chatId: 'chat-1', messageId: second, cancelled: true, text: 'second' }); });
    expect(restore).toHaveBeenCalledWith('second');
    expect(ids(view)).not.toContain(second);
  });

  it('another tab\'s Remove takes the bubble away here too, and does not touch this composer', () => {
    const { view, ws, second } = oneRunningOneHeld();
    const restore = vi.fn();
    view.result.current.onRestoreDraftRef.current = restore;
    act(() => { ws.deliver({ type: 'prompt_dequeued', chatId: 'chat-1', messageId: second, cancelled: true, text: 'second' }); });
    expect(ids(view)).not.toContain(second);
    expect(restore).not.toHaveBeenCalled();
  });

  it('a cancel that came too late (cancelled:false) leaves the bubble, now as a sent message', () => {
    const { view, ws, second } = oneRunningOneHeld();
    act(() => { view.result.current.editQueued(second); });
    act(() => { ws.deliver({ type: 'prompt_dequeued', chatId: 'chat-1', messageId: second, cancelled: false }); });
    expect(ids(view)).toContain(second);
    expect(view.result.current.queuedIds).toEqual([]);
  });
});

describe('other tabs and reloads', () => {
  it('a prompt another tab queued shows here as a queued bubble', () => {
    const { view, ws } = connect();
    act(() => { ws.deliver({ type: 'prompt_queued', chatId: 'chat-1', messageId: 'msg-9-other', text: 'from the phone', position: 1 }); });
    expect(view.result.current.queuedIds).toEqual(['msg-9-other']);
    const bubble = view.result.current.messages.find((m) => m.id === 'msg-9-other');
    expect(bubble?.role).toBe('user');
    expect(bubble?.content).toBe('from the phone');
  });

  it('a reload restores the held prompts from chat_history.queued, in order', () => {
    const { view } = connect({
      messages: [{ id: 'u1', role: 'user', content: 'first', timestamp: 1 }],
      queued: [{ messageId: 'q1', text: 'second', position: 1 }, { messageId: 'q2', text: 'third', position: 2 }],
    });
    expect(view.result.current.queuedIds).toEqual(['q1', 'q2']);
    expect(ids(view)).toEqual(['u1', 'q1', 'q2']);
  });

  it('Stop takes the restored prompts out of the queue', () => {
    const { view, ws, second } = oneRunningOneHeld();
    act(() => { ws.deliver({ type: 'turn_stopped', chatId: 'chat-1', restored: [{ messageId: second, text: 'second' }], cancelled: 0 }); });
    expect(view.result.current.queuedIds).toEqual([]);
    expect(ids(view)).not.toContain(second);
  });

  it('a queue event naming another chat is ignored', () => {
    const { view, ws } = connect();
    act(() => { ws.deliver({ type: 'prompt_queued', chatId: 'chat-2', messageId: 'msg-x', text: 'elsewhere', position: 1 }); });
    expect(view.result.current.queuedIds).toEqual([]);
  });
});
