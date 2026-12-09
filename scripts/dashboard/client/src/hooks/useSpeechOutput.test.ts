// @vitest-environment jsdom
/**
 * useSpeechOutput -- the ONE place that decides which TTS backend speaks
 * (Phase 5). Both backends must serve every consumer: chat auto-read on
 * agent_end, the workspace agent lane, per-message replay, and the wake agent's
 * reply gate.
 *
 * The kokoro half is asserted through the collaborators it must keep using (the
 * socket's tts_speak, the AudioWorklet session) and NOT re-tested here -- that
 * playback path is load-bearing and unchanged, with its own suite in
 * useTtsPlayback.test.ts.
 *
 * The browser half is asserted against the same unpleasant double as
 * browserSpeech.test.ts: `speak()` is async, `cancel()` fires nothing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useSpeechOutput, SPEECH_WATCHDOG_MS } from './useSpeechOutput';
import {
  CHAT_TTS_SOURCE, WORKSPACE_AGENT_TTS_SOURCE, SPEECH_ACTIVITY_EVENT, requestSpeechStop,
  type SpeechActivityDetail,
} from '../lib/tts-event-source';
// The speechSynthesis double is shared with browserSpeech.test.ts and
// useWakeAgent.test.tsx (lib/speechTestKit.ts): speak() is async, cancel() fires
// nothing, and there is now exactly one model of that.
import { FakeSpeechSynthesis, installFakeSpeech } from '../lib/speechTestKit';

// --- Web Audio double (kokoro playback path) ---------------------------------
class FakePort { postMessage = vi.fn(); onmessage: ((e: MessageEvent) => void) | null = null; }
/** Instances are collected so a test can drive the worklet's own
 *  `{type:'state',playing:false}` message -- the ONLY signal that says the queued
 *  audio has actually finished playing. */
const workletNodes: FakeWorkletNode[] = [];
class FakeWorkletNode {
  port = new FakePort();
  connect = vi.fn();
  disconnect = vi.fn();
  constructor() { workletNodes.push(this); }
}
class FakeGain { gain = { value: 1 }; connect() {} disconnect() {} }
class FakeAudioContext {
  state = 'running';
  sampleRate = 24000;
  destination = {};
  audioWorklet = { addModule: vi.fn(() => Promise.resolve()) };
  createGain() { return new FakeGain(); }
  // The ambient output tap (2026-08-20) hangs an AnalyserNode off the gain so
  // the surface can draw the voice you hear. Passive: nothing here is
  // connected onward, so it cannot affect what these tests measure.
  createAnalyser() {
    return {
      fftSize: 2048,
      smoothingTimeConstant: 0.2,
      getFloatTimeDomainData: (buf: Float32Array) => buf.fill(0),
      connect: () => {},
      disconnect: () => {},
    };
  }
  resume() { return Promise.resolve(); }
  suspend() { return Promise.resolve(); }
  close() { this.state = 'closed'; return Promise.resolve(); }
  addEventListener() {}
}

let synth: FakeSpeechSynthesis;

/** Every tts_* window event seen during a test, in order. */
function recordEvents() {
  const seen: Array<{ type: string; detail: Record<string, unknown> }> = [];
  const types = ['tts_started', 'tts_done', 'tts_error'] as const;
  const handler = (e: Event) =>
    seen.push({ type: e.type, detail: (e as CustomEvent).detail });
  for (const t of types) window.addEventListener(t, handler);
  return {
    seen,
    stop: () => { for (const t of types) window.removeEventListener(t, handler); },
  };
}

/**
 * Every hook mounted by a test, unmounted after it. Not optional hygiene: the hook
 * keeps window listeners for its surface's tts_* events, so an instance left
 * mounted reacts to the NEXT test's events and publishes into its listeners.
 */
const mounted: Array<{ unmount: () => void }> = [];

function setup(overrides: Partial<Parameters<typeof useSpeechOutput>[0]> = {}) {
  const speakMessage = vi.fn();
  const props = {
    backend: 'browser' as const,
    source: CHAT_TTS_SOURCE,
    volume: 80,
    speed: 1,
    language: 'en-US',
    speakMessage,
    ...overrides,
  };
  const view = renderHook((p: Parameters<typeof useSpeechOutput>[0]) => useSpeechOutput(p), {
    initialProps: props,
  });
  mounted.push(view);
  return { view, speakMessage, props };
}

/** Every speech-activity publication for one surface, in order. */
function recordActivity(source = CHAT_TTS_SOURCE) {
  const seen: SpeechActivityDetail[] = [];
  const handler = (e: Event) => {
    const detail = (e as CustomEvent<SpeechActivityDetail>).detail;
    if (detail.source === source) seen.push(detail);
  };
  window.addEventListener(SPEECH_ACTIVITY_EVENT, handler);
  return {
    seen,
    speaking: () => seen.map((d) => d.speaking),
    stop: () => window.removeEventListener(SPEECH_ACTIVITY_EVENT, handler),
  };
}

/** A server tts_* message, as useChatSocket republishes it onto the window. */
function serverTtsEvent(type: 'tts_started' | 'tts_done' | 'tts_error', ttsSessionId: string) {
  window.dispatchEvent(new CustomEvent(type, {
    detail: { ttsSessionId, __ttsSource: CHAT_TTS_SOURCE },
  }));
}

const pcmChunk = (ttsSessionId: string, sequence: number) => ({
  ttsSessionId,
  chunkId: `${ttsSessionId}:${sequence}`,
  sequence,
  audioBuffer: new ArrayBuffer(960),
  sampleRate: 24000,
  durationMs: 20,
});

beforeEach(() => {
  workletNodes.length = 0;
  synth = installFakeSpeech();
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
});

afterEach(() => {
  for (const view of mounted.splice(0)) view.unmount();
  vi.unstubAllGlobals();
});

describe('the browser backend', () => {
  it('speaks on the device and NEVER asks the server (so kokoro is not even loaded)', () => {
    const { view, speakMessage } = setup({ backend: 'browser' });
    act(() => { view.result.current.speak('the answer', 'msg-1'); });

    expect(synth.spoken.map((u) => u.text)).toEqual(['the answer']);
    expect(speakMessage).not.toHaveBeenCalled();
    expect(view.result.current.isPlaying).toBe(true);
  });

  it('carries the voice settings onto the utterance', () => {
    const { view } = setup({ backend: 'browser', speed: 1.5, volume: 40, language: 'es-ES' });
    act(() => { view.result.current.speak('hola', 'msg-1'); });
    expect(synth.spoken[0].rate).toBe(1.5);
    expect(synth.spoken[0].volume).toBeCloseTo(0.4);
    expect(synth.spoken[0].lang).toBe('es-ES');
  });

  it('publishes the SAME tagged lifecycle events the kokoro path does', () => {
    // This is what the wake agent's reply gate listens to. If the browser backend
    // stayed silent here, the detector would never re-arm and hands-free would
    // stop after one answer.
    const rec = recordEvents();
    try {
      const { view } = setup({ backend: 'browser', source: CHAT_TTS_SOURCE });
      act(() => { view.result.current.speak('the answer', 'msg-1'); });
      expect(rec.seen.map((e) => e.type)).toEqual(['tts_started']);
      expect(rec.seen[0].detail.__ttsSource).toBe(CHAT_TTS_SOURCE);
      expect(typeof rec.seen[0].detail.ttsSessionId).toBe('string');

      act(() => { synth.begin(); synth.finish(); });
      expect(rec.seen.map((e) => e.type)).toEqual(['tts_started', 'tts_done']);
      expect(rec.seen[1].detail.ttsSessionId).toBe(rec.seen[0].detail.ttsSessionId);
      expect(view.result.current.isPlaying).toBe(false);
    } finally {
      rec.stop();
    }
  });

  it('tags its events with the surface that spoke, so the other surface ignores them', () => {
    const rec = recordEvents();
    try {
      const { view } = setup({ backend: 'browser', source: WORKSPACE_AGENT_TTS_SOURCE });
      act(() => { view.result.current.speak('the answer', 'msg-1'); });
      expect(rec.seen[0].detail.__ttsSource).toBe(WORKSPACE_AGENT_TTS_SOURCE);
    } finally {
      rec.stop();
    }
  });

  it('reports the end on stop(), even though cancel() fires no event', () => {
    const rec = recordEvents();
    try {
      const { view } = setup({ backend: 'browser' });
      act(() => { view.result.current.speak('a long answer', 'msg-1'); });
      act(() => { synth.begin(); });
      act(() => { view.result.current.stop(); });

      expect(synth.cancels).toBe(1);
      expect(rec.seen.map((e) => e.type)).toEqual(['tts_started', 'tts_done']);
      expect(view.result.current.isPlaying).toBe(false);
    } finally {
      rec.stop();
    }
  });

  it('stops when its OWN surface is asked to stop', () => {
    // The wake agent raises this when the user interrupts a reply. It cannot
    // call stop() itself: it does not own the speech engine, and the component
    // that does is somewhere else entirely.
    const { view } = setup({ backend: 'browser' });
    act(() => { view.result.current.speak('a long answer', 'msg-1'); });
    act(() => { synth.begin(); });

    act(() => { requestSpeechStop(CHAT_TTS_SOURCE, 'wake word'); });

    expect(synth.cancels).toBe(1);
    expect(view.result.current.isPlaying).toBe(false);
  });

  it('ignores a stop aimed at a DIFFERENT surface', () => {
    // Two surfaces speak through this same contract. A wake word spoken at the
    // chat agent must not silence the workspace lane mid-answer.
    const { view } = setup({ backend: 'browser', source: WORKSPACE_AGENT_TTS_SOURCE });
    act(() => { view.result.current.speak('a long answer', 'msg-1'); });
    act(() => { synth.begin(); });

    act(() => { requestSpeechStop(CHAT_TTS_SOURCE, 'wake word'); });

    expect(synth.cancels).toBe(0);
    expect(view.result.current.isPlaying).toBe(true);
  });

  it('publishes tts_error when the utterance fails, so the gate still releases', () => {
    const rec = recordEvents();
    try {
      const { view } = setup({ backend: 'browser' });
      act(() => { view.result.current.speak('the answer', 'msg-1'); });
      act(() => { synth.begin(); synth.fail('audio-busy'); });

      expect(rec.seen.map((e) => e.type)).toEqual(['tts_started', 'tts_error']);
      expect(String(rec.seen[1].detail.message)).toContain('audio-busy');
      expect(view.result.current.isPlaying).toBe(false);
    } finally {
      rec.stop();
    }
  });

  it('fails LOUD on a browser with no speech synthesis -- never silently to kokoro', () => {
    vi.stubGlobal('speechSynthesis', undefined);
    const rec = recordEvents();
    try {
      const { view, speakMessage } = setup({ backend: 'browser' });
      act(() => { view.result.current.speak('the answer', 'msg-1'); });
      expect(speakMessage).not.toHaveBeenCalled();     // no silent fallback
      expect(rec.seen.map((e) => e.type)).toEqual(['tts_error']);
      expect(view.result.current.isPlaying).toBe(false);
    } finally {
      rec.stop();
    }
  });

  it('opens no AudioContext session: there is no PCM to play', () => {
    // A stray tts_started listener calling beginSession() would spin up the
    // playback worklet for audio that never arrives.
    const { view } = setup({ backend: 'browser' });
    act(() => {
      view.result.current.speak('the answer', 'msg-1');
      view.result.current.beginSession('sess-from-a-stray-event');
    });
    expect(view.result.current.getCurrentSessionId()).toBe(null);
  });

  it('ignores empty text rather than speaking silence', () => {
    const { view } = setup({ backend: 'browser' });
    act(() => { view.result.current.speak('   ', 'msg-1'); });
    expect(synth.spoken).toHaveLength(0);
    expect(view.result.current.isPlaying).toBe(false);
  });
});

describe('the kokoro backend', () => {
  it('asks the server to synthesize, on a session the playback path already knows', () => {
    const { view, speakMessage } = setup({ backend: 'kokoro' });
    act(() => { view.result.current.speak('the answer', 'msg-1', { autoPlay: true }); });

    expect(speakMessage).toHaveBeenCalledTimes(1);
    const [text, messageId, sessionId, options] = speakMessage.mock.calls[0];
    expect(text).toBe('the answer');
    expect(messageId).toBe('msg-1');
    expect(options).toEqual({ autoPlay: true });
    // The session was opened on the worklet path BEFORE the request went out, so
    // the first chunk plays immediately.
    expect(view.result.current.getCurrentSessionId()).toBe(sessionId);
    expect(synth.spoken).toHaveLength(0);            // the device stays silent
  });

  it('stop() goes through the playback path, which aborts the server stream', () => {
    const { view } = setup({ backend: 'kokoro' });
    const stopSignal = vi.fn();
    act(() => {
      view.result.current.setStopSignalSender(stopSignal);
      view.result.current.speak('the answer', 'msg-1');
    });
    const sessionId = view.result.current.getCurrentSessionId();
    act(() => { view.result.current.stop(); });
    expect(stopSignal).toHaveBeenCalledWith(sessionId);
  });

  it('does not dispatch lifecycle events itself -- the server already does', () => {
    const rec = recordEvents();
    try {
      const { view } = setup({ backend: 'kokoro' });
      act(() => { view.result.current.speak('the answer', 'msg-1'); });
      expect(rec.seen).toEqual([]);
    } finally {
      rec.stop();
    }
  });
});

describe('switching backend', () => {
  it('stops the device speaking when the user switches to kokoro mid-answer', () => {
    const rec = recordEvents();
    try {
      const { view, props } = setup({ backend: 'browser' });
      act(() => { view.result.current.speak('a long answer', 'msg-1'); });
      act(() => { synth.begin(); });

      act(() => { view.rerender({ ...props, backend: 'kokoro' }); });

      expect(synth.cancels).toBe(1);
      expect(rec.seen.map((e) => e.type)).toEqual(['tts_started', 'tts_done']);
      expect(view.result.current.isPlaying).toBe(false);
    } finally {
      rec.stop();
    }
  });

  it('does not cancel anything on the first render', () => {
    setup({ backend: 'browser' });
    expect(synth.cancels).toBe(0);
  });
});

describe('is this surface talking? (the wake gate reads exactly this)', () => {
  it('kokoro: STAYS speaking after tts_done, until the queued audio has drained', async () => {
    // THE DEFECT this exists for. tts_done means the SERVER finished SENDING. A
    // cached 30 s answer arrives in about a second, so a gate that released on
    // tts_done re-armed the wake detector into ~29 s of the app's own voice.
    const rec = recordActivity();
    try {
      const { view } = setup({ backend: 'kokoro' });
      act(() => { view.result.current.speak('a long answer', 'msg-1'); });
      const sessionId = view.result.current.getCurrentSessionId()!;
      expect(rec.speaking()).toEqual([true]);

      // Audio arrives and the worklet is playing it.
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      act(() => { view.result.current.enqueuePcmChunk(pcmChunk(sessionId, 1)); });
      expect(view.result.current.isPlaying).toBe(true);

      // The server says it has sent everything. The audio is still playing.
      act(() => { serverTtsEvent('tts_done', sessionId); });
      expect(rec.speaking()).toEqual([true]);
      expect(view.result.current.isPlaying).toBe(true);

      // The worklet drains its queue: NOW the app has stopped talking.
      const node = workletNodes[workletNodes.length - 1];
      expect(node, 'the playback worklet must have been created').toBeTruthy();
      act(() => { node.port.onmessage?.({ data: { type: 'state', playing: false } } as MessageEvent); });
      expect(rec.speaking()).toEqual([true, false]);
    } finally {
      rec.stop();
    }
  });

  it('kokoro: Stop ends it, even though the server sends nothing on abort', () => {
    // chat-tts-handlers guards BOTH tts_done and tts_error with
    // `if (!signal.aborted)`, so an aborted answer produces no message at all.
    // A lifecycle-only gate latched "speaking" for the rest of the page.
    const rec = recordActivity();
    try {
      const { view } = setup({ backend: 'kokoro' });
      act(() => { view.result.current.speak('a long answer', 'msg-1'); });
      const sessionId = view.result.current.getCurrentSessionId()!;
      act(() => { serverTtsEvent('tts_started', sessionId); });
      expect(rec.speaking()).toEqual([true]);

      act(() => { view.result.current.stop(); });
      expect(rec.speaking()).toEqual([true, false]);
    } finally {
      rec.stop();
    }
  });

  it('kokoro: a synthesis error ends it', () => {
    const rec = recordActivity();
    try {
      const { view } = setup({ backend: 'kokoro' });
      act(() => { view.result.current.speak('the answer', 'msg-1'); });
      const sessionId = view.result.current.getCurrentSessionId()!;
      act(() => { serverTtsEvent('tts_error', sessionId); });
      expect(rec.speaking()).toEqual([true, false]);
    } finally {
      rec.stop();
    }
  });

  it('browser: follows the device from speak() to the engine reporting the end', () => {
    const rec = recordActivity();
    try {
      const { view } = setup({ backend: 'browser' });
      act(() => { view.result.current.speak('the answer', 'msg-1'); });
      expect(rec.speaking()).toEqual([true]);
      act(() => { synth.begin(); });
      act(() => { synth.finish(); });
      expect(rec.speaking()).toEqual([true, false]);
    } finally {
      rec.stop();
    }
  });

  it('tags the surface, so the chat gate ignores the workspace lane', () => {
    const chat = recordActivity(CHAT_TTS_SOURCE);
    const workspace = recordActivity(WORKSPACE_AGENT_TTS_SOURCE);
    try {
      const { view } = setup({ backend: 'browser', source: WORKSPACE_AGENT_TTS_SOURCE });
      act(() => { view.result.current.speak('the answer', 'msg-1'); });
      expect(workspace.speaking()).toEqual([true]);
      expect(chat.seen).toEqual([]);
    } finally {
      chat.stop();
      workspace.stop();
    }
  });

  it('publishes nothing while it is silent', () => {
    const rec = recordActivity();
    try {
      setup({ backend: 'browser' });
      expect(rec.seen).toEqual([]);
    } finally {
      rec.stop();
    }
  });
});

describe('identity', () => {
  it('is stable across a re-render with the same settings', () => {
    // The surfaces' window listeners are keyed on this object. useTtsPlayback
    // returns a fresh container every render, so depending on it would re-register
    // those listeners constantly -- a window, however small, in which a tts_*
    // event lands on nothing.
    const { view, props } = setup({ backend: 'kokoro' });
    const first = view.result.current;
    act(() => { view.rerender({ ...props, backend: 'kokoro' }); });
    expect(view.result.current).toBe(first);
  });
});

describe('unmounting', () => {
  it('stops the device speaking (a leaked utterance outlives the page)', () => {
    const { view } = setup({ backend: 'browser' });
    act(() => { view.result.current.speak('a long answer', 'msg-1'); });
    act(() => { synth.begin(); });
    view.unmount();
    expect(synth.cancels).toBe(1);
  });
});

/**
 * THE WATCHDOG. "Is this surface talking" is `sessionOpen || isPlaying`, and each
 * half closes only on an event that can simply never arrive: the server guards
 * BOTH its tts_done and its tts_error with `if (!signal.aborted)`, and isPlaying
 * clears only on a `state` message from the AudioWorklet, which stops posting the
 * moment its AudioContext is not running.
 *
 * Measured on the owner's machine 2026-08-27: `speaking=true reason=speak:kokoro`
 * at 23:21:39 with no `false` ever published, and the wake session still reporting
 * `stillActive=true` thirteen minutes later. That latch is per PAGE, and it costs
 * every later turn the full reply-wait (4 x 90 s) before the microphone re-arms.
 *
 * A chunk RESETS it, so a genuinely long answer never trips it -- the bound is
 * "nothing has happened while we claim to be talking", not "answers are short".
 */
describe('the speech-activity watchdog', () => {
  it('force-closes a session whose terminal event never arrives, so the gate cannot latch', () => {
    vi.useFakeTimers();
    const rec = recordActivity();
    try {
      const { view } = setup({ backend: 'kokoro' });
      act(() => { view.result.current.speak('the answer', 'msg-1'); });
      expect(rec.speaking()).toEqual([true]);

      // No tts_done, no tts_error, no chunks -- exactly the 2026-08-27 failure.
      act(() => { vi.advanceTimersByTime(SPEECH_WATCHDOG_MS + 1000); });

      expect(rec.speaking()).toEqual([true, false]);
      expect(rec.seen[1].reason).toBe('watchdog');
    } finally {
      rec.stop();
      vi.useRealTimers();
    }
  });

  it('does NOT fire while audio is still arriving -- a long answer must not be cut off', () => {
    vi.useFakeTimers();
    const rec = recordActivity();
    try {
      const { view } = setup({ backend: 'kokoro' });
      act(() => { view.result.current.speak('a very long answer', 'msg-1'); });
      const sessionId = view.result.current.getCurrentSessionId()!;

      // Three windows' worth of wall clock, with a chunk arriving in each.
      for (let i = 1; i <= 3; i++) {
        act(() => { vi.advanceTimersByTime(SPEECH_WATCHDOG_MS - 1000); });
        act(() => { view.result.current.enqueuePcmChunk(pcmChunk(sessionId, i)); });
      }

      expect(rec.speaking()).toEqual([true]);        // still talking, never force-closed
    } finally {
      rec.stop();
      vi.useRealTimers();
    }
  });

  /**
   * ASSERTS THE TIMER, NOT THE PUBLICATION, and that distinction is the point.
   * The first draft of this test asserted "no spurious close is published" and
   * was VACUOUS: the watchdog callback already returns early when the published
   * value is false, so removing the disarm entirely left it green. Proven by
   * mutation -- it killed nothing. What a missing disarm actually leaves behind
   * is a live timer per utterance, so that is what this measures.
   */
  it('is disarmed by a real terminal event, leaving no timer behind per utterance', () => {
    vi.useFakeTimers();
    const rec = recordActivity();
    try {
      const { view } = setup({ backend: 'kokoro' });
      const before = vi.getTimerCount();
      act(() => { view.result.current.speak('the answer', 'msg-1'); });
      expect(vi.getTimerCount()).toBe(before + 1);          // armed

      const sessionId = view.result.current.getCurrentSessionId()!;
      act(() => { serverTtsEvent('tts_done', sessionId); });

      expect(rec.speaking()).toEqual([true, false]);
      expect(vi.getTimerCount()).toBe(before);              // and disarmed
    } finally {
      rec.stop();
      vi.useRealTimers();
    }
  });
});

/**
 * A reply spoken WHILE IT IS WRITTEN (output.autoplayMode 'live', V4 2026-10-08):
 * the server cuts the reply into sentences. On kokoro it speaks them itself
 * (the client only sees tts_* events); on the browser backend each sentence
 * arrives as `speech_piece` and goes to speakPiece(text, run).
 */
describe('speaking a reply while it is written', () => {
  function serverIdle(ttsSessionId: string) {
    window.dispatchEvent(new CustomEvent('tts_idle', {
      detail: { ttsSessionId, __ttsSource: CHAT_TTS_SOURCE },
    }));
  }

  it('kokoro: an idle for the session being played marks it quiet; one for another does not', () => {
    const rec = recordActivity();
    try {
      const { view } = setup({ backend: 'kokoro' });
      act(() => { view.result.current.beginSession('srv-1'); });
      window.dispatchEvent(new CustomEvent('tts_started', {
        detail: { ttsSessionId: 'srv-1', __ttsSource: CHAT_TTS_SOURCE },
      }));
      expect(rec.speaking()).toEqual([true]);
      act(() => { serverIdle('some-other-session'); });
      expect(rec.speaking()).toEqual([true]);
      act(() => { serverIdle('srv-1'); });
      expect(rec.speaking()).toEqual([true, false]);
    } finally {
      rec.stop();
    }
  });

  it('kokoro: speakPiece is ignored (the server speaks there)', () => {
    const { view, speakMessage } = setup({ backend: 'kokoro' });
    act(() => { view.result.current.speakPiece('Hello.', 1); });
    expect(speakMessage).not.toHaveBeenCalled();
    expect(synth.spoken).toEqual([]);
  });

  it('browser: pieces wait for the utterance in progress, then speak in order', () => {
    const { view } = setup({ backend: 'browser' });
    act(() => {
      view.result.current.speakPiece('First piece.', 1);
      view.result.current.speakPiece('Second piece.', 1);
    });
    expect(synth.spoken.map((u) => u.text)).toEqual(['First piece.']);
    act(() => { synth.begin(); synth.finish(); });
    expect(synth.spoken.map((u) => u.text)).toEqual(['First piece.', 'Second piece.']);
  });

  it('browser: stop() drops the queued pieces and the rest of that run', () => {
    const { view } = setup({ backend: 'browser' });
    act(() => {
      view.result.current.speakPiece('First piece.', 1);
      view.result.current.speakPiece('Second piece.', 1);
    });
    act(() => { synth.begin(); view.result.current.stop(); });
    act(() => { view.result.current.speakPiece('Third piece.', 1); });
    expect(synth.spoken.map((u) => u.text)).toEqual(['First piece.']);
  });

  it('browser: a NEW run number speaks again after a stop, and drops the old run queue', () => {
    const { view } = setup({ backend: 'browser' });
    act(() => {
      view.result.current.speakPiece('Old one.', 1);
      view.result.current.speakPiece('Old two.', 1);
    });
    act(() => { synth.begin(); view.result.current.stop(); });
    act(() => { view.result.current.speakPiece('New run.', 2); });
    expect(synth.spoken.map((u) => u.text)).toEqual(['Old one.', 'New run.']);
  });

  it('browser: a manual speak() silences the run it interrupts', () => {
    const { view } = setup({ backend: 'browser' });
    act(() => {
      view.result.current.speakPiece('Streaming.', 1);
      view.result.current.speak('a replay', 'msg-9');
      view.result.current.speakPiece('Late piece.', 1);
    });
    expect(synth.spoken.map((u) => u.text)).toEqual(['Streaming.', 'a replay']);
  });
});
