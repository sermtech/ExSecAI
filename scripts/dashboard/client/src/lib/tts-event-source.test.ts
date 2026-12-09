// @vitest-environment jsdom
/**
 * The chat WS (useChatSocket) and the workspace agent WS (useWorkspaceAgentSocket)
 * both dispatch tts_started/tts_audio/tts_done as UNNAMESPACED window
 * CustomEvents. ChatPanel and AgentLane are both mounted at the same time
 * (ChatPanel lives in Layout, always subscribed) and both listen on window,
 * so without a source tag either surface's TTS event would trigger the
 * other's beginSession() -- hard-stopping unrelated, in-progress audio.
 *
 * isTtsEventForSource is the pure filter each surface's listeners apply
 * before acting on a received event.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  isTtsEventForSource, CHAT_TTS_SOURCE, WORKSPACE_AGENT_TTS_SOURCE, ALL_TTS_SOURCES,
  publishSpeechActivity, subscribeAnySpeechActivity, subscribeSpeechStop, stopAllSpeech,
  type TtsEventSource,
} from './tts-event-source';

/**
 * THE ONE "EVERYBODY STOP TALKING".
 *
 * Three things open a microphone on top of a reply -- the wake word, the composer
 * mic (tap or hold), and a desk dictation key held in some other app -- and each
 * must silence EVERY surface first, or the mic records the app's own voice
 * (owner, 2026-10-18). Layout's universal stop already looped the sources; this
 * is that loop with one definition site, so a new source cannot be stoppable by
 * one caller and not another.
 */
describe('stopAllSpeech', () => {
  it('asks EVERY surface to stop, with the one reason', () => {
    const stops: Array<{ source: TtsEventSource; reason: string }> = [];
    const unsubscribes = ALL_TTS_SOURCES.map((source) =>
      subscribeSpeechStop(source, (reason) => stops.push({ source, reason })));
    try {
      stopAllSpeech('dictation');
      expect(stops.map((s) => s.source)).toEqual([...ALL_TTS_SOURCES]);
      expect(stops.every((s) => s.reason === 'dictation')).toBe(true);
    } finally {
      for (const unsubscribe of unsubscribes) unsubscribe();
    }
  });
});

describe('isTtsEventForSource', () => {
  it('accepts an event tagged with the matching source', () => {
    expect(isTtsEventForSource(CHAT_TTS_SOURCE, { __ttsSource: 'chat' })).toBe(true);
    expect(isTtsEventForSource(WORKSPACE_AGENT_TTS_SOURCE, { __ttsSource: 'workspace-agent' })).toBe(true);
  });

  it('rejects an event tagged with a foreign source', () => {
    expect(isTtsEventForSource(CHAT_TTS_SOURCE, { __ttsSource: 'workspace-agent' })).toBe(false);
    expect(isTtsEventForSource(WORKSPACE_AGENT_TTS_SOURCE, { __ttsSource: 'chat' })).toBe(false);
  });

  it('rejects an untagged event (defensive default: do not act on unknown-origin events)', () => {
    expect(isTtsEventForSource(CHAT_TTS_SOURCE, {})).toBe(false);
    expect(isTtsEventForSource(CHAT_TTS_SOURCE, null)).toBe(false);
    expect(isTtsEventForSource(CHAT_TTS_SOURCE, undefined)).toBe(false);
  });
});

describe('cross-surface window event wiring (two surfaces mounted at once)', () => {
  // Mirrors the exact shape of ChatPanel's / AgentLane's tts_started listener:
  // read detail, filter by source, call beginSession only if it passes.
  function wireListener(mySource: TtsEventSource, beginSession: (id: string) => void) {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (!isTtsEventForSource(mySource, detail)) return;
      if (detail?.ttsSessionId) beginSession(detail.ttsSessionId);
    };
    window.addEventListener('tts_started', handler);
    return () => window.removeEventListener('tts_started', handler);
  }

  let unwireChat: () => void;
  let unwireWorkspaceAgent: () => void;
  let chatBeginSession: (id: string) => void;
  let workspaceAgentBeginSession: (id: string) => void;

  beforeEach(() => {
    chatBeginSession = vi.fn();
    workspaceAgentBeginSession = vi.fn();
    unwireChat = wireListener(CHAT_TTS_SOURCE, chatBeginSession);
    unwireWorkspaceAgent = wireListener(WORKSPACE_AGENT_TTS_SOURCE, workspaceAgentBeginSession);
  });

  afterEach(() => {
    unwireChat();
    unwireWorkspaceAgent();
  });

  it('a workspace-agent tts_started does NOT begin a session on the chat surface (and vice versa)', () => {
    // Workspace dock mid-answer (session C) fires tts_started tagged workspace-agent.
    window.dispatchEvent(new CustomEvent('tts_started', {
      detail: { ttsSessionId: 'session-C', __ttsSource: WORKSPACE_AGENT_TTS_SOURCE },
    }));
    expect(workspaceAgentBeginSession).toHaveBeenCalledWith('session-C');
    expect(chatBeginSession).not.toHaveBeenCalled(); // foreign surface must not react

    // Main chat fires tts_started tagged chat (session A) -- must not touch the
    // workspace-agent surface's still-active session C.
    window.dispatchEvent(new CustomEvent('tts_started', {
      detail: { ttsSessionId: 'session-A', __ttsSource: CHAT_TTS_SOURCE },
    }));
    expect(chatBeginSession).toHaveBeenCalledWith('session-A');
    expect(workspaceAgentBeginSession).toHaveBeenCalledTimes(1); // still just the one call from session-C
  });

  it('an untagged (legacy-shaped) tts_started is ignored by both surfaces', () => {
    window.dispatchEvent(new CustomEvent('tts_started', { detail: { ttsSessionId: 'session-X' } }));
    expect(chatBeginSession).not.toHaveBeenCalled();
    expect(workspaceAgentBeginSession).not.toHaveBeenCalled();
  });
});

/**
 * THE AGGREGATE SPEECH GATE.
 *
 * The wake agent's reply gate holds the wake detector disarmed while the app is
 * talking, so it does not hear its own voice and wake itself. Until routing
 * existed there was only ever ONE speaker -- the chat surface -- so the gate
 * subscribed to that source by name.
 *
 * A voice-routed turn is answered by a WORKSPACE AGENT, which speaks through
 * its own tagged source. A gate that only watches 'chat' is deaf to that audio:
 * the detector re-arms mid-answer and the app wakes on its own reply. That is a
 * self-wake REGRESSION introduced by routing, not a pre-existing bug, which is
 * why the aggregate lands in the same phase as the delivery.
 */
describe('subscribeAnySpeechActivity', () => {
  let seen: Array<{ speaking: boolean; reason: string }>;
  let unsubscribe: () => void;

  beforeEach(() => {
    seen = [];
    unsubscribe = subscribeAnySpeechActivity((speaking, reason) => { seen.push({ speaking, reason }); });
  });
  afterEach(() => unsubscribe());

  it('reports speaking when the WORKSPACE AGENT speaks -- the case a chat-only gate misses', () => {
    publishSpeechActivity(WORKSPACE_AGENT_TTS_SOURCE, true, 'session-open');
    expect(seen.at(-1)?.speaking).toBe(true);
  });

  it('reports speaking when the chat surface speaks', () => {
    publishSpeechActivity(CHAT_TTS_SOURCE, true, 'session-open');
    expect(seen.at(-1)?.speaking).toBe(true);
  });

  it('stays speaking while ANY source is still going', () => {
    publishSpeechActivity(CHAT_TTS_SOURCE, true, 'chat-open');
    publishSpeechActivity(WORKSPACE_AGENT_TTS_SOURCE, true, 'ws-open');
    publishSpeechActivity(CHAT_TTS_SOURCE, false, 'chat-drained');
    // The workspace agent is STILL talking. Re-arming here is the two-agents
    // case: one finishes, the other is mid-sentence, and the room is not quiet.
    expect(seen.at(-1)?.speaking).toBe(true);
  });

  it('falls silent only when EVERY source has stopped', () => {
    publishSpeechActivity(CHAT_TTS_SOURCE, true, 'chat-open');
    publishSpeechActivity(WORKSPACE_AGENT_TTS_SOURCE, true, 'ws-open');
    publishSpeechActivity(CHAT_TTS_SOURCE, false, 'chat-drained');
    publishSpeechActivity(WORKSPACE_AGENT_TTS_SOURCE, false, 'ws-drained');
    expect(seen.at(-1)?.speaking).toBe(false);
  });

  it('emits only on CHANGE, so an idle page does not churn the gate', () => {
    publishSpeechActivity(CHAT_TTS_SOURCE, true, 'chat-open');
    const afterFirst = seen.length;
    publishSpeechActivity(CHAT_TTS_SOURCE, true, 'chat-still-open');
    expect(seen.length).toBe(afterFirst);
  });

  it('an untagged activity detail is ignored rather than treated as a speaker', () => {
    window.dispatchEvent(new CustomEvent('exsecai_speech_activity', { detail: { speaking: true } }));
    expect(seen.length).toBe(0);
  });
});
