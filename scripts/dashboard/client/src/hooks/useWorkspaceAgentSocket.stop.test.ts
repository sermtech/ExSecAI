// @vitest-environment jsdom
/**
 * "Stop really stops": the client half of the abort contract.
 *
 * Wire (shared with useChatSocket.stop.test.ts): the first press sends
 * { type: 'abort' }, a press while a stop is pending sends { type: 'abort',
 * force: true }; the server answers EVERY abort with one
 * { type: 'turn_stopped', chatId, restored, cancelled }. `restored` are prompts
 * that were queued and never reached the agent (never persisted): their bubbles
 * go and their words go back to the composer. A late agent_end for the stopped
 * run must not chime or auto-play.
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
  act(() => { ws.deliver({ type: 'agent_history', chatId: 'ac-1', chats: [{ id: 'ac-1' }], messages: [], backend: 'pi', model: null }); });
  return { view, ws };
}

const aborts = (ws: FakeWebSocket) => ws.frames().filter((f) => f.type === 'abort');
const stopped = (over: Record<string, unknown> = {}) => ({
  type: 'turn_stopped', chatId: 'ac-1', restored: [], cancelled: 0, ...over,
});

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

describe('abort escalation', () => {
  it('first press sends a plain abort and sets isStopping; the second forces', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('work'); });
    expect(view.result.current.isStopping).toBe(false);

    act(() => { view.result.current.abort(); });
    expect(aborts(ws)).toEqual([{ type: 'abort' }]);
    expect(view.result.current.isStopping).toBe(true);

    act(() => { view.result.current.abort(); });
    expect(aborts(ws)).toEqual([{ type: 'abort' }, { type: 'abort', force: true }]);
  });

  it('a stop after the previous one was confirmed is plain again', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('a'); });
    act(() => { view.result.current.abort(); });
    act(() => { ws.deliver(stopped()); });
    act(() => { view.result.current.sendPrompt('b'); });
    act(() => { view.result.current.abort(); });
    expect(aborts(ws)).toEqual([{ type: 'abort' }, { type: 'abort' }]);
  });
});

describe('turn_stopped', () => {
  it('ends streaming and stopping', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('work'); });
    act(() => { view.result.current.abort(); });
    act(() => { ws.deliver(stopped()); });
    expect(view.result.current.isStreaming).toBe(false);
    expect(view.result.current.isStopping).toBe(false);
  });

  it('keeps the partial answer the same way agent_end does, with no completion announcement', () => {
    const { view, ws } = connect();
    const onEnd = vi.fn();
    const onTurn = vi.fn();
    view.result.current.onAgentEndRef.current = onEnd;
    view.result.current.onTurnEndRef.current = onTurn;
    act(() => { view.result.current.sendPrompt('work'); });
    act(() => { ws.deliver({ type: 'text_delta', delta: 'half an ans' }); });
    act(() => { ws.deliver(stopped()); });
    const last = view.result.current.messages[view.result.current.messages.length - 1];
    expect(last).toMatchObject({ role: 'assistant', content: 'half an ans' });
    expect(view.result.current.currentStreamText).toBe('');
    expect(onEnd).not.toHaveBeenCalled();
    expect(onTurn).not.toHaveBeenCalled();
  });

  it('removes restored bubbles and hands their text to the composer', () => {
    const { view, ws } = connect();
    const onRestore = vi.fn();
    view.result.current.onRestoreDraftRef.current = onRestore;
    act(() => { view.result.current.sendPrompt('first'); });
    act(() => { view.result.current.sendPrompt('second'); });
    act(() => { view.result.current.sendPrompt('third'); });
    const ids = ws.frames().filter((f) => f.type === 'prompt').map((f) => f.messageId as string);
    act(() => {
      ws.deliver(stopped({ restored: [{ messageId: ids[1], text: 'second' }, { messageId: ids[2], text: 'third' }] }));
    });
    const contents = view.result.current.messages.map((m) => m.content);
    expect(contents).toEqual(['first']);
    expect(onRestore).toHaveBeenCalledTimes(1);
    expect(onRestore).toHaveBeenCalledWith('second\n\nthird');
  });

  it('restores an item with no messageId, and does not call back when nothing is restored', () => {
    const { view, ws } = connect();
    const onRestore = vi.fn();
    view.result.current.onRestoreDraftRef.current = onRestore;
    act(() => { ws.deliver(stopped()); });
    expect(onRestore).not.toHaveBeenCalled();
    act(() => { ws.deliver(stopped({ restored: [{ messageId: null, text: 'orphan' }] })); });
    expect(onRestore).toHaveBeenCalledWith('orphan');
  });

  it('adds one notice when queued messages were cancelled, none when zero', () => {
    const { view, ws } = connect();
    act(() => { ws.deliver(stopped()); });
    expect(view.result.current.messages).toHaveLength(0);
    act(() => { ws.deliver(stopped({ cancelled: 2 })); });
    expect(view.result.current.messages).toHaveLength(1);
    expect(view.result.current.messages[0]).toMatchObject({
      role: 'system', content: '2 queued messages were cancelled before the agent read them.',
    });
    act(() => { ws.deliver(stopped({ cancelled: 1 })); });
    expect(view.result.current.messages[1].content).toBe('1 queued message was cancelled before the agent read it.');
  });

  it('ignores a turn_stopped for another chat', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('work'); });
    act(() => { ws.deliver(stopped({ chatId: 'other' })); });
    expect(view.result.current.isStreaming).toBe(true);
  });
});

describe('a late agent_end after turn_stopped', () => {
  it('does not fire the completion callback', () => {
    const { view, ws } = connect();
    const onEnd = vi.fn();
    view.result.current.onAgentEndRef.current = onEnd;
    act(() => { view.result.current.sendPrompt('work'); });
    act(() => { ws.deliver(stopped()); });
    act(() => { ws.deliver({ type: 'agent_end' }); });
    expect(onEnd).not.toHaveBeenCalled();
    expect(view.result.current.isStreaming).toBe(false);
  });

  it('a genuine agent_end after a NEW prompt still announces', () => {
    const { view, ws } = connect();
    const onEnd = vi.fn();
    view.result.current.onAgentEndRef.current = onEnd;
    act(() => { view.result.current.sendPrompt('a'); });
    act(() => { ws.deliver(stopped()); });
    act(() => { view.result.current.sendPrompt('b'); });
    act(() => { ws.deliver({ type: 'agent_end' }); });
    expect(onEnd).toHaveBeenCalledTimes(1);
  });
});

describe('isStopping also clears on', () => {
  it.each([
    ['agent_end', { type: 'agent_end' }],
    ['error', { type: 'error', error: 'boom' }],
    ['a snapshot with the turn not active', { type: 'agent_history', chatId: 'ac-1', messages: [], turnActive: false }],
  ])('%s', (_name, frame) => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('work'); });
    act(() => { view.result.current.abort(); });
    expect(view.result.current.isStopping).toBe(true);
    act(() => { ws.deliver(frame); });
    expect(view.result.current.isStopping).toBe(false);
  });
});

describe('the 10 s safety net', () => {
  it('unsticks the UI and says the server did not confirm', () => {
    vi.useFakeTimers();
    const { view } = connect();
    act(() => { view.result.current.sendPrompt('work'); });
    act(() => { view.result.current.abort(); });
    act(() => { vi.advanceTimersByTime(9_999); });
    expect(view.result.current.isStopping).toBe(true);
    act(() => { vi.advanceTimersByTime(2); });
    expect(view.result.current.isStopping).toBe(false);
    expect(view.result.current.isStreaming).toBe(false);
    const last = view.result.current.messages[view.result.current.messages.length - 1];
    expect(last).toMatchObject({
      role: 'system',
      content: 'Stop was sent but the server did not confirm; the agent may still be running.',
    });
  });

  it('is cancelled by turn_stopped', () => {
    vi.useFakeTimers();
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('work'); });
    act(() => { view.result.current.abort(); });
    act(() => { ws.deliver(stopped()); });
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(view.result.current.messages.some((m) => m.role === 'system')).toBe(false);
  });

  it('does not restart on the force press', () => {
    vi.useFakeTimers();
    const { view } = connect();
    act(() => { view.result.current.sendPrompt('work'); });
    act(() => { view.result.current.abort(); });
    act(() => { vi.advanceTimersByTime(6_000); });
    act(() => { view.result.current.abort(); });
    act(() => { vi.advanceTimersByTime(4_100); });
    expect(view.result.current.isStopping).toBe(false);
  });
});
