/**
 * The wake-word head catalog and what a configured `wake.words` map means
 * (scripts/core/voice-wake-set.js). Spec:
 * docs/plans/2026-10-25-rebindable-wake-words.md, "Contracts -> Head catalog".
 *
 * PURE module: every function is asked directly, no fs.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import * as wakeSet from '../scripts/core/voice-wake-set.js';

const {
  BUILTIN_WAKE_HEADS, DEFAULT_WAKE_WORDS, WAKE_HEAD_ID_RE, phraseOfHeadId,
} = wakeSet;

const PHOENIX = { id: 'hey_phoenix', phrase: 'hey phoenix', names: [], url: '/api/voice/wake-heads/hey_phoenix.onnx?v=abc', sha256: 'abc', bytes: 1 };
const ATLAS = { id: 'okay_atlas', phrase: 'okay atlas', names: [], url: '/x', sha256: 'def', bytes: 1 };
const CATALOG = [...BUILTIN_WAKE_HEADS, PHOENIX, ATLAS];

const effective = (wake) => ({
  wake: { engine: 'openwakeword', phrases: ['hey jarvis'], words: DEFAULT_WAKE_WORDS, ...wake },
});

// --- the catalog constants (already written; pinned so they cannot drift) ---

test('the built-in catalog is exactly hey jarvis, with jarvis as its name', () => {
  assert.equal(BUILTIN_WAKE_HEADS.length, 1);
  assert.deepEqual({ ...BUILTIN_WAKE_HEADS[0], names: [...BUILTIN_WAKE_HEADS[0].names] }, {
    id: 'hey_jarvis', phrase: 'hey jarvis', names: ['jarvis'],
    url: '/models/hey_jarvis_v0.1.onnx', builtIn: true,
  });
  assert.deepEqual({ ...DEFAULT_WAKE_WORDS }, { hey_jarvis: 'general' });
  assert.equal(phraseOfHeadId('hey_phoenix'), 'hey phoenix');
  assert.ok(WAKE_HEAD_ID_RE.test('hey_phoenix'));
  assert.ok(!WAKE_HEAD_ID_RE.test('../x'));
});

// --- wakeRole --------------------------------------------------------------

test('wakeRole reads general, bound and absent (off)', () => {
  const words = { hey_jarvis: 'general', hey_phoenix: { workspaceId: 'fw-church' } };
  assert.equal(wakeSet.wakeRole(words, 'hey_jarvis'), 'general');
  assert.deepEqual(wakeSet.wakeRole(words, 'hey_phoenix'), { workspaceId: 'fw-church' });
  assert.equal(wakeSet.wakeRole(words, 'okay_atlas'), null);
});

test('wakeRole throws on a value that is no role, rather than guessing', () => {
  assert.throws(() => wakeSet.wakeRole({ hey_jarvis: 'loud' }, 'hey_jarvis'), /hey_jarvis/);
  assert.throws(() => wakeSet.wakeRole({ hey_jarvis: { workspaceId: '' } }, 'hey_jarvis'), /hey_jarvis/);
});

// --- loadedWakeHeads -------------------------------------------------------

test('loadedWakeHeads returns the non-off heads in CATALOG order', () => {
  const words = { okay_atlas: { workspaceId: 'fw-a' }, hey_jarvis: 'general' };
  assert.deepEqual(wakeSet.loadedWakeHeads(words, CATALOG).map((h) => h.id), ['hey_jarvis', 'okay_atlas']);
});

test('loadedWakeHeads with the default words loads only jarvis', () => {
  assert.deepEqual(wakeSet.loadedWakeHeads(DEFAULT_WAKE_WORDS, CATALOG).map((h) => h.id), ['hey_jarvis']);
});

test('loadedWakeHeads throws naming an id the catalog lacks', () => {
  assert.throws(
    () => wakeSet.loadedWakeHeads({ hey_jarvis: 'general', hey_owner: 'general' }, CATALOG),
    /hey_owner/,
  );
});

// --- wakePhrasesOf ---------------------------------------------------------

test('wakePhrasesOf on the DEFAULT config is exactly today\'s list, under either engine', () => {
  // Today's hard-coded WAKE_PHRASES was ['hey jarvis', 'jarvis']: byte-for-byte.
  assert.deepEqual(wakeSet.wakePhrasesOf(effective({ engine: 'sherpa' })), ['hey jarvis', 'jarvis']);
  assert.deepEqual(wakeSet.wakePhrasesOf(effective({ engine: 'openwakeword' })), ['hey jarvis', 'jarvis']);
});

test('wakePhrasesOf under sherpa is the typed phrases, plus jarvis only while hey jarvis is one', () => {
  assert.deepEqual(
    wakeSet.wakePhrasesOf(effective({ engine: 'sherpa', phrases: ['hey phoenix', 'hey jarvis'] })),
    ['hey phoenix', 'hey jarvis', 'jarvis'],
  );
  assert.deepEqual(
    wakeSet.wakePhrasesOf(effective({ engine: 'sherpa', phrases: ['hey phoenix'] })),
    ['hey phoenix'],
  );
});

test('wakePhrasesOf under openwakeword is every LOADED head\'s phrase plus its names', () => {
  const words = { hey_jarvis: 'general', hey_phoenix: { workspaceId: 'fw-church' } };
  assert.deepEqual(
    wakeSet.wakePhrasesOf(effective({ words }), CATALOG),
    ['hey jarvis', 'jarvis', 'hey phoenix'],
  );
  // jarvis off: neither its phrase nor its name is refused any more.
  assert.deepEqual(wakeSet.wakePhrasesOf(effective({ words: { hey_phoenix: 'general' } }), CATALOG), ['hey phoenix']);
});

test('wakePhrasesOf without a catalog maps ids by the naming contract', () => {
  const words = { hey_jarvis: 'general', okay_atlas: 'general' };
  assert.deepEqual(wakeSet.wakePhrasesOf(effective({ words })), ['hey jarvis', 'jarvis', 'okay atlas']);
});

test('wakePhrasesOf refuses an unknown engine', () => {
  assert.throws(() => wakeSet.wakePhrasesOf(effective({ engine: 'porcupine' })), /porcupine/);
});

// --- leadInWordsOf ---------------------------------------------------------

test('leadInWordsOf on the default config is exactly jarvis -- today\'s wake-name lead-in', () => {
  assert.deepEqual(wakeSet.leadInWordsOf(effective({ engine: 'sherpa' })), ['jarvis']);
  assert.deepEqual(wakeSet.leadInWordsOf(effective({ engine: 'openwakeword' })), ['jarvis']);
});

test('leadInWordsOf drops the leading greeting and keeps every distinctive token', () => {
  const words = { hey_jarvis: 'general', hey_phoenix: { workspaceId: 'fw-c' }, okay_atlas: 'general' };
  assert.deepEqual(wakeSet.leadInWordsOf(effective({ words }), CATALOG), ['jarvis', 'phoenix', 'okay', 'atlas']);
  assert.deepEqual(
    wakeSet.leadInWordsOf(effective({ engine: 'sherpa', phrases: ['hi big phoenix', 'hey jarvis'] })),
    ['big', 'phoenix', 'jarvis'],
  );
});

test('wakePhrasesOf under openwakeword refuses a config with no words map, rather than refusing nothing', () => {
  // An EFFECTIVE config always carries words (withDefaults fills them); one
  // without is a caller that skipped the defaults, and an empty refusal list
  // would let every self-waking line through silently.
  assert.throws(() => wakeSet.wakePhrasesOf({ wake: { engine: 'openwakeword', phrases: ['hey jarvis'] } }), /words/);
});
