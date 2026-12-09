// @vitest-environment jsdom
/**
 * The user's words on EVERY socket of a workspace-agent chat (owner report
 * 2026-10-25: "I don't see the message I typed or spoke, and no sign the agent
 * is working -- only the timer on the active window").
 *
 * Two holes, both on chats other than General:
 *  - A prompt sent on ANOTHER socket of the chat (the voice roster's, desk chat,
 *    another tab) never reached this one. The server now echoes every persisted
 *    prompt as `user_message_received`; this socket shows it and goes busy.
 *  - An `agent_history` snapshot REPLACES the transcript, and the server saves a
 *    prompt only after building the agent and reading any screen, so a snapshot
 *    built in that gap wiped the bubble just sent. A message this socket has
 *    shown but no snapshot has carried yet is kept.
 *
 * Server half: test/workspace-agent-user-echo.test.js.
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
}

const mounted: Array<{ unmount: () => void }> = [];

function connect() {
  const view = renderHook(() => useWorkspaceAgentSocket('fw-work', { chatId: 'ac-1' }));
  mounted.push(view);
  const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
  act(() => { ws.triggerOpen(); });
  return { view, ws };
}

function history(messages: Array<{ id: string; role: string; content: string }>, extra: Record<string, unknown> = {}) {
  return { type: 'agent_history', chatId: 'ac-1', chats: [{ id: 'ac-1' }], messages, backend: 'pi', model: null, turnActive: true, ...extra };
}

function echo(id: string, content: string) {
  return { type: 'user_message_received', chatId: 'ac-1', message: { id, role: 'user', content, timestamp: 1 } };
}

/** The id the hook put on the frame it sent for the last prompt. */
function lastSentId(ws: FakeWebSocket): string {
  const frames = ws.sent.map((s) => JSON.parse(String(s))).filter((f) => f.type === 'prompt');
  return frames[frames.length - 1].messageId;
}

const userContents = (msgs: Array<{ role: string; content: string }>) =>
  msgs.filter((m) => m.role === 'user').map((m) => m.content);

beforeEach(() => {
  FakeWebSocket.instances = [];
  vi.stubGlobal('WebSocket', FakeWebSocket);
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
});

afterEach(() => {
  for (const view of mounted.splice(0)) view.unmount();
  vi.unstubAllGlobals();
});

describe('a prompt sent on another socket of this chat', () => {
  it('shows the words and marks the agent working', () => {
    const { view, ws } = connect();
    act(() => { ws.deliver(history([], { turnActive: false })); });
    expect(view.result.current.isStreaming).toBe(false);

    act(() => { ws.deliver(echo('msg-voice', 'spoken words')); });

    expect(userContents(view.result.current.messages)).toEqual(['spoken words']);
    expect(view.result.current.isStreaming).toBe(true);
    expect(view.result.current.agentPhase).not.toBe('idle');
  });

  it('the sender does not show its own message twice', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('typed words'); });
    act(() => { ws.deliver(echo(lastSentId(ws), 'typed words')); });

    expect(userContents(view.result.current.messages)).toEqual(['typed words']);
  });
});

describe('a snapshot that predates the save of a just-sent prompt', () => {
  it('keeps the bubble the snapshot does not carry yet', () => {
    const { view, ws } = connect();
    act(() => { ws.deliver(history([{ id: 'm0', role: 'user', content: 'older' }], { turnActive: false })); });
    act(() => { view.result.current.sendPrompt('just sent'); });

    act(() => { ws.deliver(history([{ id: 'm0', role: 'user', content: 'older' }])); });

    expect(userContents(view.result.current.messages)).toEqual(['older', 'just sent']);
  });

  it('keeps an echoed prompt the same way', () => {
    const { view, ws } = connect();
    act(() => { ws.deliver(echo('msg-desk', 'from the desk')); });
    act(() => { ws.deliver(history([])); });

    expect(userContents(view.result.current.messages)).toEqual(['from the desk']);
  });

  it('shows it once when the snapshot does carry it, and lets a later snapshot drop it', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('confirmed'); });
    const id = lastSentId(ws);

    act(() => { ws.deliver(history([{ id, role: 'user', content: 'confirmed' }])); });
    expect(userContents(view.result.current.messages)).toEqual(['confirmed']);

    // Confirmed once, the server is the truth again: e.g. a rewind removed it.
    act(() => { ws.deliver(history([], { turnActive: false })); });
    expect(userContents(view.result.current.messages)).toEqual([]);
  });

  it('a rewind snapshot is the truth even for a message no snapshot carried yet', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('rewind me'); });

    act(() => { ws.deliver(history([], { turnActive: false, rewoundPrompt: 'rewind me', snapshotChatId: 'ac-snap' })); });

    expect(userContents(view.result.current.messages)).toEqual([]);
  });
});
