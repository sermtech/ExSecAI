/**
 * RED phase: the language sent to the transcription worker.
 *
 * Found by the logging added on 2026-07-30, on the very first live tick after
 * the picker deadlock was fixed:
 *
 *   [captures] window 0ms failed: transcribe_window failed:
 *   transcribe_run: unsupported language (status 10)
 *
 * The app's language setting is a BCP-47 tag (`en-US` is what is in the owner's
 * CONFIG/voice.json). transcribe.cpp wants an ISO-639-1 code (`en`) and refuses
 * anything else. So every window of every capture failed -- and because a failed
 * window still advances the watermark by design (it must, or one bad window
 * wedges the capture forever), the result was an empty transcript that looked
 * like the model had simply heard nothing.
 *
 * The live STT path never hit this because it does not pass the app language to
 * the model at all: `stt-worker.py` carries a per-model `spec["language"]`
 * (parakeet is English-only and takes none). Only captures pass the setting
 * through, so the normalisation belongs at that protocol boundary.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { toModelLanguage } from '../scripts/dashboard/server/lib/capture-worker-pool.js';

test('a BCP-47 tag is reduced to the primary subtag the model accepts', () => {
  assert.equal(toModelLanguage('en-US'), 'en');
  assert.equal(toModelLanguage('pt-BR'), 'pt');
  assert.equal(toModelLanguage('zh-Hans-CN'), 'zh');
});

test("voice.json 'auto' is omitted, so the capture model detects the language instead of refusing 'auto'", () => {
  assert.equal(toModelLanguage('auto'), undefined);
  assert.equal(toModelLanguage('Auto'), undefined);
});

test('a bare code passes through untouched', () => {
  assert.equal(toModelLanguage('en'), 'en');
  assert.equal(toModelLanguage('es'), 'es');
});

test('case and whitespace are normalised, because a setting is typed by a person', () => {
  assert.equal(toModelLanguage('EN-us'), 'en');
  assert.equal(toModelLanguage('  fr-FR  '), 'fr');
});

test('nothing becomes undefined, not an empty string', () => {
  // The worker treats an ABSENT language as "use the one from init"; an empty
  // string is a value, and it is not a valid one.
  assert.equal(toModelLanguage(''), undefined);
  assert.equal(toModelLanguage(null), undefined);
  assert.equal(toModelLanguage(undefined), undefined);
});

test('an underscore locale is accepted too', () => {
  // Some environments hand out `en_US`. Refusing it would fail a whole capture
  // over a separator.
  assert.equal(toModelLanguage('en_GB'), 'en');
});
