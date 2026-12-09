/**
 * Server speech engines: the ONE table of which engines exist, what each can
 * do, and which one speaks. Layer L0 of the speech architecture
 * (docs/plans/2026-10-29-pocket-tts-rust-engine.md): pure data and rules, no I/O,
 * so the server, `voice-config.js` and the client (by re-export from
 * `client/src/lib/ttsEngines.ts`) all read the same answer instead of copies.
 *
 * Adding an engine is one entry here plus one adapter wired in the dashboard's
 * composition root; `test/tts-engine-registry.test.js` fails if the two differ.
 */

/**
 * `speed`: whether the engine honours a speed other than 1.0. Pocket has no
 * speed control and speaks at about kokoro's 1.3x by nature (measured: 415 s of
 * audio for text kokoro speaks in 512 s at 1.0x and 416 s at 1.3x).
 * `languages`: locale prefixes the engine can speak. Kokoro's list is
 * descriptive only -- it has always been used for every language, and nothing
 * here changes that.
 * `voiceField`: the voice.json `output` field holding THIS engine's voice. Voice
 * ids belong to an engine (a kokoro id reaching pocket fails), so each engine
 * has its own field, and every reader goes through this name -- the server's
 * resolver and the client's settings panel alike.
 * `pieces`: how a reply is cut before it reaches the engine
 * (`tts-segmentation.js#segmentForSpeech` options). Kokoro cannot play a piece
 * until it has generated all of it, so its first piece is short. Pocket streams
 * frames (first audio ~60-110 ms whatever the length), so a cut only breaks the
 * phrase; its one limit is 50 tokens per sentence, about 29 words of prose
 * (measured 2026-10-30: 25 words fit, 30 were 52 tokens and the server warned it
 * may skip words), so it gets whole sentences up to 24 words.
 */
export const SERVER_TTS_ENGINES = Object.freeze({
  kokoro: Object.freeze({
    label: 'Kokoro',
    speed: true,
    languages: Object.freeze(['en']),
    cloning: false,
    voiceField: 'voice',
    pieces: Object.freeze({ firstMaxWords: 8, laterMaxWords: 16, maxChars: 200 }),
  }),
  pocket: Object.freeze({
    label: 'Pocket TTS',
    speed: false,
    languages: Object.freeze(['en', 'pt', 'es', 'fr', 'de', 'it', 'nl']),
    cloning: true,
    voiceField: 'pocketVoice',
    pieces: Object.freeze({ firstMaxWords: 24, laterMaxWords: 24, maxChars: 400 }),
  }),
});

export const DEFAULT_SERVER_ENGINE = 'pocket';

/**
 * Pocket's built-in voices. Every language model ships all of them (checked
 * against kyutai/pocket-tts-without-voice-cloning, 2026-10-30), so the list does
 * not depend on the language. Pinned with the binary version in
 * `scripts/install-pocket-tts.js`.
 */
export const POCKET_VOICES = Object.freeze([
  'alba', 'anna', 'azelma', 'bill_boerst', 'caro_davy', 'charles', 'cosette', 'daan', 'eponine',
  'estelle', 'eve', 'fantine', 'george', 'giovanni', 'jane', 'javert', 'jean', 'juergen', 'lola',
  'marius', 'mary', 'michael', 'paul', 'peter_yearsley', 'rafael', 'stuart_bell', 'vera',
]);

export const DEFAULT_POCKET_VOICE = 'alba';

const POCKET_MODELS = Object.freeze({
  en: 'english', pt: 'portuguese', es: 'spanish', fr: 'french', de: 'german', it: 'italian', nl: 'dutch',
});

/** Every pocket model a server can be started for (boot reaps a stale one of each). */
export const POCKET_MODEL_IDS = Object.freeze(Object.values(POCKET_MODELS));

/**
 * A speech failure the caller can act on. `code` is one of ENGINE_DISABLED,
 * ENGINE_NOT_INSTALLED, LANGUAGE_UNSUPPORTED, SPEED_UNSUPPORTED, VOICE_UNKNOWN,
 * ENGINE_HUNG, ENGINE_CRASHED. Defined here, not in the dashboard's port, because
 * this layer throws it and must not import upward.
 */
export class TtsError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.name = 'TtsError';
    this.code = code;
  }
}

/**
 * "The server speaks": every backend except the device's own voice.
 * @param {string} backend
 */
export const isServerTts = (backend) => backend !== 'browser';

/**
 * voice.json `language: 'auto'`: recognise whatever language is spoken and voice
 * each reply in the language it is written in (core/speech-language.js). Pocket
 * receives it as its model name and picks the real model per piece of text.
 */
export const SPEECH_LANGUAGE_AUTO = 'auto';

/** Pocket model per detected language (core/speech-language.js codes). */
export function pocketModelForCode(code) {
  return POCKET_MODELS[code];
}

/**
 * Locale -> pocket model. Empty means English, as `resolveSttModel` reads it;
 * 'auto' passes through for the engine to resolve per text.
 * @param {string} [language]
 * @returns {string}
 */
export function pocketModelFor(language) {
  if (language === SPEECH_LANGUAGE_AUTO) return SPEECH_LANGUAGE_AUTO;
  const prefix = (language || 'en').toLowerCase().split('-')[0];
  const model = POCKET_MODELS[prefix];
  if (!model) {
    throw new TtsError('LANGUAGE_UNSUPPORTED',
      `Pocket TTS cannot speak "${language}"; it speaks: ${SERVER_TTS_ENGINES.pocket.languages.join(', ')}`);
  }
  return model;
}

/**
 * Which engine speaks, in which voice, at which speed, in which language.
 * A `browser` backend still needs an answer for headless callers (Telegram voice
 * notes, cue renders): they use the default server engine (D4).
 *
 * @param {{ backend: string, voice: string, pocketVoice: string, speed: number }} output
 * @param {string} language - voice.json `language`
 * @returns {{ engine: string, voice: string, speed: number, language: string }}
 */
export function resolveServerEngine(output, language) {
  const engine = isServerTts(output.backend) ? output.backend : DEFAULT_SERVER_ENGINE;
  const def = SERVER_TTS_ENGINES[engine];
  if (!def) {
    throw new Error(`unknown speech engine "${output.backend}"; known: ${Object.keys(SERVER_TTS_ENGINES).join(', ')}`);
  }
  return {
    engine,
    voice: output[def.voiceField],
    // An engine without speed control speaks at 1.0 by construction, so no
    // caller ever asks it for a speed it would refuse.
    speed: def.speed ? output.speed : 1,
    // Pocket runs one model per language; kokoro takes the locale as is.
    language: engine === 'pocket' ? pocketModelFor(language) : language,
  };
}
