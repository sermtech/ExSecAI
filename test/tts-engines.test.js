// L0 of the speech-engine architecture (docs/plans/2026-10-29-pocket-tts-rust-engine.md):
// the pure rules every layer above reads -- which server engines exist, what
// each can do, which one speaks, and which pocket model a language maps to.
import { test } from 'node:test';
import assert from 'node:assert';
import {
  SERVER_TTS_ENGINES,
  DEFAULT_SERVER_ENGINE,
  POCKET_VOICES,
  DEFAULT_POCKET_VOICE,
  TtsError,
  isServerTts,
  pocketModelFor,
  resolveServerEngine,
} from '../scripts/core/tts-engines.js';

test('two server engines, each declaring what it can do', () => {
  assert.deepEqual(Object.keys(SERVER_TTS_ENGINES).sort(), ['kokoro', 'pocket']);
  assert.equal(SERVER_TTS_ENGINES.kokoro.speed, true);
  assert.equal(SERVER_TTS_ENGINES.pocket.speed, false, 'pocket has no speed control (D6)');
  assert.equal(SERVER_TTS_ENGINES.pocket.cloning, true);
  for (const [id, e] of Object.entries(SERVER_TTS_ENGINES)) {
    assert.equal(typeof e.label, 'string', `${id} has a label`);
    assert.ok(Array.isArray(e.languages) && e.languages.length > 0, `${id} lists languages`);
  }
  assert.ok(Object.isFrozen(SERVER_TTS_ENGINES), 'the table cannot be mutated by a caller');
});

test('each engine names the voice.json field that holds ITS voice (D5)', () => {
  assert.equal(SERVER_TTS_ENGINES.kokoro.voiceField, 'voice');
  assert.equal(SERVER_TTS_ENGINES.pocket.voiceField, 'pocketVoice');
});

test('pocket is the default server engine', () => {
  assert.equal(DEFAULT_SERVER_ENGINE, 'pocket');
  assert.ok(SERVER_TTS_ENGINES[DEFAULT_SERVER_ENGINE], 'the default is a declared engine');
});

test('"the server speaks" means anything but the browser', () => {
  assert.equal(isServerTts('browser'), false);
  assert.equal(isServerTts('kokoro'), true);
  assert.equal(isServerTts('pocket'), true);
});

test('pocket voices: the 27 built-ins, with alba as the default', () => {
  assert.equal(POCKET_VOICES.length, 27);
  for (const v of ['alba', 'george', 'rafael', 'estelle', 'stuart_bell']) assert.ok(POCKET_VOICES.includes(v), v);
  assert.equal(DEFAULT_POCKET_VOICE, 'alba');
  assert.ok(POCKET_VOICES.includes(DEFAULT_POCKET_VOICE));
});

test('pocketModelFor maps a locale to its pocket model', () => {
  assert.equal(pocketModelFor('en-US'), 'english');
  assert.equal(pocketModelFor('EN-gb'), 'english');
  assert.equal(pocketModelFor('pt-BR'), 'portuguese');
  assert.equal(pocketModelFor('es-ES'), 'spanish');
  assert.equal(pocketModelFor('fr'), 'french');
  assert.equal(pocketModelFor('de-DE'), 'german');
  assert.equal(pocketModelFor('it-IT'), 'italian');
  assert.equal(pocketModelFor('nl-NL'), 'dutch');
});

test('pocketModelFor treats an empty language as English, like resolveSttModel', () => {
  assert.equal(pocketModelFor(''), 'english');
  assert.equal(pocketModelFor(undefined), 'english');
});

test('pocketModelFor refuses a language pocket cannot speak, naming the supported ones', () => {
  assert.throws(() => pocketModelFor('ja-JP'), (e) =>
    e instanceof TtsError && e.code === 'LANGUAGE_UNSUPPORTED' && /ja-JP/.test(e.message) && /pt/.test(e.message));
});

test('TtsError carries a code', () => {
  const e = new TtsError('ENGINE_HUNG', 'stuck');
  assert.ok(e instanceof Error);
  assert.equal(e.code, 'ENGINE_HUNG');
  assert.equal(e.message, 'stuck');
});

const output = (over) => ({ backend: 'pocket', voice: 'bm_george', pocketVoice: 'george', speed: 1.3, ...over });

test('resolveServerEngine: pocket speaks its own voice at 1.0 in the mapped model', () => {
  assert.deepEqual(resolveServerEngine(output(), 'pt-BR'),
    { engine: 'pocket', voice: 'george', speed: 1, language: 'portuguese' });
});

test('resolveServerEngine: kokoro keeps its voice and speed, exactly as today', () => {
  assert.deepEqual(resolveServerEngine(output({ backend: 'kokoro' }), 'en-US'),
    { engine: 'kokoro', voice: 'bm_george', speed: 1.3, language: 'en-US' });
});

test('resolveServerEngine: kokoro does NOT start refusing non-English (behaviour unchanged)', () => {
  assert.equal(resolveServerEngine(output({ backend: 'kokoro' }), 'fr-FR').engine, 'kokoro');
});

test('resolveServerEngine: a browser backend means headless callers use the default engine (D4)', () => {
  assert.equal(resolveServerEngine(output({ backend: 'browser' }), 'en-US').engine, DEFAULT_SERVER_ENGINE);
});

test('resolveServerEngine refuses an unknown engine instead of guessing', () => {
  assert.throws(() => resolveServerEngine(output({ backend: 'telepathy' }), 'en-US'), /telepathy/);
});

test('resolveServerEngine with pocket and an unsupported language throws LANGUAGE_UNSUPPORTED', () => {
  assert.throws(() => resolveServerEngine(output(), 'ja-JP'), (e) => e.code === 'LANGUAGE_UNSUPPORTED');
});

// How each engine's text is cut (2026-10-30). Kokoro cannot play a piece until
// it has generated all of it, so its first piece is short; pocket streams
// frames, so a cut only breaks the phrase. Pocket's own limit is 50 tokens per
// sentence (measured: 25 words of prose fit, 30 words were 52 tokens and the
// server warned it may skip words), so its cap is a whole ordinary sentence.
import { segmentForSpeech } from '../scripts/dashboard/server/lib/tts-segmentation.js';

const words = (n) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');

test('kokoro keeps its short-first pieces: 8 words first, 16 after', () => {
  assert.deepEqual(SERVER_TTS_ENGINES.kokoro.pieces, { firstMaxWords: 8, laterMaxWords: 16, maxChars: 200 });
});

test('pocket speaks an ordinary sentence whole, first piece included', () => {
  const sentence = `${words(24)}.`;
  assert.deepEqual(segmentForSpeech(sentence, SERVER_TTS_ENGINES.pocket.pieces), [sentence]);
});

test('pocket still splits a sentence too long for its 50-token limit', () => {
  const out = segmentForSpeech(`${words(40)}.`, SERVER_TTS_ENGINES.pocket.pieces);
  assert.ok(out.length > 1);
  assert.ok(out.every((p) => p.split(' ').length <= 24), JSON.stringify(out));
});
