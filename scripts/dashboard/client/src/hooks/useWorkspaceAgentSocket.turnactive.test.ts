// @vitest-environment jsdom
/**
 * agent_history's turn-liveness bit, read back into the hook's `isStreaming`.
 *
 * agent_history is the ONLY snapshot a client gets when it (re)connects, and
 * the socket is closed and reopened every time the user leaves a workspace and
 * comes back. Until this shipped it carried chats, messages, backend and model
 * but nothing about whether a turn was RUNNING, so returning to a workspace
 * whose agent was mid-tool-call rendered a settled, idle agent -- text deltas
 * are ephemeral, so nothing arrived to correct it until the next one.
 *
 * The server half is pinned in test/workspace-agent-ws.test.js (the field on
 * the wire) and test/workspace-agent-manager.test.js (the bit it reads).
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
  /** Deliver a server frame to the hook. */
  deliver(msg: Record<string, unknown>) { this.onmessage?.({ data: JSON.stringify(msg) }); }
}

const mounted: Array<{ unmount: () => void }> = [];

function connect() {
  const view = renderHook(() => useWorkspaceAgentSocket('fw-work', { chatId: 'ac-1' }));
  mounted.push(view);
  const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
  act(() => { ws.triggerOpen(); });
  return { view, ws };
}

/** The shape the server sends; only turnActive varies across these cases. */
function history(turnActive: boolean | undefined) {
  return {
    type: 'agent_history',
    chats: [{ id: 'ac-1' }],
    messages: [{ id: 'm1', role: 'user', content: 'do the thing' }],
    backend: 'pi',
    model: null,
    ...(turnActive === undefined ? {} : { turnActive }),
  };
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

describe('reconnecting to a workspace whose agent is mid-turn', () => {
  it('shows the agent as working when agent_history says turnActive', () => {
    const { view, ws } = connect();
    expect(view.result.current.isStreaming).toBe(false);

    act(() => { ws.deliver(history(true)); });

    expect(view.result.current.isStreaming).toBe(true);
    // The badge in RosterAgentSocket and the activity indicator both read this.
    expect(view.result.current.agentPhase).not.toBe('idle');
  });

  it('shows an idle agent when agent_history says the turn is over', () => {
    const { view, ws } = connect();
    act(() => { ws.deliver(history(false)); });

    expect(view.result.current.isStreaming).toBe(false);
    expect(view.result.current.agentPhase).toBe('idle');
  });

  it('clears a stale streaming state when a later agent_history reports idle', () => {
    const { view, ws } = connect();
    act(() => { ws.deliver(history(true)); });
    expect(view.result.current.isStreaming).toBe(true);

    // e.g. the user resets the chat, or reopens after the turn finished: the
    // snapshot is authoritative in BOTH directions or it would latch on.
    act(() => { ws.deliver(history(false)); });

    expect(view.result.current.isStreaming).toBe(false);
  });

  it('leaves the streaming state alone when the field is absent', () => {
    // A server that predates the field must not be read as "idle" -- absence is
    // no information, and inventing one would blank a live indicator.
    const { view, ws } = connect();
    act(() => { ws.deliver({ type: 'text_delta', delta: 'partial answer' }); });
    expect(view.result.current.isStreaming).toBe(true);

    act(() => { ws.deliver(history(undefined)); });

    expect(view.result.current.isStreaming).toBe(true);
  });
});

/**
 * ONE PROMPT IS SEVERAL TURNS (2026-09-28, owner report "secondary chats show no
 * sign of activity; I only know it is progressing from the sidebar timer"). The
 * agent loop emits a `turn_end` after EVERY step -- think, tool, think, answer --
 * and `agent_end` once when the whole run settles. `turn_end` used to clear
 * `isStreaming`, so after the first tool step the view read idle (no indicator,
 * no Stop button) while the agent kept working; measured in a browser, the
 * indicator vanished at 2.6s of a 7s run. The run is over on `agent_end` or an
 * `error`, the rule the server's own turn lock follows
 * (workspace-agent-manager.js `_buildEntry`) and useChatSocket already did.
 */
describe('a multi-step run stays busy until agent_end', () => {
  it('stays busy across tool steps and their turn_ends, and settles on agent_end', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('run ls twice, then answer'); });
    expect(view.result.current.isStreaming).toBe(true);

    act(() => {
      ws.deliver({ type: 'tool_start', stepId: 's-0', tool: 'ls' });
      ws.deliver({ type: 'tool_end', stepId: 's-0', outcome: 'ok' });
      ws.deliver({ type: 'turn_end', text: '' });
    });
    expect(view.result.current.isStreaming, 'after the first step the agent is still working').toBe(true);
    expect(view.result.current.agentPhase).not.toBe('idle');

    act(() => {
      ws.deliver({ type: 'text_delta', delta: 'done' });
      ws.deliver({ type: 'turn_end', text: 'done' });
    });
    expect(view.result.current.isStreaming).toBe(true);
    expect(view.result.current.messages.at(-1)?.content).toBe('done');

    act(() => { ws.deliver({ type: 'agent_end' }); });
    expect(view.result.current.isStreaming).toBe(false);
    expect(view.result.current.agentPhase).toBe('idle');
  });

  it('a terminal error with no agent_end still settles the run', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('fail please'); });
    act(() => {
      ws.deliver({ type: 'turn_end', text: '' });
      ws.deliver({ type: 'error', error: 'provider exploded' });
    });
    expect(view.result.current.isStreaming).toBe(false);
  });
});
