import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTextForTts, MAX_TTS_INPUT_CHARS } from '../scripts/dashboard/server/lib/tts-text-normalizer.js';

test('exposes a sane input cap', () => {
  assert.ok(MAX_TTS_INPUT_CHARS >= 1000 && MAX_TTS_INPUT_CHARS <= 100000);
});

test('normalizeTextForTts truncates oversized input before regex passes', () => {
  const huge = 'word '.repeat(MAX_TTS_INPUT_CHARS); // far over the cap
  const out = normalizeTextForTts(huge);
  assert.ok(out.length <= MAX_TTS_INPUT_CHARS, `got ${out.length}`);
});

test('normalizeTextForTts leaves normal input unchanged in length-bound', () => {
  const out = normalizeTextForTts('Hello **world**, see https://x.io for docs.');
  assert.match(out, /Hello world/);
  assert.match(out, /link/);
});
