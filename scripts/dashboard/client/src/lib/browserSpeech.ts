/**
 * The browser `speechSynthesis` TTS backend (Phase 5 of the voice cleanup).
 *
 * Why it exists: kokoro sounds better but has to be asked, loaded and streamed,
 * so the first syllable is seconds away. The device's own synthesizer starts
 * speaking effectively immediately, and that is what makes a hands-free exchange
 * feel like a conversation rather than a request. Which one is used is
 * `output.backend` in CONFIG/voice.json ('browser' or a server engine).
 *
 * BROWSER SURFACES ONLY. Telegram voice notes are synthesized server-side and
 * headless -- there is no `speechSynthesis` there -- so nothing under
 * `channels/` may read that setting and kokoro stays mandatory on the server.
 *
 * This module is the whole browser engine, and it exists as its own file because
 * the Web Speech API is unpleasant in ways a caller must not have to know:
 *
 *  - `speak()` is asynchronous: the utterance is `pending`, later `speaking`,
 *    and `onend` arrives much later still.
 *  - `cancel()` may fire NOTHING -- no `onend`, no `onerror`. So the engine, not
 *    the browser, reports the end of a cancelled utterance. The wake detector
 *    re-arms on that signal; without it, hands-free stops working after the
 *    first interruption.
 *  - a cancelled utterance may ALSO fire a late `onend`/`onerror`. Every
 *    terminal report is therefore gated on a generation counter, so exactly one
 *    end per session reaches the caller.
 *  - `onend` sometimes never arrives at all even though the engine has gone
 *    quiet (long text on Chrome). The recovery is a COMPLETION DETECTOR: it may
 *    only conclude "over" after the engine itself stopped. It is deliberately
 *    NOT a timeout -- a client-side speak timeout is what truncated healthy
 *    answers before Phase 4e deleted it, and reintroducing one here would bring
 *    the same bug back with a new name.
 */

/** Why speech ended. `quiet` means the engine stopped without telling us. */
export type SpeechEndReason = 'finished' | 'cancelled' | 'quiet';

export interface BrowserSpeechCallbacks {
  /** Called SYNCHRONOUSLY from speak(), before the engine has actually begun. */
  onStart?: (sessionId: string) => void;
  /** Exactly once per session that started, whatever ended it. */
  onEnd?: (sessionId: string, reason: SpeechEndReason) => void;
  /** Terminal, and mutually exclusive with onEnd for the same session. */
  onError?: (sessionId: string, message: string) => void;
}

export interface BrowserSpeakOptions {
  text: string;
  /** Correlation id, echoed back on every callback (mirrors kokoro's session id). */
  sessionId: string;
  /** BCP-47 tag; also selects the voice via pickBrowserVoice. */
  lang?: string;
  /** 0.5 .. 2.0, same range as the kokoro speed setting. */
  rate?: number;
  /** 0 .. 1 (the Voice panel stores 0-100). */
  volume?: number;
}

export interface BrowserSpeechEngine {
  /** @throws if the browser has no speech synthesis (fail loud, never silent). */
  speak(opts: BrowserSpeakOptions): void;
  /** Stop now. Reports the end itself, because the browser may not. */
  cancel(): void;
  /** True from speak() until the session ends, cancels or errors. */
  isSpeaking(): boolean;
  /** Best-effort: ask the browser to populate its (async) voice list. */
  warmUp(): void;
  dispose(): void;
}

/** How often the completion detector checks whether the engine went quiet. */
export const BROWSER_SPEECH_POLL_MS = 250;

/**
 * Quiet polls tolerated before concluding an utterance ended, when it never
 * reported starting. Covers a short utterance that completes between two polls
 * without firing either `onstart` or `onend`. Once OUR utterance has started, the
 * first quiet poll ends the session immediately.
 */
const QUIET_POLLS_WITHOUT_SPEAKING = 4;

/** `error` values the spec produces for an utterance WE cancelled. */
const CANCEL_ERRORS = new Set(['canceled', 'cancelled', 'interrupted']);

type SynthLike = {
  speak(utterance: SpeechSynthesisUtterance): void;
  cancel(): void;
  getVoices(): SpeechSynthesisVoice[];
  readonly speaking: boolean;
  readonly pending: boolean;
};

/** Read the API lazily every time: a page can be restored into a new window. */
function getSynth(): SynthLike | null {
  const synth = (globalThis as { speechSynthesis?: SynthLike }).speechSynthesis;
  return synth || null;
}

function getUtteranceCtor(): (new (text: string) => SpeechSynthesisUtterance) | null {
  const ctor = (globalThis as { SpeechSynthesisUtterance?: new (text: string) => SpeechSynthesisUtterance })
    .SpeechSynthesisUtterance;
  return typeof ctor === 'function' ? ctor : null;
}

/** True when this browser can speak at all. */
export function isBrowserSpeechAvailable(): boolean {
  return !!getSynth() && !!getUtteranceCtor();
}

/** 'es-ES' -> 'es'. Tolerates the underscore form some platforms report. */
function primarySubtag(lang: string): string {
  return lang.toLowerCase().replace(/_/g, '-').split('-')[0];
}

/**
 * Choose the device voice for a language. Exact tag beats primary-subtag match,
 * and the browser's own default beats an arbitrary sibling. Returns null when
 * nothing matches, in which case the utterance keeps the engine default -- which
 * is better than forcing a wrong-language voice on the user.
 */
export function pickBrowserVoice(
  voices: SpeechSynthesisVoice[],
  language?: string,
): SpeechSynthesisVoice | null {
  if (!language || !voices?.length) return null;
  const wanted = language.toLowerCase().replace(/_/g, '-');
  const wantedPrimary = primarySubtag(language);

  const exact = voices.filter((v) => (v.lang || '').toLowerCase().replace(/_/g, '-') === wanted);
  const loose = voices.filter((v) => primarySubtag(v.lang || '') === wantedPrimary);
  const pool = exact.length ? exact : loose;
  if (!pool.length) return null;
  return pool.find((v) => v.default) || pool[0];
}

/**
 * Create an engine over the browser's synthesizer. One per surface; the caller
 * owns the lifetime and must dispose it.
 */
export function createBrowserSpeechEngine(callbacks: BrowserSpeechCallbacks): BrowserSpeechEngine {
  /** Bumped on every terminal transition, so stale utterance events are ignored. */
  let generation = 0;
  let activeSessionId: string | null = null;
  let sawSpeaking = false;
  let quietPolls = 0;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let disposed = false;

  function stopPolling() {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  /**
   * Close the active session and return its id, or null when there was none.
   * Bumping the generation here is what makes every terminal report happen at
   * most once: the late `onend`/`onerror` a cancelled utterance may still fire
   * finds a generation that no longer matches and returns.
   */
  function takeActiveSession(): string | null {
    const sessionId = activeSessionId;
    if (!sessionId) return null;
    generation++;
    activeSessionId = null;
    sawSpeaking = false;
    quietPolls = 0;
    stopPolling();
    return sessionId;
  }

  /** Report the end of the active session, if there is one. */
  function reportEnd(reason: SpeechEndReason) {
    const sessionId = takeActiveSession();
    if (sessionId) callbacks.onEnd?.(sessionId, reason);
  }

  /** Report a FAILURE of the active session. Mutually exclusive with reportEnd
   *  for the same session, because both go through takeActiveSession. */
  function reportError(message: string) {
    const sessionId = takeActiveSession();
    if (sessionId) callbacks.onError?.(sessionId, message);
  }

  /**
   * The completion detector. It only ever concludes that speech is OVER -- it
   * never stops speech -- so it cannot truncate a healthy answer.
   */
  function poll() {
    if (!activeSessionId) { stopPolling(); return; }
    const synth = getSynth();
    if (!synth) { reportEnd('quiet'); return; }
    // `speaking` / `pending` are GLOBAL to the page: another surface's utterance
    // sets them too. So "is it still going" reads the global flags (conservative
    // -- we never conclude the page is quiet when it is not), while "did ours ever
    // start" comes from our own utterance's onstart. Reading `sawSpeaking` off the
    // global flag would let one surface's finished utterance declare the other
    // surface's queued one over before it had spoken a word.
    if (synth.speaking) { quietPolls = 0; return; }
    if (synth.pending) { quietPolls = 0; return; }
    quietPolls++;
    if (sawSpeaking || quietPolls >= QUIET_POLLS_WITHOUT_SPEAKING) {
      reportEnd('quiet');
    }
  }

  function startPolling() {
    stopPolling();
    sawSpeaking = false;
    quietPolls = 0;
    pollTimer = setInterval(poll, BROWSER_SPEECH_POLL_MS);
  }

  function cancel() {
    const synth = getSynth();
    // Report BEFORE cancelling, so a synchronous browser event that does arrive
    // finds the generation already bumped and is ignored rather than doubled.
    reportEnd('cancelled');
    // Always forwarded, even with nothing active: the queue may still hold an
    // utterance from an earlier state of the page.
    synth?.cancel();
  }

  function speak(opts: BrowserSpeakOptions) {
    if (disposed) throw new Error('Browser speech engine has been disposed');
    const synth = getSynth();
    const Utterance = getUtteranceCtor();
    if (!synth || !Utterance) {
      throw new Error('This browser has no speech synthesis; choose the kokoro voice backend instead');
    }
    // A new answer interrupts the old one, and the old one's end is reported.
    if (activeSessionId) cancel();

    const utterance = new Utterance(opts.text);
    // 'auto' is not a BCP-47 tag: the device voice picks its own language then.
    if (opts.lang && opts.lang !== 'auto') utterance.lang = opts.lang;
    if (typeof opts.rate === 'number') utterance.rate = opts.rate;
    if (typeof opts.volume === 'number') utterance.volume = opts.volume;
    const picked = pickBrowserVoice(synth.getVoices() || [], opts.lang);
    if (picked) utterance.voice = picked;

    const myGeneration = generation;
    const sessionId = opts.sessionId;
    utterance.onstart = () => {
      if (myGeneration !== generation) return;
      sawSpeaking = true;
    };
    utterance.onend = () => {
      if (myGeneration !== generation) return;   // stale: cancelled or already ended
      reportEnd('finished');
    };
    utterance.onerror = (event: SpeechSynthesisErrorEvent) => {
      if (myGeneration !== generation) return;
      const code = String(event?.error || 'speech-synthesis-error');
      // An error caused by our own cancel() is not a failure to report.
      if (CANCEL_ERRORS.has(code)) { reportEnd('cancelled'); return; }
      reportError(code);
    };

    activeSessionId = sessionId;
    synth.speak(utterance);
    startPolling();
    // Synchronous: the reply gate has to close now, not when the audio device
    // gets round to it, or the wake detector re-arms into the app's own voice.
    callbacks.onStart?.(sessionId);
  }

  return {
    speak,
    cancel,
    isSpeaking: () => activeSessionId !== null,
    warmUp() {
      // getVoices() is what triggers the async voice load on most engines.
      getSynth()?.getVoices();
    },
    dispose() {
      disposed = true;
      cancel();          // reports the end of whatever was speaking, then stops it
      stopPolling();
    },
  };
}
