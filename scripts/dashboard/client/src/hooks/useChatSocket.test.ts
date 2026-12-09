// @vitest-environment jsdom
/**
 * The chat socket's WIRE. Three things here are load-bearing rather than
 * cosmetic, and each was found unpinned by review:
 *
 *  - THE PER-TURN `{ phoenix: true }` FLAG. `useWakeAgent` passes it to
 *    `sendPrompt`, and the server reads `msg.phoenix` to inject the spoken
 *    write-confirmation contract (routes/realtime/chat.js -> phoenixBlockOrEmpty)
 *    so the agent PROPOSES rather than performs a state-changing action. The
 *    wake-agent suite only proved the flag reaches its own mock; nothing proved
 *    it reaches the socket, so deleting the line that puts it on the payload was
 *    a green, silent removal of a SAFETY behaviour. (The server half is pinned in
 *    test/chat-phoenix-flag.test.js.)
 *  - `tts_error` MUST REACH THE WINDOW. Every other tts_* case republishes the
 *    server message as a tagged window CustomEvent; tts_error did not, so the
 *    listener that ends a speech session on a failed answer was dead code and the
 *    wake gate stayed latched "the app is talking".
 *  - THE PEEK CLEAR MUST CARRY ITS TURN. Two capture sessions share this socket,
 *    and an unattributed clear is accepted by both -- so one microphone's finalize
 *    blanked the other's live captions.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useChatSocket } from './useChatSocket';
import type { UseChatSocketOptions } from './useChatSocket';
import type { GeoReading } from '../lib/geolocation';
import { CHAT_TTS_SOURCE } from '../lib/tts-event-source';
import { OPEN_CHAT_PANEL_EVENT } from '../lib/chat-open';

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
  /** Deliver a server JSON message, exactly as the browser would. */
  deliver(msg: unknown) { this.onmessage?.({ data: JSON.stringify(msg) }); }
  /** The JSON frames this client sent, parsed. */
  frames(): Array<Record<string, unknown>> {
    return this.sent
      .filter((f): f is string => typeof f === 'string')
      .map((f) => JSON.parse(f) as Record<string, unknown>);
  }
}

const mounted: Array<{ unmount: () => void }> = [];

/** A socket the server has NOT yet told which chat it shows. */
function connectBare(opts?: UseChatSocketOptions) {
  const view = renderHook(() => useChatSocket(opts));
  mounted.push(view);
  const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
  act(() => { ws.triggerOpen(); });
  return { view, ws };
}

/** As the real server does on connect: open, then a chat_history naming the chat shown. */
function connect(opts?: UseChatSocketOptions) {
  const c = connectBare(opts);
  act(() => { c.ws.deliver({ type: 'chat_history', chatId: 'chat-1', messages: [] }); });
  return c;
}

beforeEach(() => {
  FakeWebSocket.instances = [];
  sessionStorage.clear();
  vi.stubGlobal('WebSocket', FakeWebSocket);
  // The hook pre-fetches the kokoro voice list on mount; irrelevant here.
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
});

afterEach(() => {
  for (const view of mounted.splice(0)) view.unmount();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the per-turn voice flag on the wire', () => {
  it('puts { phoenix: true } on the prompt payload', () => {
    const { view, ws } = connect();
    act(() => {
      view.result.current.sendPrompt('delete my notes', undefined, { phoenix: true });
    });

    const prompt = ws.frames().find((f) => f.type === 'prompt');
    expect(prompt, 'a prompt frame must have been sent').toBeTruthy();
    expect(prompt!.text).toBe('delete my notes');
    // The server reads exactly this key. Without it the agent stops asking before
    // it changes anything, and nothing else in the app would notice.
    expect(prompt!.phoenix).toBe(true);
  });

  it('does NOT set it on an ordinary typed turn', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('what time is it'); });

    const prompt = ws.frames().find((f) => f.type === 'prompt')!;
    expect('phoenix' in prompt).toBe(false);
  });
});

/**
 * THE POSITION IS ATTACHED HERE, in the socket, and not by any caller.
 *
 * It used to be attached in ChatPanel's `sendPromptWithContext`, which every
 * TYPED path went through -- and the wake agent does not, because it lives in
 * Layout and calls `sendPrompt` directly. So for three months every spoken
 * "where am I" reached the model with no coordinates on it while every typed
 * turn carried them. That is visible in the session transcripts: five location
 * blocks ever recorded, all on typed turns, and every Phoenix turn asking about
 * location has none.
 *
 * A caller that must not forget cannot be the place the rule lives. These tests
 * pin the rule at the one point every path already goes through.
 */
describe('a failed session start', () => {
  // Server: channelRouter.prompt sends status 'initializing', then getOrCreateSession
  // throws (deadline, 2026-09-29) and routes/realtime/chat.js sends {type:'error'}.
  // 'ready' is only sent on SUCCESS, so the error itself has to end the preparing phase.
  it('leaves the preparing phase and shows the error when the server sends {type:error}', () => {
    const { view, ws } = connect();
    act(() => { ws.deliver({ type: 'status', status: 'initializing' }); });
    expect(view.result.current.agentPhase).toBe('preparing');
    expect(view.result.current.statusMessage).toBe('Initializing session...');

    act(() => { ws.deliver({ type: 'error', error: 'chat session did not start within 45s' }); });

    expect(view.result.current.statusMessage).toBeNull();
    expect(view.result.current.isStreaming).toBe(false);
    expect(view.result.current.agentPhase).toBe('idle');
    const last = view.result.current.messages[view.result.current.messages.length - 1];
    expect(last.content).toBe('chat session did not start within 45s');
  });

  it('counts every error reply (errorCount), so a caller holding a request can tell it was refused', () => {
    const { view, ws } = connect();
    expect(view.result.current.errorCount).toBe(0);
    act(() => { ws.deliver({ type: 'error', error: 'Agent file not found: AGENTS/general-manager.md' }); });
    expect(view.result.current.errorCount).toBe(1);
    act(() => { ws.deliver({ type: 'error', error: 'again' }); });
    expect(view.result.current.errorCount).toBe(2);
  });
});

describe('the position on the wire', () => {
  const FIX: GeoReading = { latitude: 38.4557, longitude: -97.6885, accuracy: 14, at: 1_700_000_000 };

  it('rides a PHOENIX turn, exactly as it rides a typed one', async () => {
    const { view, ws } = connect({ locationForTurn: async () => ({ status: 'ok', reading: FIX }) });
    await act(async () => {
      view.result.current.sendPrompt('what is near me', undefined, { phoenix: true });
    });

    const prompt = ws.frames().find((f) => f.type === 'prompt')!;
    expect(prompt.phoenix).toBe(true);
    // The server reads exactly these three keys (routes/realtime/chat.js:542).
    expect(prompt.location).toEqual({ latitude: 38.4557, longitude: -97.6885, accuracy: 14 });
  });

  it('rides a typed turn', async () => {
    const { view, ws } = connect({ locationForTurn: async () => ({ status: 'ok', reading: FIX }) });
    await act(async () => { view.result.current.sendPrompt('what is near me'); });

    const prompt = ws.frames().find((f) => f.type === 'prompt')!;
    expect(prompt.location).toEqual({ latitude: 38.4557, longitude: -97.6885, accuracy: 14 });
  });

  it('sends no location key at all while sharing is off', async () => {
    const { view, ws } = connect({ locationForTurn: async () => ({ status: 'off' }) });
    await act(async () => { view.result.current.sendPrompt('hello'); });

    const prompt = ws.frames().find((f) => f.type === 'prompt')!;
    expect('location' in prompt).toBe(false);
  });

  it('marks the message when sharing was ON and the device could not deliver', async () => {
    const { view, ws } = connect({
      locationForTurn: async () => ({ status: 'failed', reason: 'denied' }),
    });
    await act(async () => { view.result.current.sendPrompt('where am I'); });

    const prompt = ws.frames().find((f) => f.type === 'prompt')!;
    expect('location' in prompt).toBe(false);
    // The turn still goes -- a missing fix must not cost the user their message.
    // But it must not go SILENTLY: the whole reason this went unnoticed for
    // months is that a failed send looked identical to a good one.
    const msgs = view.result.current.messages;
    const sent = msgs[msgs.length - 1];
    expect(sent.location).toEqual({ failure: 'denied' });
  });

  it('marks a delivered turn with the accuracy it was sent at', async () => {
    const { view } = connect({ locationForTurn: async () => ({ status: 'ok', reading: FIX }) });
    await act(async () => { view.result.current.sendPrompt('where am I'); });

    const msgs = view.result.current.messages;
    expect(msgs[msgs.length - 1].location).toEqual({ accuracyM: 14 });
  });

  it('leaves the message unmarked while sharing is off', async () => {
    const { view } = connect({ locationForTurn: async () => ({ status: 'off' }) });
    await act(async () => { view.result.current.sendPrompt('hello'); });

    const msgs = view.result.current.messages;
    expect(msgs[msgs.length - 1].location).toBeUndefined();
  });
});

describe('tts_error', () => {
  it('republishes it as a tagged window event, like every other tts_* message', () => {
    const seen: Array<Record<string, unknown>> = [];
    const listener = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener('tts_error', listener);
    try {
      const { view, ws } = connect();
      act(() => { ws.deliver({ type: 'tts_error', ttsSessionId: 'tts-1', message: 'worker died' }); });

      expect(seen).toHaveLength(1);
      expect(seen[0].__ttsSource).toBe(CHAT_TTS_SOURCE);
      expect(seen[0].ttsSessionId).toBe('tts-1');
      // Still reported in the transcript as well.
      expect(view.result.current.messages.some((m) => m.content.includes('worker died'))).toBe(true);
    } finally {
      window.removeEventListener('tts_error', listener);
    }
  });
});

describe('stt_accepted', () => {
  it('is exposed with its turn id, a NEW object per message', () => {
    const { view, ws } = connect();
    expect(view.result.current.sttAccepted).toBeNull();
    act(() => { ws.deliver({ type: 'stt_accepted', turnId: 7 }); });
    const first = view.result.current.sttAccepted;
    expect(first?.turnId).toBe(7);
    act(() => { ws.deliver({ type: 'stt_accepted', turnId: 7 }); });
    expect(view.result.current.sttAccepted).not.toBe(first);
  });
});

describe('stt_error (2026-10-08)', () => {
  // It ends the capture session's final wait for THAT turn early: the server's
  // finalize watchdog answers a wedged worker with this and no final.
  it('is exposed with its turn id and message, a NEW object per message', () => {
    const { view, ws } = connect();
    expect(view.result.current.sttError).toBeNull();
    act(() => { ws.deliver({ type: 'stt_error', turnId: 9, message: 'worker crashed' }); });
    const first = view.result.current.sttError;
    expect(first).toMatchObject({ turnId: 9, message: 'worker crashed' });
    act(() => { ws.deliver({ type: 'stt_error', turnId: 9, message: 'worker crashed' }); });
    expect(view.result.current.sttError).not.toBe(first);
  });

  it('still shows the system row it always showed', () => {
    const { view, ws } = connect();
    act(() => { ws.deliver({ type: 'stt_error', turnId: 9, message: 'worker crashed' }); });
    expect(view.result.current.messages.at(-1)?.content).toBe('STT Error: worker crashed');
  });
});

describe('stt_stop names its turn (2026-10-08)', () => {
  // The server answers a stop it has no stream for with a 'no_stream' final FOR
  // THE TURN THE STOP NAMED; without the id it guesses the connection's last.
  it('carries the turn id on the wire', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.stopStt({ turnId: 42 }); });
    expect(ws.frames().find((f) => f.type === 'stt_stop')).toEqual({ type: 'stt_stop', turnId: 42 });
  });
});

describe('isStreaming does not survive a dead link (2026-10-08)', () => {
  // A latched "the agent is answering" kept the wake agent in its reply wait for
  // 6 min 40 s on 2026-10-08 (15:01:24 -> 15:08:01) after a turn that sent
  // nothing. The reconnect's chat_status restores the truth.
  it('resets to false when the socket closes', () => {
    const { view, ws } = connect();
    act(() => { ws.deliver({ type: 'chat_status', isStreaming: true }); });
    expect(view.result.current.isStreaming).toBe(true);
    act(() => { ws.close(); });
    expect(view.result.current.isStreaming).toBe(false);
  });
});

describe('live captions', () => {
  it('attributes the partial to the turn the server says it belongs to', () => {
    const { view, ws } = connect();
    act(() => { ws.deliver({ type: 'stt_partial', text: 'what time', turnId: 7 }); });
    expect(view.result.current.sttPeek).toEqual({ text: 'what time', turnId: 7 });
  });

  it('CLEARS them for that same turn, not for everybody on the socket', () => {
    // The clear used to be the shared EMPTY_VOICE_PEEK, i.e. turnId null, which
    // every session accepts -- so one microphone finalizing blanked the other's
    // captions mid-sentence.
    const { view, ws } = connect();
    act(() => { ws.deliver({ type: 'stt_partial', text: 'what time', turnId: 7 }); });
    act(() => { ws.deliver({ type: 'stt_final', text: 'what time is it', chunkId: 'c1', timestamp: 't', turnId: 7 }); });

    expect(view.result.current.sttPeek).toEqual({ text: '', turnId: 7 });
    expect(view.result.current.sttResult).toEqual({
      text: 'what time is it', chunkId: 'c1', timestamp: 't', turnId: 7,
    });
  });

  it('publishes a final that carries NO text -- it is what ends the turn', () => {
    // The capture session holds the connection's ONE stream until the final
    // lands, because a competing stt_start would kill the finalize carrying the
    // transcript. Dropping the empty final here left the microphone claimed for
    // the session's whole 5s deferred-final timeout: say the wake word in that
    // window and it was refused with "the microphone is busy", naming a
    // microphone the user could see was already idle.
    const { view, ws } = connect();
    act(() => { ws.deliver({ type: 'stt_final', text: '', chunkId: 'c9', timestamp: 't', turnId: 7 }); });

    expect(view.result.current.sttResult).toEqual({
      text: '', chunkId: 'c9', timestamp: 't', turnId: 7,
    });
  });
});

describe('the capture claim', () => {
  it('exposes ONE claim per connection, stable across re-renders', () => {
    // It is what stops the composer microphone and the wake agent both opening a
    // turn on the connection's single server-side stream. A claim recreated on
    // render would arbitrate nothing.
    const { view } = connect();
    const first = view.result.current.captureClaim;
    expect(first).toBeTruthy();
    act(() => { view.rerender(); });
    expect(view.result.current.captureClaim).toBe(first);
  });
});

/**
 * SUBAGENT TRACE. A chat turn can spawn three subagents, each a full agent
 * session up to 15 minutes, and each able to spawn three of its own. Until the
 * server started emitting these events the only thing the UI ever saw was
 * `tool_start` for spawn_subagent and then silence, so there was no way to tell
 * how far one had got or to stop it.
 *
 * Accumulated RAW here and derived at render by the task page's SubagentPanel,
 * so the two surfaces cannot disagree about what "running" means.
 */
describe('the subagent trace on the wire', () => {
  const spawn = {
    type: 'subtask_spawn', seq: 0, task: 'chat', ts: '2026-09-16T00:00:00.000Z',
    elapsedMs: 5, subagentId: 'sub-1', goal: 'research the thing', maxSteps: 15,
  };

  it('starts empty, so a chat with no subagents draws no panel', () => {
    const { view } = connect();
    expect(view.result.current.subagentTrace).toEqual([]);
  });

  it('accumulates the four subtask_* events in arrival order', () => {
    const { view, ws } = connect();
    act(() => {
      ws.deliver(spawn);
      ws.deliver({ ...spawn, seq: 1, type: 'subtask_activity', step: 3, event: 'tool_call', tool: 'read_file' });
      ws.deliver({ ...spawn, seq: 2, type: 'subtask_complete', outcome: 'completed', cost: 0.0123 });
    });

    const trace = view.result.current.subagentTrace;
    expect(trace.map((e) => e.type)).toEqual(['subtask_spawn', 'subtask_activity', 'subtask_complete']);
    expect(trace[0].subagentId).toBe('sub-1');
    expect(trace[2].cost).toBe(0.0123);
  });

  it('keeps subtask_error, which is how a failed subagent is told apart from a hung one', () => {
    const { view, ws } = connect();
    act(() => {
      ws.deliver(spawn);
      ws.deliver({ ...spawn, seq: 1, type: 'subtask_error', error: 'timed out after 15 minutes' });
    });

    expect(view.result.current.subagentTrace[1].error).toBe('timed out after 15 minutes');
  });

  it('clears when New chat lands on another chat', () => {
    const { view, ws } = connect();
    act(() => { ws.deliver(spawn); });
    expect(view.result.current.subagentTrace).toHaveLength(1);

    act(() => { view.result.current.newSession(); });
    const req = ws.frames().find((f) => f.type === 'new_session')!;
    act(() => { ws.deliver({ type: 'chat_history', chatId: 'chat-new', messages: [], requestId: req.requestId }); });
    expect(view.result.current.subagentTrace).toEqual([]);
  });

  it('appends a system note when the agent started a fresh chat (movedFrom new_chat)', () => {
    const { view, ws } = connect();
    act(() => { ws.deliver({ type: 'chat_history', chatId: 'chat-2', messages: [], movedFrom: { chatId: 'chat-1', title: 'Old plans', action: 'new_chat' } }); });
    const last = view.result.current.messages.at(-1);
    expect(last?.role).toBe('system');
    expect(last?.content).toBe('Fresh chat started. The previous chat "Old plans" is in the sidebar.');
  });

  it('tells the view a harness switch CONTINUED another chat (continuedFrom), naming it and the new harness', () => {
    // Chat UX plan E: a used chat picked onto the other harness becomes a new chat;
    // the panel toasts "Continued on <Harness> from <title>".
    const { view, ws } = connect();
    const onContinued = vi.fn();
    view.result.current.onContinuedFromRef.current = onContinued;
    act(() => { ws.deliver({ type: 'chat_history', chatId: 'chat-2', chatBackend: 'claude-code', messages: [], continuedFrom: { chatId: 'chat-1', title: 'Trip plan' } }); });
    expect(onContinued).toHaveBeenCalledWith({ chatId: 'chat-1', title: 'Trip plan' }, 'claude-code');
    act(() => { ws.deliver({ type: 'chat_history', chatId: 'chat-2', chatBackend: 'claude-code', messages: [] }); });
    expect(onContinued).toHaveBeenCalledTimes(1);
  });

  it('omits the title in the note when the previous chat had none, and adds none for a fork', () => {
    const { view, ws } = connect();
    act(() => { ws.deliver({ type: 'chat_history', chatId: 'chat-2', messages: [], movedFrom: { chatId: 'chat-1', title: null, action: 'new_chat' } }); });
    expect(view.result.current.messages.at(-1)?.content).toBe('Fresh chat started. The previous chat is in the sidebar.');
    act(() => { ws.deliver({ type: 'chat_history', chatId: 'chat-3', messages: [], movedFrom: { chatId: 'chat-2', title: 'x', action: 'fork' } }); });
    expect(view.result.current.messages).toEqual([]);
  });

  it('clears when a DIFFERENT chat is opened', () => {
    const { view, ws } = connect();
    act(() => { ws.deliver({ type: 'chat_history', messages: [], chatId: 'chat-a' }); });
    act(() => { ws.deliver(spawn); });
    expect(view.result.current.subagentTrace).toHaveLength(1);

    act(() => { ws.deliver({ type: 'chat_history', messages: [], chatId: 'chat-b' }); });
    expect(view.result.current.subagentTrace).toEqual([]);
  });

  it('SURVIVES a mid-turn reconnect, which replays chat_history for the SAME chat', () => {
    // Blanking on every chat_history would hide subagents that are still
    // running -- the exact phantom this whole change exists to remove.
    const { view, ws } = connect();
    act(() => { ws.deliver({ type: 'chat_history', messages: [], chatId: 'chat-a' }); });
    act(() => { ws.deliver(spawn); });

    act(() => { ws.deliver({ type: 'chat_history', messages: [], chatId: 'chat-a' }); });
    expect(view.result.current.subagentTrace).toHaveLength(1);
  });
});

/**
 * A JUST-SENT MESSAGE IS REWINDABLE WITHOUT A RELOAD (2026-09-28, owner report
 * "Failed to rewind: Message not found in chat ... msg-..."). The on-screen user
 * message's id rides the prompt as `messageId`, and the server persists the
 * message under it (test/chat-rewind-message-id.test.js). Before this the server
 * minted its own id, so rewinding a message sent in this session asked for an id
 * the chat on disk never had -- a reload (server ids) was the only way out. The
 * workspace socket already did this (useWorkspaceAgentSocket).
 */
describe('the on-screen message id on the wire', () => {
  it('sends the displayed user message id as messageId', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('rewind me later'); });

    const prompt = ws.frames().find((f) => f.type === 'prompt')!;
    const shown = view.result.current.messages.find((m) => m.role === 'user' && m.content === 'rewind me later');
    expect(shown, 'the user message must be on screen').toBeTruthy();
    expect(prompt.messageId).toBe(shown!.id);
  });

  it('a caller-supplied messageId is the id on screen AND on the wire (voice Undo, 2026-10-29)', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('undo me', undefined, { phoenix: true, messageId: 'msg-1-voice' }); });

    const prompt = ws.frames().find((f) => f.type === 'prompt')!;
    expect(prompt.messageId).toBe('msg-1-voice');
    expect(view.result.current.messages.some((m) => m.id === 'msg-1-voice' && m.content === 'undo me')).toBe(true);
  });
});

/**
 * AGENT ACTIVITY (plan 2026-09-28-agent-activity.md section 10 "Wire"). The
 * run's live record is folded ONLY from `activity` messages, seeded by
 * `chat_history.runActivity`, and at agent_end / a terminal error it goes onto the
 * run's last assistant message. It is also the one source of "which tool is
 * running": agentPhase reads it, and the legacy tool_start / tool_end are inert.
 */
describe('agent activity', () => {
  const REPORTED = { thinking: 'text', toolInput: true, toolOutput: true, toolProgress: true };
  const activity = (event: Record<string, unknown>) => ({ type: 'activity', harness: 'pi', reported: REPORTED, event });
  const toolStart = activity({ type: 'tool_start', stepId: 't1', tool: 'bash', input: { command: 'ls' } });
  const toolEnd = activity({ type: 'tool_end', stepId: 't1', outcome: 'ok', output: 'a.txt' });

  it('builds liveActivity from activity messages and derives tool-running from it', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('list files'); });
    act(() => {
      ws.deliver(activity({ type: 'thinking_delta', delta: 'hmm' }));
      ws.deliver(toolStart);
    });
    const live = view.result.current.liveActivity;
    expect(live?.harness).toBe('pi');
    expect(live?.items.map((i) => i.kind)).toEqual(['thinking', 'tool']);
    expect(view.result.current.agentPhase).toBe('tool-running');

    act(() => { ws.deliver(toolEnd); });
    expect(view.result.current.liveActivity?.items[1]).toMatchObject({ status: 'done', output: 'a.txt' });
    expect(view.result.current.agentPhase).not.toBe('tool-running');
  });

  it('ignores the legacy tool_start / tool_end for the tool state', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('list files'); });
    act(() => { ws.deliver({ type: 'tool_start', toolCallId: 'x', toolName: 'bash', toolInput: {} }); });
    expect(view.result.current.liveActivity).toBeNull();
    expect(view.result.current.agentPhase).not.toBe('tool-running');
  });

  it('attaches the live record to the run\'s last assistant message at agent_end, and clears it', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('list files'); });
    act(() => {
      ws.deliver(toolStart);
      ws.deliver(toolEnd);
      ws.deliver({ type: 'text_delta', delta: 'checking' });
      ws.deliver({ type: 'turn_end' });
      ws.deliver({ type: 'text_delta', delta: 'one file' });
      ws.deliver({ type: 'turn_end' });
    });
    const record = view.result.current.liveActivity;
    expect(record).not.toBeNull();
    act(() => { ws.deliver({ type: 'agent_end' }); });

    const msgs = view.result.current.messages;
    expect(msgs.map((m) => m.content)).toEqual(['list files', 'checking', 'one file']);
    expect(msgs[2].activity, 'on the LAST assistant message of the run').toBe(record);
    expect(msgs[1].activity).toBeUndefined();
    expect('tools' in msgs[1], 'activity supersedes the per-turn tools list').toBe(false);
    expect(view.result.current.liveActivity).toBeNull();
  });

  it('attaches the live record at a terminal error too', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('list files'); });
    act(() => {
      ws.deliver(toolStart);
      ws.deliver({ type: 'text_delta', delta: 'partial' });
      ws.deliver({ type: 'turn_end' });
      ws.deliver({ type: 'error', error: 'provider exploded' });
    });
    const msgs = view.result.current.messages;
    expect(msgs.find((m) => m.content === 'partial')?.activity?.items).toHaveLength(1);
    expect(msgs.at(-1)?.role).toBe('system');
    expect(view.result.current.liveActivity).toBeNull();
  });

  it('seeds liveActivity from chat_history.runActivity, keeps saved message activity, and null clears', () => {
    const { view, ws } = connect();
    const saved = { v: 1, harness: 'pi', reported: REPORTED, items: [{ kind: 'tool', stepId: 's', tool: 'read', input: 'x', status: 'done', startedAt: 1, endedAt: 2 }] };
    const running = { v: 1, harness: 'pi', reported: REPORTED, items: [{ kind: 'tool', stepId: 'r', tool: 'bash', input: 'sleep 5', status: 'running', startedAt: 3 }] };
    act(() => {
      ws.deliver({
        type: 'chat_history', chatId: 'c1',
        messages: [
          { id: 'u', role: 'user', content: 'q', timestamp: 1 },
          { id: 'a', role: 'assistant', content: 'r', timestamp: 2, activity: saved },
        ],
        runActivity: running,
      });
      ws.deliver({ type: 'chat_status', isStreaming: true });
    });
    expect(view.result.current.messages[1].activity).toEqual(saved);
    expect(view.result.current.liveActivity).toEqual(running);
    expect(view.result.current.agentPhase).toBe('tool-running');

    act(() => { ws.deliver({ type: 'chat_history', chatId: 'c1', messages: [], runActivity: null }); });
    expect(view.result.current.liveActivity).toBeNull();
  });

  it('a prompt sent mid-run is QUEUED and leaves the run\'s activity; the record clears when the next run starts', () => {
    // A dead run's record (no terminal event came) must not bleed into the next run.
    // Since queued messages (chat UX plan L) the next run starts at its echo, not at
    // the send: the send only queues it behind the run in flight.
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('first'); });
    act(() => { ws.deliver(toolStart); });
    expect(view.result.current.liveActivity).not.toBeNull();
    act(() => { view.result.current.sendPrompt('second'); });
    expect(view.result.current.liveActivity).not.toBeNull();
    const second = (ws.sent as string[]).map((f) => JSON.parse(f)).filter((f) => f.type === 'prompt').at(-1).messageId;
    act(() => { ws.deliver({ type: 'user_message_received', chatId: 'chat-1', message: { id: second, role: 'user', content: 'second', timestamp: 1 } }); });
    expect(view.result.current.liveActivity).toBeNull();
  });
});

/**
 * PARALLEL MAIN CHATS (docs/plans/2026-10-01-main-chat-parallel-and-delete.md). Each
 * chat runs on its own, so this socket can receive the tail of a turn in a chat it
 * has just left. Every stream event names its chat; one for a chat this tab is not
 * showing must not land in the transcript on screen.
 */
describe('parallel chats on one socket', () => {
  const showChat = (ws: FakeWebSocket, chatId: string) => {
    act(() => { ws.deliver({ type: 'chat_history', chatId, messages: [] }); });
  };

  it('applies a stream event for the chat it shows', () => {
    const { view, ws } = connect();
    showChat(ws, 'A');
    act(() => { ws.deliver({ type: 'text_delta', delta: 'hello', chatId: 'A' }); });
    act(() => { ws.deliver({ type: 'turn_end', chatId: 'A' }); });
    expect(view.result.current.messages.map((m) => m.content)).toEqual(['hello']);
  });

  it('drops a stream event for a chat it is not showing', () => {
    const { view, ws } = connect();
    showChat(ws, 'A');
    act(() => {
      ws.deliver({ type: 'text_delta', delta: 'from B', chatId: 'B' });
      ws.deliver({ type: 'turn_end', chatId: 'B' });
      ws.deliver({ type: 'agent_end', chatId: 'B' });
    });
    expect(view.result.current.messages).toEqual([]);
    expect(view.result.current.isStreaming).toBe(false);
  });

  it('does not let the old chat\'s turn end land in the chat it just switched to', () => {
    const { view, ws } = connect();
    showChat(ws, 'A');
    act(() => { ws.deliver({ type: 'text_delta', delta: 'partial A', chatId: 'A' }); });
    // The switch and A's late events arrive in ONE batch, before any re-render.
    act(() => {
      ws.deliver({ type: 'chat_history', chatId: 'B', messages: [] });
      ws.deliver({ type: 'text_delta', delta: ' more A', chatId: 'A' });
      ws.deliver({ type: 'agent_end', chatId: 'A' });
    });
    expect(view.result.current.messages).toEqual([]);
    expect(view.result.current.currentStreamText).toBe('');
  });

  it('drops a subagent event of another chat', () => {
    const { view, ws } = connect();
    showChat(ws, 'A');
    act(() => { ws.deliver({ type: 'subtask_spawn', runId: 'r', seq: 0, chatId: 'B' }); });
    expect(view.result.current.subagentTrace).toEqual([]);
  });

  it('a reconnect NAMES its own chat on the URL and asks for nothing after opening', () => {
    // 2026-10-18: the server used to land a reconnect on its default chat and the
    // tab moved back with open_chat -- a visible flip, and a refused prompt.
    vi.useFakeTimers();
    try {
      const { ws } = connect();
      showChat(ws, 'A');
      act(() => { ws.close(); });
      act(() => { vi.advanceTimersByTime(10_000); });
      const next = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
      expect(next).not.toBe(ws);
      expect(new URL(next.url).searchParams.get('chat')).toBe('A');
      act(() => { next.triggerOpen(); });
      expect(next.frames().some((f) => f.type === 'open_chat')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('switching chats does not reconnect the socket', () => {
    const { view, ws } = connect();
    showChat(ws, 'A');
    const before = FakeWebSocket.instances.length;
    act(() => { view.result.current.openChat('B'); });
    showChat(ws, 'B');
    expect(FakeWebSocket.instances.length).toBe(before);
  });

  it('drops an old chat\'s subagent event at every moment of a New chat', () => {
    const { view, ws } = connect();
    showChat(ws, 'A');
    act(() => { view.result.current.newSession(); });
    act(() => { ws.deliver({ type: 'subtask_spawn', runId: 'r', seq: 0, chatId: 'other' }); });
    const req = ws.frames().find((f) => f.type === 'new_session')!;
    act(() => { ws.deliver({ type: 'chat_history', chatId: 'N', messages: [], requestId: req.requestId }); });
    act(() => { ws.deliver({ type: 'subtask_spawn', runId: 'r', seq: 1, chatId: 'A' }); });
    expect(view.result.current.subagentTrace).toEqual([]);
  });

  it('moving to another chat ends the old chat\'s thinking and status display', () => {
    const { view, ws } = connect();
    showChat(ws, 'A');
    act(() => {
      ws.deliver({ type: 'thinking', isThinking: true, chatId: 'A' });
      ws.deliver({ type: 'status', status: 'compacting', chatId: 'A' });
    });
    expect(view.result.current.isThinking).toBe(true);
    showChat(ws, 'B');
    expect(view.result.current.isThinking).toBe(false);
    expect(view.result.current.statusMessage).toBe(null);
  });
});

// A SEND WAITS FOR THE SWITCH IT FOLLOWS (2026-10-18). A request that moves the tab
// carries a requestId; the server echoes it on the chat_history (or error) that
// answers. Until then the composer cannot send: the words would name the chat the
// tab is leaving, and the server would refuse them.
describe('the switch window', () => {
  it('holds a send between openChat and its chat_history, then sends into the new chat', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.openChat('chat-B'); });
    const req = ws.frames().find((f) => f.type === 'open_chat')!;
    expect(typeof req.requestId).toBe('string');
    let ok: boolean | undefined;
    act(() => { ok = view.result.current.sendPrompt('too soon'); });
    expect(ok).toBe(false);
    expect(ws.frames().some((f) => f.type === 'prompt')).toBe(false);
    act(() => { ws.deliver({ type: 'chat_history', chatId: 'chat-B', messages: [], requestId: req.requestId }); });
    act(() => { ok = view.result.current.sendPrompt('now'); });
    expect(ok).toBe(true);
    expect(ws.frames().find((f) => f.type === 'prompt')!.chatId).toBe('chat-B');
  });

  it('a failed switch (error echoing the request) releases the hold on the chat still shown', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.openChat('chat-gone'); });
    const req = ws.frames().find((f) => f.type === 'open_chat')!;
    act(() => { ws.deliver({ type: 'error', error: 'Failed to open chat: Chat not found', requestId: req.requestId }); });
    let ok: boolean | undefined;
    act(() => { ok = view.result.current.sendPrompt('still here'); });
    expect(ok).toBe(true);
    expect(ws.frames().find((f) => f.type === 'prompt')!.chatId).toBe('chat-1');
  });

  it('a reconnect releases the hold (the new socket names the chat still shown)', () => {
    vi.useFakeTimers();
    try {
      const { view, ws } = connect();
      act(() => { view.result.current.openChat('chat-B'); });
      act(() => { ws.close(); });
      act(() => { vi.advanceTimersByTime(10_000); });
      const next = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
      act(() => { next.triggerOpen(); });
      act(() => { next.deliver({ type: 'chat_history', chatId: 'chat-1', messages: [] }); });
      let ok: boolean | undefined;
      act(() => { ok = view.result.current.sendPrompt('after reconnect'); });
      expect(ok).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('newSessionThenSend sends the words into the NEW chat once it lands', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.newSessionThenSend('daily plan'); });
    expect(ws.frames().some((f) => f.type === 'prompt')).toBe(false);
    const req = ws.frames().find((f) => f.type === 'new_session')!;
    act(() => { ws.deliver({ type: 'chat_history', chatId: 'chat-new', messages: [], requestId: req.requestId }); });
    const prompt = ws.frames().find((f) => f.type === 'prompt')!;
    expect(prompt.chatId).toBe('chat-new');
    expect(prompt.text).toBe('daily plan');
    expect(view.result.current.messages.map((m) => m.content)).toEqual(['daily plan']);
  });

  it('newSessionThenSend on a failed New chat keeps the words visible', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.newSessionThenSend('keep me'); });
    const req = ws.frames().find((f) => f.type === 'new_session')!;
    act(() => { ws.deliver({ type: 'error', error: 'Failed to start a new chat: boom', requestId: req.requestId }); });
    expect(ws.frames().some((f) => f.type === 'prompt')).toBe(false);
    expect(view.result.current.messages.some((m) => m.role === 'system' && m.content.includes('keep me'))).toBe(true);
  });
});

// A prompt names the chat on screen at the moment it is sent (2026-10-15), and
// runs there (2026-10-20). Two spoken turns landed in a pi chat because a page
// reload had silently put the General tab on the server's default chat; the
// owner's rule is that the message goes to the chat on screen at the keypress.
describe('the chat on screen', () => {
  it('names the chat it shows on every prompt', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('hello'); });
    expect(ws.frames().find((f) => f.type === 'prompt')!.chatId).toBe('chat-1');
  });

  it('refuses before any chat is shown: returns false, shows and sends nothing', () => {
    const { view, ws } = connectBare();
    let ok: boolean | undefined;
    act(() => { ok = view.result.current.sendPrompt('too early'); });
    expect(ok).toBe(false);
    expect(view.result.current.messages).toEqual([]);
    expect(view.result.current.isStreaming).toBe(false);
    expect(ws.frames().some((f) => f.type === 'prompt')).toBe(false);
  });

  it('refuses while the socket is not open', () => {
    const { view, ws } = connect();
    act(() => { ws.readyState = FakeWebSocket.CONNECTING; });
    let ok: boolean | undefined;
    act(() => { ok = view.result.current.sendPrompt('offline'); });
    expect(ok).toBe(false);
    expect(view.result.current.messages).toEqual([]);
  });

  it('remembers the chat this window shows, and a fresh socket names it on the URL', () => {
    const first = connect();
    act(() => { first.ws.deliver({ type: 'chat_history', chatId: 'chat-claude', messages: [] }); });
    expect(sessionStorage.getItem('secretary-main-chat-id')).toBe('chat-claude');
    first.view.unmount();
    // A reload: a new hook instance with no chat in memory.
    const { ws } = connectBare();
    expect(new URL(ws.url).searchParams.get('chat')).toBe('chat-claude');
    expect(ws.frames().some((f) => f.type === 'open_chat')).toBe(false);
  });

  it('the server echo of a prompt this tab sent does not show the message twice', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('hello from here'); });
    const sent = ws.frames().find((f) => f.type === 'prompt')!;
    act(() => {
      ws.deliver({ type: 'user_message_received', chatId: sent.chatId, message: { id: sent.messageId, role: 'user', content: 'hello from here', timestamp: 1 } });
    });
    expect(view.result.current.messages.filter((m) => m.role === 'user')).toHaveLength(1);
  });

  it('a prompt sent from another device appears as a user message', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.sendPrompt('mine'); });
    const sent = ws.frames().find((f) => f.type === 'prompt')!;
    act(() => {
      ws.deliver({ type: 'user_message_received', chatId: sent.chatId, message: { id: 'msg-from-phone', role: 'user', content: 'from my phone', timestamp: 2 } });
    });
    expect(view.result.current.messages.filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['mine', 'from my phone']);
  });

  // The chat is fixed at the KEYPRESS (2026-10-20): the send path may await a
  // location fix (up to 15 s) while the owner clicks on to the next chat, and the
  // prompt must still name the chat it was typed in -- the server runs it there.
  it('a slow location read that ends after the tab moved still sends with the chat it was typed in', async () => {
    let release: (v: { status: 'off' }) => void = () => {};
    const { view, ws } = connect({ locationForTurn: () => new Promise((r) => { release = r; }) });
    act(() => { ws.deliver({ type: 'chat_history', chatId: 'chat-A', messages: [] }); });
    act(() => { view.result.current.sendPrompt('typed in A'); });
    act(() => { ws.deliver({ type: 'chat_history', chatId: 'chat-B', messages: [] }); });
    await act(async () => { release({ status: 'off' }); });
    const prompt = ws.frames().find((f) => f.type === 'prompt')!;
    expect(prompt).toMatchObject({ text: 'typed in A', chatId: 'chat-A' });
    expect(view.result.current.messages.some((m) => m.role === 'user')).toBe(false);
  });

  it('a chat_missing refusal for a chat the tab has left still shows the words, and nothing is re-sent', () => {
    const { view, ws } = connect();
    act(() => { ws.deliver({ type: 'chat_history', chatId: 'chat-A', messages: [] }); });
    act(() => { view.result.current.sendPrompt('words for a deleted chat'); });
    const sent = ws.frames().find((f) => f.type === 'prompt')!;
    act(() => { ws.deliver({ type: 'chat_history', chatId: 'chat-B', messages: [] }); });
    act(() => {
      ws.deliver({ type: 'error', code: 'chat_missing', error: 'That chat no longer exists; the message was not sent', chatId: 'chat-A', messageId: sent.messageId });
    });
    const msgs = view.result.current.messages;
    expect(msgs.some((m) => m.role === 'system' && m.content.includes('"words for a deleted chat"'))).toBe(true);
    expect(ws.frames().filter((f) => f.type === 'prompt')).toHaveLength(1);
    expect(ws.frames().some((f) => f.type === 'open_chat')).toBe(false);
    expect(msgs.some((m) => m.role === 'user')).toBe(false);
    expect(view.result.current.isStreaming).toBe(false);
  });

  it('any other error for a chat not on screen is still dropped', () => {
    const { view, ws } = connect();
    act(() => { ws.deliver({ type: 'chat_history', chatId: 'chat-B', messages: [] }); });
    act(() => { ws.deliver({ type: 'error', error: 'boom from elsewhere', chatId: 'chat-A' }); });
    expect(view.result.current.messages).toEqual([]);
  });

  it('a backend switch is not optimistic: the header follows the server', () => {
    const { view } = connect();
    expect(view.result.current.backend).toBe('pi');
    act(() => { view.result.current.setBackend('claude-code'); });
    expect(view.result.current.backend).toBe('pi');
  });
});

// Unread is decided by WATCHING, not by having a socket (2026-10-20): this
// socket is app-wide and keeps showing its chat with the panel closed, so the
// panel says when a person can see it. Server half: test/chat-unread-watch.test.js.
describe('watching', () => {
  it('sends watch only on a change, and says watch:true again on a reconnect', () => {
    const { view, ws } = connect();
    act(() => { view.result.current.setWatching(false); });
    expect(ws.frames().filter((f) => f.type === 'watch')).toEqual([]);
    act(() => { view.result.current.setWatching(true); });
    act(() => { view.result.current.setWatching(true); });
    expect(ws.frames().filter((f) => f.type === 'watch')).toEqual([{ type: 'watch', watching: true }]);

    vi.useFakeTimers();
    act(() => { ws.close(); });
    act(() => { vi.advanceTimersByTime(30000); });
    vi.useRealTimers();
    const next = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    expect(next).not.toBe(ws);
    act(() => { next.triggerOpen(); });
    expect(next.frames().filter((f) => f.type === 'watch')).toEqual([{ type: 'watch', watching: true }]);
  });
});

describe('a PINNED socket (a second General chat in a split pane, owner 2026-10-30)', () => {
  it('names its own chat on the URL, never the window reload memory, and never writes that memory', () => {
    sessionStorage.setItem('secretary-main-chat-id', 'chat-window');
    const { ws } = connectBare({ pinnedChatId: 'chat-pinned' });
    expect(ws.url).toContain('chat=chat-pinned');
    expect(ws.url).not.toContain('chat-window');
    act(() => { ws.deliver({ type: 'chat_history', chatId: 'chat-pinned', messages: [] }); });
    expect(sessionStorage.getItem('secretary-main-chat-id')).toBe('chat-window');
  });
});

describe('show_chat (the General Manager\'s fleet show, 2026-11-01)', () => {
  it('opens the named chat in the panel, through the same event a Ctrl+K pick uses', () => {
    const { ws } = connect();
    const seen: unknown[] = [];
    const onOpen = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener(OPEN_CHAT_PANEL_EVENT, onOpen);
    act(() => { ws.deliver({ type: 'show_chat', key: 'fw-church/c-9' }); });
    window.removeEventListener(OPEN_CHAT_PANEL_EVENT, onOpen);
    expect(seen).toEqual([{ chat: 'fw-church/c-9' }]);
  });
});
