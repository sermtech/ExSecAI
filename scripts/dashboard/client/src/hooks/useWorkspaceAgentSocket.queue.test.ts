// @vitest-environment jsdom
/**
 * Queued messages on a workspace-agent chat (chat UX plan L, 2026-10-29). The
 * server always held a prompt sent mid-turn (WorkspaceAgentManager._promptQueue);
 * now it says so (`prompt_queued`), says when it starts (`prompt_dequeued`, then
 * `user_message_received`) or was taken back (`prompt_dequeued {cancelled:true}`),
 * and names the held prompts on `agent_history.queued`. Same wire and helpers as
 * useChatSocket.queue.test.ts (lib/prompt-queue.ts). Server half:
 * test/workspace-agent-turn-lifecycle.test.js (group 7), test/workspace-agent-ws.test.js.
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

function connect(history: Record<string, unknown> = {}) {
  const view = renderHook(() => useWorkspaceAgentSocket('fw-work', { chatId: 'ac-1' }));
  mounted.push(view);
  const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
  act(() => { ws.triggerOpen(); });
  act(() => {
    ws.deliver({ type: 'agent_history', chatId: 'ac-1', chats: [{ id: 'ac-1' }], messages: [], backend: 'pi', model: null, turnActive: false, ...history });
  });
  return { view, ws };
}

const lastPromptId = (ws: FakeWebSocket) => ws.frames().filter((f) => f.type === 'prompt').at(-1)!.messageId as string;
const ids = (view: { result: { current: { messages: Array<{ id: string }> } } }) => view.result.current.messages.map((m) => m.id);

function oneRunningOneHeld() {
  const env = connect();
  const { view, ws } = env;
  act(() => { view.result.current.sendPrompt('first'); });
  const first = lastPromptId(ws);
  act(() => { ws.deliver({ type: 'user_message_received', chatId: 'ac-1', message: { id: first, role: 'user', content: 'first', timestamp: 1 } }); });
  act(() => { ws.deliver({ type: 'text_delta', chatId: 'ac-1', delta: 'answer one' }); });
  act(() => { view.result.current.sendPrompt('second'); });
  const second = lastPromptId(ws);
  act(() => { ws.deliver({ type: 'prompt_queued', chatId: 'ac-1', messageId: second, text: 'second', position: 1 }); });
  return { ...env, first, second };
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

describe('workspace chat: a prompt sent while the agent works', () => {
  it('is queued from the first frame and stays queued when the server holds it', () => {
    const { view, second } = oneRunningOneHeld();
    expect(view.result.current.queuedIds).toEqual([second]);
  });

  it('when it starts it leaves the queue and moves after the reply it waited behind', () => {
    const { view, ws, second } = oneRunningOneHeld();
    act(() => { ws.deliver({ type: 'turn_end', chatId: 'ac-1', text: 'answer one' }); });
    act(() => { ws.deliver({ type: 'agent_end', chatId: 'ac-1' }); });
    act(() => { ws.deliver({ type: 'prompt_dequeued', chatId: 'ac-1', messageId: second }); });
    expect(view.result.current.queuedIds).toEqual([]);
    expect(view.result.current.isStreaming).toBe(true);
    expect(ids(view).at(-1)).toBe(second);
    expect(view.result.current.messages.at(-2)?.role).toBe('assistant');
  });

  it('Remove and Edit send cancel_queued; Edit refills this composer, Remove does not', () => {
    const { view, ws, second } = oneRunningOneHeld();
    const restore = vi.fn();
    view.result.current.onRestoreDraftRef.current = restore;
    act(() => { view.result.current.editQueued(second); });
    expect(ws.frames().at(-1)).toEqual({ type: 'cancel_queued', messageId: second });
    act(() => { ws.deliver({ type: 'prompt_dequeued', chatId: 'ac-1', messageId: second, cancelled: true, text: 'second' }); });
    expect(restore).toHaveBeenCalledWith('second');
    expect(ids(view)).not.toContain(second);
    expect(view.result.current.queuedIds).toEqual([]);
  });

  it('a snapshot (reconnect) restores the held prompts as queued bubbles', () => {
    const { view } = connect({
      turnActive: true,
      messages: [{ id: 'u1', role: 'user', content: 'first' }],
      queued: [{ messageId: 'q1', text: 'second', position: 1 }],
    });
    expect(view.result.current.queuedIds).toEqual(['q1']);
    expect(ids(view)).toEqual(['u1', 'q1']);
  });

  it('a later snapshot keeps a held bubble this socket sent (it is not in the transcript)', () => {
    const { view, ws, second } = oneRunningOneHeld();
    act(() => {
      ws.deliver({ type: 'agent_history', chatId: 'ac-1', chats: [{ id: 'ac-1' }], messages: [{ id: 'x', role: 'user', content: 'first' }], backend: 'pi', model: null, turnActive: true, queued: [{ messageId: second, text: 'second', position: 1 }] });
    });
    expect(ids(view).filter((id) => id === second)).toHaveLength(1);
    expect(view.result.current.queuedIds).toEqual([second]);
  });
});
