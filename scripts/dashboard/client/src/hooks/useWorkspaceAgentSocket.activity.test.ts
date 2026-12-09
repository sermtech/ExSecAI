// @vitest-environment jsdom
/**
 * Agent activity on the workspace socket (plan 2026-09-28-agent-activity.md
 * section 10 "Wire"): the live record is folded ONLY from `activity` messages
 * (which carry chatId like every other event here), seeded by
 * `agent_history.runActivity` -- the panel mounts only the ACTIVE tab, so a tab
 * switch mid-run is a fresh socket and this seed is how the tools it already
 * ran come back -- and attached to the run's last assistant message at
 * agent_end or a terminal error. agentPhase is derived from it.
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

function connect(options: UseWorkspaceAgentSocketOptions = { chatId: 'ac-1' }) {
  const view = renderHook(() => useWorkspaceAgentSocket('fw-work', options));
  mounted.push(view);
  const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
  act(() => { ws.triggerOpen(); });
  return { view, ws };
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

const REPORTED = { thinking: 'redacted', toolInput: true, toolOutput: true, toolProgress: false };
const activity = (event: Record<string, unknown>) =>
  ({ type: 'activity', chatId: 'ac-1', harness: 'claude-code', reported: REPORTED, event });
const toolStart = activity({ type: 'tool_start', stepId: 't1', tool: 'Bash', input: { command: 'ls' } });
const toolEnd = activity({ type: 'tool_end', stepId: 't1', outcome: 'error', output: 'nope' });

describe('workspace agent activity', () => {
  it('builds liveActivity from activity messages and derives tool-running from it', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('ls'); });
    act(() => { ws.deliver(toolStart); });
    expect(view.result.current.liveActivity?.harness).toBe('claude-code');
    expect(view.result.current.liveActivity?.items).toHaveLength(1);
    expect(view.result.current.agentPhase).toBe('tool-running');

    act(() => { ws.deliver(toolEnd); });
    expect(view.result.current.liveActivity?.items[0]).toMatchObject({ status: 'error', output: 'nope' });
    expect(view.result.current.agentPhase).toBe('processing-results');

    // A new step starts: its tools are none yet, so the phase is no longer
    // "processing results" of the previous step (the old per-turn semantics).
    act(() => { ws.deliver({ type: 'turn_end', text: '' }); });
    expect(view.result.current.agentPhase).toBe('preparing-response');
  });

  it('ignores the legacy tool_start / tool_end for the tool state', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('ls'); });
    act(() => { ws.deliver({ type: 'tool_start', stepId: 's-0', tool: 'ls' }); });
    expect(view.result.current.liveActivity).toBeNull();
    expect(view.result.current.agentPhase).toBe('preparing-response');
  });

  it('attaches the live record to the run\'s last assistant message at agent_end, and clears it', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('ls'); });
    act(() => {
      ws.deliver(toolStart);
      ws.deliver(toolEnd);
      ws.deliver({ type: 'turn_end', text: 'step one' });
      ws.deliver({ type: 'turn_end', text: 'final answer' });
    });
    const record = view.result.current.liveActivity;
    act(() => { ws.deliver({ type: 'agent_end' }); });
    const msgs = view.result.current.messages;
    expect(msgs.map((m) => m.content)).toEqual(['ls', 'step one', 'final answer']);
    expect(msgs[2].activity).toBe(record);
    expect(msgs[1].activity).toBeUndefined();
    expect('tools' in msgs[1], 'activity supersedes the per-turn tools list').toBe(false);
    expect(view.result.current.liveActivity).toBeNull();
  });

  it('attaches the live record at a terminal error', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('ls'); });
    act(() => {
      ws.deliver(toolStart);
      ws.deliver({ type: 'turn_end', text: 'partial' });
      ws.deliver({ type: 'error', error: 'provider exploded' });
    });
    const msgs = view.result.current.messages;
    expect(msgs.find((m) => m.content === 'partial')?.activity?.items).toHaveLength(1);
    expect(view.result.current.liveActivity).toBeNull();
  });

  it('seeds liveActivity from agent_history.runActivity, carries message activity through the mapping, null clears', () => {
    const { view, ws } = connect({ chatId: 'ac-1' });
    const saved = { v: 1, harness: 'claude-code', reported: REPORTED, items: [{ kind: 'tool', stepId: 's', tool: 'Read', input: 'x', status: 'done', startedAt: 1, endedAt: 2, outputOmitted: true }] };
    const running = { v: 1, harness: 'claude-code', reported: REPORTED, items: [{ kind: 'tool', stepId: 'r', tool: 'Bash', input: 'sleep 5', status: 'running', startedAt: 3 }] };
    act(() => {
      ws.deliver({
        type: 'agent_history', chatId: 'ac-1', turnActive: true,
        messages: [
          { id: 'u', role: 'user', content: 'q' },
          { id: 'a', role: 'assistant', content: 'r', activity: saved },
        ],
        runActivity: running,
      });
    });
    expect(view.result.current.messages[1].activity).toEqual(saved);
    expect(view.result.current.messages[0].activity).toBeUndefined();
    expect(view.result.current.liveActivity).toEqual(running);
    expect(view.result.current.agentPhase).toBe('tool-running');

    act(() => { ws.deliver({ type: 'agent_history', chatId: 'ac-1', turnActive: false, messages: [], runActivity: null }); });
    expect(view.result.current.liveActivity).toBeNull();
    // `agent_history.activity` is the chat-activity ROW (running/queued/error),
    // a different thing -- it must never be read as the run's record.
    act(() => {
      ws.deliver({
        type: 'agent_history', chatId: 'ac-1', turnActive: true, messages: [],
        activity: { workspaceId: 'w', chatId: 'ac-1', state: 'running', startedAt: 5 },
        runActivity: null,
      });
    });
    expect(view.result.current.liveActivity).toBeNull();
  });

  it('a prompt sent mid-run is QUEUED and leaves the run\'s activity; the record clears when the next run starts', () => {
    // A dead run's record (no terminal event came) must not bleed into the next run.
    // Since queued messages (chat UX plan L) the next run starts at its echo, not at
    // the send: the server holds a prompt sent mid-turn.
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('first'); });
    act(() => { ws.deliver(toolStart); });
    expect(view.result.current.liveActivity).not.toBeNull();
    act(() => { view.result.current.sendPrompt('second'); });
    expect(view.result.current.liveActivity).not.toBeNull();
    const second = (ws.sent as string[]).map((f) => JSON.parse(f)).filter((f) => f.type === 'prompt').at(-1).messageId;
    act(() => { ws.deliver({ type: 'user_message_received', chatId: 'ac-1', message: { id: second, role: 'user', content: 'second', timestamp: 1 } }); });
    expect(view.result.current.liveActivity).toBeNull();
  });
});
