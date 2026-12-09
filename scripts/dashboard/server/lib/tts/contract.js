/**
 * The speech-engine PORT (layer L1, docs/plans/2026-10-29-pocket-tts-rust-engine.md).
 * Every engine adapter implements SpeechEngine; the policies and the facade
 * depend on this file and on nothing engine-specific.
 *
 * Two rules every adapter must meet, both learned from kokoro incidents, and both
 * checked for EVERY engine by test/tts-engine-contract.test.js:
 *   - Cancellation is an AbortSignal, and breaking out of `stream` aborts too.
 *     It must stop the engine's WORK, not only the forwarding (2026-07-26: an
 *     abandoned answer kept the one worker busy until the watchdog killed it).
 *   - A failure is a thrown error -- a TtsError when it has a meaning -- never an
 *     early clean end, which a caller would read as a finished answer.
 */
export { TtsError } from '../../../../core/tts-engines.js';

/**
 * @typedef {Object} StreamChunk
 * @property {Uint8Array} audio - PCM16 LE mono
 * @property {number} sampleRate
 * @property {string} [text] - the piece of text this chunk speaks, when known
 * @property {boolean} [isFinal]
 */

/**
 * @typedef {Object} SpeakOpts
 * @property {string} [voice] - an id from this engine's listVoices()
 * @property {number} [speed] - 1.0 unless capabilities.speed
 * @property {string} [language] - the engine's own language/model id
 */

/**
 * @typedef {Object} SpeechEngine
 * @property {string} id - a key of core/tts-engines.js SERVER_TTS_ENGINES
 * @property {{ label: string, speed: boolean, languages: readonly string[], cloning: boolean }} capabilities
 * @property {boolean} isReady
 * @property {string} currentVoice
 * @property {(opts?: { voice?: string, language?: string }) => Promise<void>} start
 *   the enable gate is checked HERE (TtsError ENGINE_DISABLED)
 * @property {() => string[]} listVoices - synchronous: callers read it inline
 * @property {(voice: string) => string} voiceGroup - the label a voice is listed under (a language, say)
 * @property {(text: string, opts?: SpeakOpts, signal?: AbortSignal) => AsyncIterable<StreamChunk>} stream
 * @property {(text: string, opts?: SpeakOpts & { priority?: 'live' | 'background' }, signal?: AbortSignal)
 *   => Promise<{ audio: Buffer, sampleRate: number }>} synthesize - one-shot; `audio` is a WAV file
 * @property {(reason: string) => void} release - non-terminal: a later start() works
 * @property {() => void} shutdown - terminal
 */

const ENGINE_MEMBERS = ['start', 'listVoices', 'voiceGroup', 'stream', 'synthesize', 'release', 'shutdown'];

/**
 * Fail at wiring time, not at the first spoken word, when an adapter is missing
 * a member of the port.
 * @param {any} engine
 * @returns {SpeechEngine}
 */
export function assertSpeechEngine(engine) {
  if (!engine || typeof engine.id !== 'string') throw new Error('speech engine has no id');
  for (const m of ENGINE_MEMBERS) {
    if (typeof engine[m] !== 'function') throw new Error(`speech engine "${engine.id}" lacks ${m}()`);
  }
  if (!engine.capabilities) throw new Error(`speech engine "${engine.id}" lacks capabilities`);
  return engine;
}

/** @param {string} message @returns {Error} an error whose name is 'AbortError' */
export function abortError(message) {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}
