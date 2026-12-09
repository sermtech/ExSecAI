// @vitest-environment jsdom
/**
 * The browser `speechSynthesis` backend (Phase 5).
 *
 * The double below is deliberately as UNPLEASANT as the real API, because a
 * flattering double is how two defects already shipped on this branch:
 *
 *  - `speak()` is ASYNCHRONOUS. The utterance sits `pending`, then `speaking`
 *    turns true, and `onend` arrives much later. Nothing may assume it is done.
 *  - `cancel()` may fire NOTHING AT ALL -- no `onend`, no `onerror`. Whoever is
 *    waiting for "speech is over" has to be told by us, or the wake word never
 *    re-arms.
 *  - a cancelled utterance may ALSO fire a late `onend`/`onerror`. Acting on it
 *    would report the end of speech twice, releasing a gate that a newer
 *    utterance now owns.
 *  - an utterance can simply ERROR.
 *  - and `onend` sometimes never comes even though the engine has gone quiet
 *    (long text, Chrome). The recovery must be a COMPLETION DETECTOR -- it may
 *    only conclude "over" once the engine itself stopped -- never a timeout that
 *    cuts healthy speech off. Phase 4e deleted exactly such a timeout.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  createBrowserSpeechEngine,
  isBrowserSpeechAvailable,
  pickBrowserVoice,
  BROWSER_SPEECH_POLL_MS,
} from './browserSpeech';
// The double lives in lib/speechTestKit.ts: the same one useSpeechOutput.test.ts
// and useWakeAgent.test.tsx drive, so the API's nasty parts are modelled once.
import { FakeSpeechSynthesis, installFakeSpeech, fakeVoice as voice } from './speechTestKit';

let synth: FakeSpeechSynthesis;

/** Callback recorder shaped like the hook's use of the engine. */
function recorder() {
  const started: string[] = [];
  const ended: Array<{ id: string; reason: string }> = [];
  const errored: Array<{ id: string; message: string }> = [];
  return {
    started, ended, errored,
    callbacks: {
      onStart: (id: string) => started.push(id),
      onEnd: (id: string, reason: string) => ended.push({ id, reason }),
      onError: (id: string, message: string) => errored.push({ id, message }),
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  synth = installFakeSpeech();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// --- availability ------------------------------------------------------------

describe('isBrowserSpeechAvailable', () => {
  it('is true when the browser exposes speechSynthesis and an utterance constructor', () => {
    expect(isBrowserSpeechAvailable()).toBe(true);
  });

  it('is false when speechSynthesis is missing (fail loud rather than pretend)', () => {
    vi.stubGlobal('speechSynthesis', undefined);
    expect(isBrowserSpeechAvailable()).toBe(false);
  });

  it('is false when the utterance constructor is missing', () => {
    vi.stubGlobal('SpeechSynthesisUtterance', undefined);
    expect(isBrowserSpeechAvailable()).toBe(false);
  });
});

// --- voice selection ---------------------------------------------------------

describe('pickBrowserVoice', () => {
  it('prefers an exact language match', () => {
    const voices = [voice('A', 'en-GB'), voice('B', 'es-ES'), voice('C', 'en-US')];
    expect(pickBrowserVoice(voices, 'en-US')?.name).toBe('C');
  });

  it('falls back to the primary subtag when the region differs', () => {
    const voices = [voice('A', 'fr-FR'), voice('B', 'es-MX')];
    expect(pickBrowserVoice(voices, 'es-ES')?.name).toBe('B');
  });

  it('prefers the browser default among equally good matches', () => {
    const voices = [voice('A', 'en-US'), voice('B', 'en-US', true)];
    expect(pickBrowserVoice(voices, 'en-US')?.name).toBe('B');
  });

  it('returns null when nothing matches, so the utterance keeps the engine default', () => {
    expect(pickBrowserVoice([voice('A', 'ja-JP')], 'es-ES')).toBe(null);
    expect(pickBrowserVoice([], 'en-US')).toBe(null);
  });
});

// --- speaking ----------------------------------------------------------------

describe('createBrowserSpeechEngine.speak', () => {
  it('reports the start SYNCHRONOUSLY, before the engine has actually begun', () => {
    // The reply gate must close the moment we decide to speak. Waiting for the
    // real `onstart` leaves a window in which nothing is streaming and nothing is
    // speaking, and the wake detector re-arms into its own voice.
    const rec = recorder();
    const engine = createBrowserSpeechEngine(rec.callbacks);
    engine.speak({ text: 'hello', sessionId: 's1', lang: 'en-US', rate: 1.25, volume: 0.5 });

    expect(rec.started).toEqual(['s1']);
    expect(synth.spoken).toHaveLength(1);
    expect(synth.spoken[0].text).toBe('hello');
    expect(synth.spoken[0].lang).toBe('en-US');
    expect(synth.spoken[0].rate).toBe(1.25);
    expect(synth.spoken[0].volume).toBe(0.5);
    expect(synth.speaking).toBe(false);       // still only pending
    expect(engine.isSpeaking()).toBe(true);   // ...but WE are committed to it
    expect(rec.ended).toEqual([]);
  });

  it('attaches the voice picked for the language when the browser has one', () => {
    synth.voices = [voice('Paulina', 'es-MX'), voice('Alex', 'en-US', true)];
    const engine = createBrowserSpeechEngine(recorder().callbacks);
    engine.speak({ text: 'hola', sessionId: 's1', lang: 'es-ES' });
    expect(synth.spoken[0].voice?.name).toBe('Paulina');
  });

  it('reports the end when onend finally arrives -- once', () => {
    const rec = recorder();
    const engine = createBrowserSpeechEngine(rec.callbacks);
    engine.speak({ text: 'hello', sessionId: 's1' });
    synth.begin();
    expect(rec.ended).toEqual([]);

    synth.finish();
    expect(rec.ended).toEqual([{ id: 's1', reason: 'finished' }]);
    expect(engine.isSpeaking()).toBe(false);
    expect(rec.errored).toEqual([]);
  });

  it('throws when the browser cannot speak, instead of silently doing nothing', () => {
    vi.stubGlobal('speechSynthesis', undefined);
    const engine = createBrowserSpeechEngine(recorder().callbacks);
    expect(() => engine.speak({ text: 'hello', sessionId: 's1' })).toThrow(/speech synthesis/i);
  });
});

// --- cancelling, the part the real API does not help with --------------------

describe('createBrowserSpeechEngine.cancel', () => {
  it('reports the end ITSELF, because cancel() fires no event at all', () => {
    const rec = recorder();
    const engine = createBrowserSpeechEngine(rec.callbacks);
    engine.speak({ text: 'a long answer', sessionId: 's1' });
    synth.begin();

    engine.cancel();

    expect(synth.cancels).toBe(1);
    expect(rec.ended).toEqual([{ id: 's1', reason: 'cancelled' }]);
    expect(engine.isSpeaking()).toBe(false);
  });

  it('ignores the late onend of an utterance it already cancelled (no double end)', () => {
    const rec = recorder();
    const engine = createBrowserSpeechEngine(rec.callbacks);
    engine.speak({ text: 'a long answer', sessionId: 's1' });
    const cancelled = synth.spoken[0];
    synth.begin();
    engine.cancel();
    expect(rec.ended).toHaveLength(1);

    synth.fireLateEnd(cancelled);
    expect(rec.ended).toHaveLength(1);
  });

  it('is safe with nothing speaking', () => {
    const rec = recorder();
    const engine = createBrowserSpeechEngine(rec.callbacks);
    engine.cancel();
    expect(rec.ended).toEqual([]);
    // Still forwarded: the queue may hold an utterance from a previous page state.
    expect(synth.cancels).toBe(1);
  });

  it('a new utterance interrupts the current one: old end first, then the new start', () => {
    const rec = recorder();
    const engine = createBrowserSpeechEngine(rec.callbacks);
    engine.speak({ text: 'first', sessionId: 's1' });
    synth.begin();
    engine.speak({ text: 'second', sessionId: 's2' });

    expect(rec.ended).toEqual([{ id: 's1', reason: 'cancelled' }]);
    expect(rec.started).toEqual(['s1', 's2']);
    expect(engine.isSpeaking()).toBe(true);
  });
});

// --- errors ------------------------------------------------------------------

describe('createBrowserSpeechEngine error handling', () => {
  it('reports an utterance error once, and it is terminal', () => {
    const rec = recorder();
    const engine = createBrowserSpeechEngine(rec.callbacks);
    engine.speak({ text: 'hello', sessionId: 's1' });
    const u = synth.spoken[0];
    synth.begin();

    synth.failUtterance(u, 'audio-busy');
    expect(rec.errored).toEqual([{ id: 's1', message: 'audio-busy' }]);
    expect(engine.isSpeaking()).toBe(false);

    // A trailing onend after the error must not also report an end: the gate has
    // already been released, and a second release could belong to a newer turn.
    synth.fireLateEnd(u);
    expect(rec.ended).toEqual([]);
  });

  it('treats a cancel-induced error event as the cancel it already reported', () => {
    const rec = recorder();
    const engine = createBrowserSpeechEngine(rec.callbacks);
    engine.speak({ text: 'hello', sessionId: 's1' });
    const u = synth.spoken[0];
    synth.begin();
    engine.cancel();

    synth.failUtterance(u, 'canceled');
    expect(rec.errored).toEqual([]);
    expect(rec.ended).toEqual([{ id: 's1', reason: 'cancelled' }]);
  });
});

// --- the missing-onend recovery ---------------------------------------------

describe('createBrowserSpeechEngine completion detector', () => {
  it('reports the end when the engine goes quiet without firing onend', () => {
    const rec = recorder();
    const engine = createBrowserSpeechEngine(rec.callbacks);
    engine.speak({ text: 'a very long answer', sessionId: 's1' });
    synth.begin();

    // Speaking: the detector must NOT fire, however long it takes.
    vi.advanceTimersByTime(BROWSER_SPEECH_POLL_MS * 200);
    expect(rec.ended).toEqual([]);
    expect(engine.isSpeaking()).toBe(true);

    synth.goQuietSilently();
    vi.advanceTimersByTime(BROWSER_SPEECH_POLL_MS);
    expect(rec.ended).toEqual([{ id: 's1', reason: 'quiet' }]);
    expect(engine.isSpeaking()).toBe(false);
  });

  it('does not fire while the utterance is still merely pending', () => {
    const rec = recorder();
    const engine = createBrowserSpeechEngine(rec.callbacks);
    engine.speak({ text: 'hello', sessionId: 's1' });
    // A busy engine can leave an utterance queued for a while.
    vi.advanceTimersByTime(BROWSER_SPEECH_POLL_MS * 20);
    expect(rec.ended).toEqual([]);
    synth.begin();
    vi.advanceTimersByTime(BROWSER_SPEECH_POLL_MS * 20);
    expect(rec.ended).toEqual([]);
  });

  it('still terminates when the engine never reports speaking at all', () => {
    // Some engines finish a short utterance between two polls, so `speaking` is
    // never observed true and no onend arrives. The turn must still end.
    const rec = recorder();
    const engine = createBrowserSpeechEngine(rec.callbacks);
    engine.speak({ text: 'ok', sessionId: 's1' });
    synth.pending = false;                 // never started, never queued
    vi.advanceTimersByTime(BROWSER_SPEECH_POLL_MS * 6);
    expect(rec.ended).toEqual([{ id: 's1', reason: 'quiet' }]);
  });

  it('does not declare OUR utterance over because ANOTHER surface stopped speaking', () => {
    // `speaking` and `pending` are page-global: the main chat and the workspace
    // lane share one synthesizer. If "did ours start" were read off that global
    // flag, the chat's finished utterance would immediately declare the lane's
    // still-queued one over -- releasing a reply gate for speech nobody heard.
    const rec = recorder();
    const engine = createBrowserSpeechEngine(rec.callbacks);

    synth.speaking = true;               // someone ELSE is talking
    engine.speak({ text: 'ours, queued behind theirs', sessionId: 's1' });
    vi.advanceTimersByTime(BROWSER_SPEECH_POLL_MS * 3);
    expect(rec.ended).toEqual([]);

    // Their utterance ends. For a moment the page is FULLY quiet -- nothing
    // speaking, nothing queued -- and ours has still not started. This is the
    // window in which reading "did ours start" off the global flag ends it early.
    synth.speaking = false;
    synth.pending = false;
    vi.advanceTimersByTime(BROWSER_SPEECH_POLL_MS * 2);
    expect(rec.ended).toEqual([]);

    // Now ours actually starts and finishes.
    synth.begin();
    vi.advanceTimersByTime(BROWSER_SPEECH_POLL_MS * 3);
    expect(rec.ended).toEqual([]);
    synth.finish();
    expect(rec.ended).toEqual([{ id: 's1', reason: 'finished' }]);
  });

  it('stops polling once disposed, and cancels whatever was speaking', () => {
    const rec = recorder();
    const engine = createBrowserSpeechEngine(rec.callbacks);
    engine.speak({ text: 'hello', sessionId: 's1' });
    synth.begin();
    engine.dispose();
    expect(rec.ended).toEqual([{ id: 's1', reason: 'cancelled' }]);
    expect(synth.cancels).toBe(1);

    synth.goQuietSilently();
    vi.advanceTimersByTime(BROWSER_SPEECH_POLL_MS * 10);
    expect(rec.ended).toHaveLength(1);
  });
});
