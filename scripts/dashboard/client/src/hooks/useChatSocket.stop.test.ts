// @vitest-environment jsdom
/**
 * "Stop really stops": the client half of the abort contract.
 *
 * Wire (shared with useWorkspaceAgentSocket.stop.test.ts): the first press sends
 * { type: 'abort' }, a press while a stop is pending sends { type: 'abort',
 * force: true }; the server answers EVERY abort with one
 * { type: 'turn_stopped', chatId, restored, cancelled }. `restored` are prompts
 * that were queued and never reached the agent (never persisted): their bubbles
 * go and their words go back to the composer. A late agent_end for the stopped
 * run must not chime or auto-play.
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

function connect() {
  const view = renderHook(() => useChatSocket());
  mounted.push(view);
  const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
  act(() => { ws.triggerOpen(); });
  act(() => { ws.deliver({ type: 'chat_history', chatId: 'chat-1', messages: [] }); });
  return { view, ws };
}

const aborts = (ws: FakeWebSocket) => ws.frames().filter((f) => f.type === 'abort');
const stopped = (over: Record<string, unknown> = {}) => ({
  type: 'turn_stopped', chatId: 'chat-1', restored: [], cancelled: 0, ...over,
});

beforeEach(() => {
  FakeWebSocket.instances = [];
  sessionStorage.clear();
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
    ['chat_status reporting the turn not active', { type: 'chat_status', isStreaming: false }],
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

// CHAT-22 (calm fixes, 2026-10-27): a deliberate Stop showed a red
// "[Request aborted] Request was aborted." line. An aborted run is a stop,
// not a failure: one muted "Stopped" notice. A real API error stays an error.
describe('an aborted run is a stop, not an error', () => {
  it('api_error with stopReason aborted becomes a muted "Stopped" notice', () => {
    const { view, ws } = connect();
    act(() => { ws.deliver({ type: 'api_error', chatId: 'chat-1', stopReason: 'aborted', error: 'Request was aborted.' }); });
    const last = view.result.current.messages.at(-1)!;
    expect(last.role).toBe('system');
    expect(last.content).toBe('Stopped');
    expect(last.tone).toBe('muted');
  });

  it('any other api_error is still an error', () => {
    const { view, ws } = connect();
    act(() => { ws.deliver({ type: 'api_error', chatId: 'chat-1', stopReason: 'error', error: 'overloaded' }); });
    const last = view.result.current.messages.at(-1)!;
    expect(last.content).toBe('[API error] overloaded');
    expect(last.tone).toBeUndefined();
  });
});

// LIBA-13 (calm fixes, 2026-10-27): after a reload the agent switch came back
// from history as a RED line carrying the agent's whole .md ("[Agent switched
// to liba-agent] # Agent: Liba Agent ## Role ..."). The stored message keeps
// the role for the model; on screen it is one muted line naming the agent.
describe('the agent-switch announcement', () => {
  it('a stored switch in chat_history shows as a muted line, without the role text', () => {
    const { view, ws } = connect();
    act(() => {
      ws.deliver({
        type: 'chat_history', chatId: 'chat-1', messages: [
          { id: 'm1', role: 'system', content: '[Agent switched to liba-agent]\n\n# Agent: Liba Agent\n\n## Role\nSecret prompt', timestamp: 1 },
          { id: 'm2', role: 'system', content: '[API error] overloaded', timestamp: 2 },
        ],
      });
    });
    const [sw, err] = view.result.current.messages;
    expect(sw.content).toBe('Agent switched to liba-agent');
    expect(sw.tone).toBe('muted');
    expect(err.content).toBe('[API error] overloaded');
    expect(err.tone).toBeUndefined();
  });

  it('a TAGGED switch (kind "agent_role") is read from its agent field, not the text', () => {
    const { view, ws } = connect();
    act(() => {
      ws.deliver({
        type: 'chat_history', chatId: 'chat-1', messages: [
          { id: 'm1', role: 'system', kind: 'agent_role', agent: 'coder', content: 'You write code.', timestamp: 1 },
        ],
      });
    });
    const [sw] = view.result.current.messages;
    expect(sw.content).toBe('Agent switched to coder');
    expect(sw.tone).toBe('muted');
  });

  it('the live agent_changed line is muted too', () => {
    const { view, ws } = connect();
    act(() => { ws.deliver({ type: 'agent_changed', chatId: 'chat-1', agent: 'liba-agent' }); });
    const last = view.result.current.messages.at(-1)!;
    expect(last.content).toBe('Agent switched to liba-agent');
    expect(last.tone).toBe('muted');
  });
});
