/**
 * ONE double for the browser `speechSynthesis` API, shared by every suite that
 * drives speech OUTPUT: `browserSpeech.test.ts` (the engine),
 * `useSpeechOutput.test.ts` (the backend decision) and `useWakeAgent.test.tsx`
 * (the reply gate, end to end through the real publisher). All three used to
 * carry their own copy, and `useSpeechOutput.test.ts` even documented that it was
 * "the same unpleasant double as browserSpeech.test.ts" -- a claim nothing
 * enforced. One copy means the API's nasty parts are modelled once.
 *
 * It is deliberately as UNPLEASANT as the real thing, because a flattering double
 * is how two defects already shipped on this branch:
 *
 *  - `speak()` is ASYNCHRONOUS. The utterance sits `pending`, then `speaking`
 *    turns true (`begin()`), and `onend` arrives much later (`finish()`).
 *  - `cancel()` fires NOTHING AT ALL -- no `onend`, no `onerror`. Whoever waits
 *    for "speech is over" has to be told by the engine, or the wake word never
 *    re-arms.
 *  - a cancelled utterance may ALSO fire a late `onend` (`fireLateEnd`). Acting
 *    on it reports the end of speech twice, releasing a gate a newer utterance
 *    now owns.
 *  - `onend` sometimes never comes even though the engine went quiet
 *    (`goQuietSilently`: long text on Chrome). The recovery must be a completion
 *    DETECTOR, never a timeout that cuts healthy speech off.
 *  - `speaking` / `pending` are page-GLOBAL: a test may set them directly to
 *    stand in for ANOTHER surface's utterance.
 *
 * Not itself a test file, so vitest does not collect it (`*.test.*` only).
 */
import { vi } from 'vitest';

export class FakeSpeechUtterance {
  text: string;
  lang = '';
  rate = 1;
  volume = 1;
  pitch = 1;
  voice: SpeechSynthesisVoice | null = null;
  onstart: ((e: unknown) => void) | null = null;
  onend: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  constructor(text: string) { this.text = text; }
}

export class FakeSpeechSynthesis {
  speaking = false;
  pending = false;
  /** Still queued or speaking. */
  queue: FakeSpeechUtterance[] = [];
  /** Everything ever handed to speak(), in order -- what the assertions read. */
  spoken: FakeSpeechUtterance[] = [];
  cancels = 0;
  voices: SpeechSynthesisVoice[] = [];

  speak(u: FakeSpeechUtterance) {
    // Asynchronous by contract: queued, NOT yet speaking.
    this.queue.push(u);
    this.spoken.push(u);
    this.pending = true;
  }

  /** The engine actually starts on the audio device. */
  begin() {
    this.pending = false;
    this.speaking = true;
    this.queue[0]?.onstart?.({});
  }

  /** Normal completion of the utterance at the head of the queue. */
  finish() {
    const u = this.queue.shift();
    this.speaking = false;
    u?.onend?.({});
  }

  /** The engine stops but never says so -- the Chrome long-text case. */
  goQuietSilently() {
    this.queue.shift();
    this.speaking = false;
  }

  /** A late event from an utterance already cancelled or ended. */
  fireLateEnd(u: FakeSpeechUtterance) { u.onend?.({}); }

  /** The utterance at the head of the queue fails. */
  fail(error = 'synthesis-failed') {
    const u = this.queue.shift();
    this.speaking = false;
    u?.onerror?.({ error });
  }

  /**
   * A SPECIFIC utterance fails, whether or not it is still queued. Needed for the
   * cancel-induced error: `cancel()` empties the queue, and the late `onerror` the
   * spec still permits arrives afterwards. Failing "the head of the queue" there
   * would fire nothing at all -- a test that passes without driving the event it
   * claims to, which is the flattering double this subsystem has been bitten by.
   */
  failUtterance(u: FakeSpeechUtterance, error = 'synthesis-failed') {
    this.queue = this.queue.filter((q) => q !== u);
    this.speaking = false;
    u.onerror?.({ error });
  }

  /** THE nasty part: fires no event whatsoever. */
  cancel() {
    this.cancels++;
    this.queue = [];
    this.speaking = false;
    this.pending = false;
  }

  getVoices() { return this.voices; }
}

/** Install a fresh double over the globals the engine reads, and return it. */
export function installFakeSpeech(): FakeSpeechSynthesis {
  const synth = new FakeSpeechSynthesis();
  vi.stubGlobal('speechSynthesis', synth);
  vi.stubGlobal('SpeechSynthesisUtterance', FakeSpeechUtterance);
  return synth;
}

/** A device voice, for pickBrowserVoice and `synth.voices`. */
export function fakeVoice(name: string, lang: string, isDefault = false): SpeechSynthesisVoice {
  return { name, lang, default: isDefault, localService: true, voiceURI: name } as SpeechSynthesisVoice;
}
