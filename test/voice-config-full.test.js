/**
 * Phase 2: CONFIG/voice.json becomes the single source of truth for ALL voice
 * settings, replacing three localStorage stores that had provably diverged
 * (the language never reached the wake-word agent, because it read a different
 * store than the mic did).
 *
 * The properties that matter here:
 *  - a legacy {language}-only file must keep working and gain defaults;
 *  - a partial update must not wipe unrelated sections (a settings UI edits one
 *    field at a time);
 *  - bad values fail fast rather than being silently coerced, because a silently
 *    wrong endpoint threshold is the kind of thing you debug for an hour.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readVoiceConfig, writeVoiceConfig, resolveSttModel, VOICE_DEFAULTS } from '../scripts/core/voice-config.js';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'voice-cfg-'));
}

test('a missing config yields the full default shape', () => {
  const cfg = readVoiceConfig(tmpDir());
  assert.equal(cfg.language, 'auto');
  // input -- what the gear beside the mic edits
  assert.equal(cfg.input.defaultMode, 'dictation');
  assert.equal(cfg.input.vadMode, 'auto');
  assert.equal(typeof cfg.input.silenceAfterSpeechMs, 'number');
  assert.equal(cfg.input.noiseSuppression, true);
  assert.equal(cfg.input.echoCancellation, true);
  assert.equal(cfg.input.autoGainControl, true);
  // wake word -- NOBODY listens on a fresh install: the lease names a device,
  // and an absent name is not a device.
  assert.equal(cfg.wake.listener, null);
  assert.ok(cfg.wake.threshold > 0 && cfg.wake.threshold <= 1);
  // Owner decision 2026-07-26: the wake word interrupts by DEFAULT. It shipped
  // off because a television in the room can cut an answer short, but a wake
  // agent that cannot be interrupted while it works is the worse of the two.
  assert.equal(cfg.wake.bargeIn, true);
  // endpointing
  assert.equal(cfg.endpoint.mode, 'vad');
  assert.ok(cfg.endpoint.maxWaitMs >= 1000);
  // output -- owner decision (2026-10-30): the pocket server engine is the DEFAULT
  // (it replaced the browser voice, which was the default for its instant start)
  assert.equal(cfg.output.backend, 'pocket');
  assert.equal(cfg.output.autoplay, true);
  assert.equal(cfg.output.autoplayMode, 'live', 'a config without the field gets the default');
});

test('a legacy language-only file still reads, and gains the new sections', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'voice.json'), JSON.stringify({ language: 'es-ES' }));
  const cfg = readVoiceConfig(dir);
  assert.equal(cfg.language, 'es-ES', 'the existing setting survives');
  assert.equal(cfg.input.defaultMode, 'dictation', 'missing sections are defaulted');
  assert.equal(cfg.output.backend, 'pocket');
});

test('a partial update merges instead of wiping unrelated sections', () => {
  const dir = tmpDir();
  writeVoiceConfig(dir, { language: 'fr-FR', wake: { listener: 'dev-aaaa', threshold: 0.7 } });
  writeVoiceConfig(dir, { output: { backend: 'kokoro' } });

  const cfg = readVoiceConfig(dir);
  assert.equal(cfg.language, 'fr-FR', 'language survived an unrelated write');
  assert.equal(cfg.wake.listener, 'dev-aaaa', 'wake settings survived an unrelated write');
  assert.equal(cfg.wake.threshold, 0.7);
  assert.equal(cfg.output.backend, 'kokoro', 'the new value applied');
  assert.equal(cfg.output.autoplay, true, 'untouched keys in the SAME section survive');
});

// --- The wake LEASE ----------------------------------------------------------
// `wake.enabled` was a boolean, i.e. one copy per device, so "two devices are
// listening" was a state the config could express and something else had to
// detect and refuse. It could not: two connections opened a turn 62 ms apart on
// 2026-08-18 and destroyed each other's transcripts. `wake.listener` NAMES the
// one device that listens, so the bad state is not expressible at all.

test('naming a listener REPLACES the previous one -- two listeners cannot be expressed', () => {
  const dir = tmpDir();
  writeVoiceConfig(dir, { wake: { listener: 'dev-desktop' } });
  assert.equal(readVoiceConfig(dir).wake.listener, 'dev-desktop');

  writeVoiceConfig(dir, { wake: { listener: 'dev-phone' } });
  const cfg = readVoiceConfig(dir);
  assert.equal(cfg.wake.listener, 'dev-phone');
  // There is no second field to check, and that is the entire fix: the desktop
  // stops being the listener by the definition of the field, not by a rule.
});

test('null is how a device hands the lease back, and it means NOBODY listens', () => {
  const dir = tmpDir();
  writeVoiceConfig(dir, { wake: { listener: 'dev-desktop' } });
  writeVoiceConfig(dir, { wake: { listener: null } });
  assert.equal(readVoiceConfig(dir).wake.listener, null);
});

test('a listener must be a device id or null -- never a boolean or a blank', () => {
  const dir = tmpDir();
  assert.throws(() => writeVoiceConfig(dir, { wake: { listener: true } }), /listener/i);
  assert.throws(() => writeVoiceConfig(dir, { wake: { listener: '' } }), /listener/i);
  assert.throws(() => writeVoiceConfig(dir, { wake: { listener: '   ' } }), /listener/i);
  assert.throws(() => writeVoiceConfig(dir, { wake: { listener: 7 } }), /listener/i);
  assert.equal(readVoiceConfig(dir).wake.listener, null, 'nothing was stored');
});

test('a stored legacy wake.enabled does NOT nominate a listener', () => {
  // Deliberately NOT migrated (owner decision 2026-08-18). The old boolean names
  // no device, so inferring one from it would arm a microphone in whichever room
  // the guess landed in. It merges through and is ignored, like the flat
  // capture.echoCancellation before it.
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'voice.json'),
    JSON.stringify({ language: 'en-US', wake: { enabled: true, threshold: 0.6 } }));

  const cfg = readVoiceConfig(dir);
  assert.equal(cfg.wake.listener, null, 'nobody is listening until a device says so');
  assert.equal(cfg.wake.threshold, 0.6, 'the rest of the section is untouched');
});

test('bad values fail fast rather than being coerced', () => {
  const dir = tmpDir();
  assert.throws(() => writeVoiceConfig(dir, { language: '' }), /language/i);
  assert.throws(() => writeVoiceConfig(dir, { output: { backend: 'telepathy' } }), /backend/i);
  assert.throws(() => writeVoiceConfig(dir, { input: { defaultMode: 'shouting' } }), /defaultMode/i);
  assert.throws(() => writeVoiceConfig(dir, { endpoint: { mode: 'vibes' } }), /mode/i);
  assert.throws(() => writeVoiceConfig(dir, { wake: { threshold: 4 } }), /threshold/i);
  assert.throws(() => writeVoiceConfig(dir, { endpoint: { threshold: -1 } }), /threshold/i);
});

test('the STT model stays DERIVED from the language, never stored', () => {
  const dir = tmpDir();
  writeVoiceConfig(dir, { language: 'es-ES' });
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'voice.json'), 'utf8'));
  assert.equal(raw.model, undefined, 'the model must not be persisted');
  assert.equal(resolveSttModel('es-ES'), 'nemotron-3.5-asr-streaming-0.6b');
  assert.equal(resolveSttModel('en-US'), 'parakeet-unified-en-0.6b');
});

test('writing preserves unknown future keys rather than dropping them', () => {
  // Forward compatibility: an older server must not silently delete a setting a
  // newer client wrote, or a downgrade becomes data loss.
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'voice.json'),
    JSON.stringify({ language: 'en-US', experimental: { future: 1 } }));
  writeVoiceConfig(dir, { language: 'en-GB' });
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'voice.json'), 'utf8'));
  assert.deepEqual(raw.experimental, { future: 1 });
});

// --- The schema must speak the CLIENT's existing vocabulary -------------------
// Rule 1 (diff behavior, not structure): these values are already persisted in
// users' localStorage and consumed by useSTT/VoiceInput. Inventing new spellings
// server-side would silently reset everyone's settings on migration.

test('input enums use the vocabulary the client already persists', () => {
  const dir = tmpDir();
  // useSttSettings: VadMode = 'auto' | 'push-to-talk', OutputMode = 'dictation' | 'auto-send'
  assert.doesNotThrow(() => writeVoiceConfig(dir, { input: { vadMode: 'push-to-talk' } }));
  assert.doesNotThrow(() => writeVoiceConfig(dir, { input: { defaultMode: 'auto-send' } }));
  assert.equal(readVoiceConfig(dir).input.vadMode, 'push-to-talk');
  assert.equal(readVoiceConfig(dir).input.defaultMode, 'auto-send');
});

test('output carries enabled and volume, which useTtsSettings already has', () => {
  const dir = tmpDir();
  const cfg = readVoiceConfig(dir);
  assert.equal(cfg.output.enabled, false, 'TTS master toggle, default OFF as today');
  assert.equal(cfg.output.volume, 80, 'playback volume, default 80 as today');

  writeVoiceConfig(dir, { output: { enabled: true, volume: 55 } });
  assert.equal(readVoiceConfig(dir).output.enabled, true);
  assert.equal(readVoiceConfig(dir).output.volume, 55);
  assert.throws(() => writeVoiceConfig(dir, { output: { volume: 300 } }), /volume/i);
});

test('the shipped DEFAULTS satisfy their own validation rules', () => {
  // Nothing else checks this: a bad default (say volume 120) would ship silently
  // and only explode the first time a user saved that section.
  assert.doesNotThrow(() => writeVoiceConfig(tmpDir(), VOICE_DEFAULTS));
});

test('output.autoplayMode accepts live and final and refuses anything else', () => {
  assert.equal(VOICE_DEFAULTS.output.autoplayMode, 'live');
  const dir = tmpDir();
  writeVoiceConfig(dir, { output: { autoplayMode: 'final' } });
  assert.equal(readVoiceConfig(dir).output.autoplayMode, 'final');
  writeVoiceConfig(dir, { output: { autoplayMode: 'live' } });
  assert.equal(readVoiceConfig(dir).output.autoplayMode, 'live');
  assert.throws(() => writeVoiceConfig(dir, { output: { autoplayMode: 'sometimes' } }), /autoplayMode must be one of: live, final/);
  assert.equal(readVoiceConfig(dir).output.autoplayMode, 'live', 'a refused write changes nothing');
});
