/**
 * RED phase: the `capture` section of CONFIG/voice.json.
 *
 * It belongs in voice-config.js rather than localStorage for the reason that
 * file's own header records: voice settings kept per-origin provably diverged,
 * and this app is reachable on four origins. A capture running on the phone and
 * one on the desktop must agree about the engine and the retention window.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  readVoiceConfig, writeVoiceConfig, VOICE_DEFAULTS, VOICE_SECTIONS, CAPTURE_MODELS,
} from '../scripts/core/voice-config.js';

function tmpConfig() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cap-settings-'));
}

test('capture is a section, so it merges and validates like the others', () => {
  assert.ok(VOICE_SECTIONS.includes('capture'));
  const cfg = readVoiceConfig(tmpConfig());
  assert.equal(cfg.capture.sources, 'mic');
  assert.equal(cfg.capture.retentionDays, 7);
  assert.equal(cfg.capture.maxLiveLanes, 4);
  assert.equal(cfg.capture.diskCeilingGb, 40);
  assert.equal(cfg.capture.organizeSchedule, '', 'organizing is OFF by default (owner decision)');
  assert.equal(cfg.capture.digestSchedule, '');
});

test('the default engine and device match what the spike measured', () => {
  // The spike found the CPU faster than the iGPU (2.93x vs 2.22x) and that two
  // devices genuinely parallelize, so the default pool uses both.
  assert.equal(VOICE_DEFAULTS.capture.model, 'whisper-large-v3-turbo-q8');
  assert.equal(VOICE_DEFAULTS.capture.device, 'both');
});

test('writing one capture field preserves the rest of the section', () => {
  const dir = tmpConfig();
  writeVoiceConfig(dir, { capture: { retentionDays: 30 } });
  const cfg = readVoiceConfig(dir);
  assert.equal(cfg.capture.retentionDays, 30);
  assert.equal(cfg.capture.sources, 'mic', 'untouched fields keep their defaults');
  assert.equal(cfg.wake.listener, null, 'other sections are untouched');
});

test('bad capture values are REFUSED, not clamped', () => {
  const dir = tmpConfig();
  assert.throws(() => writeVoiceConfig(dir, { capture: { sources: 'everything' } }), /sources/);
  assert.throws(() => writeVoiceConfig(dir, { capture: { device: 'cuda' } }), /device/);
  assert.throws(() => writeVoiceConfig(dir, { capture: { retentionDays: 0 } }), /retentionDays/);
  assert.throws(() => writeVoiceConfig(dir, { capture: { maxLiveLanes: 99 } }), /maxLiveLanes/);
  assert.throws(() => writeVoiceConfig(dir, { capture: { diskCeilingGb: 1 } }), /diskCeilingGb/);
  // `capture.echoCancellation` USED TO BE HERE and is gone: it was validated,
  // stored and served while `openMic` hardcoded the value, so nothing ever read
  // it. The setting now lives in `capture.audio`, is per-device overridable, and
  // defaults the other way for a room recorder -- see CAPTURE_AUDIO_DEFAULTS and
  // test/capture-audio-settings.test.js.
  assert.throws(() => writeVoiceConfig(dir, { capture: { audio: { echoCancellation: 'yes' } } }),
    /echoCancellation/);
  // A silently clamped value is an hour of debugging, per this file's own header.
  assert.equal(readVoiceConfig(dir).capture.sources, 'mic', 'nothing was written');
});

test('every selectable engine is a real transcribe.cpp GGUF id', () => {
  const dir = tmpConfig();
  // DRIVEN FROM THE CONSTANT, not a hand-copied list. The list here used to name
  // four of the five and `qwen3-asr-1.7b-q8` shipped selectable and untested --
  // exactly the drift a second copy of a rule produces.
  assert.ok(CAPTURE_MODELS.length >= 5, 'the shipped engines are all covered below');
  for (const model of CAPTURE_MODELS) {
    assert.doesNotThrow(() => writeVoiceConfig(dir, { capture: { model } }), model);
  }
  assert.throws(() => writeVoiceConfig(dir, { capture: { model: 'whisper-tiny-made-up' } }),
    /model/);
});
