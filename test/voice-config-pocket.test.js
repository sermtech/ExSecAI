// voice.json side of the pocket engine (docs/plans/2026-10-29-pocket-tts-rust-engine.md,
// D2 / D5): the backend list is DERIVED from core/tts-engines.js, pocket is the
// default, and the pocket voice is its own field, checked on save.
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { readVoiceConfig, writeVoiceConfig, VOICE_DEFAULTS } from '../scripts/core/voice-config.js';
import { SERVER_TTS_ENGINES, DEFAULT_POCKET_VOICE } from '../scripts/core/tts-engines.js';

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'voice-pocket-'));

test('a fresh data root speaks with pocket, in the default pocket voice', () => {
  const cfg = readVoiceConfig(tmpDir());
  assert.equal(cfg.output.backend, 'pocket');
  assert.equal(cfg.output.pocketVoice, DEFAULT_POCKET_VOICE);
  assert.equal(VOICE_DEFAULTS.output.backend, 'pocket');
});

test('an explicitly stored kokoro survives the new default (the owner\'s live file)', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'voice.json'),
    JSON.stringify({ output: { enabled: true, backend: 'kokoro', voice: 'bm_george', speed: 1.3 } }));
  const cfg = readVoiceConfig(dir);
  assert.equal(cfg.output.backend, 'kokoro');
  assert.equal(cfg.output.voice, 'bm_george', 'the kokoro voice field is untouched');
  assert.equal(cfg.output.speed, 1.3);
});

test('every declared server engine, and browser, is a valid backend -- nothing else', () => {
  for (const backend of ['browser', ...Object.keys(SERVER_TTS_ENGINES)]) {
    const dir = tmpDir();
    writeVoiceConfig(dir, { output: { backend } });
    assert.equal(readVoiceConfig(dir).output.backend, backend);
  }
  assert.throws(() => writeVoiceConfig(tmpDir(), { output: { backend: 'telepathy' } }), /browser, kokoro, pocket/);
});

test('pocketVoice is checked against pocket\'s voices on save', () => {
  const dir = tmpDir();
  writeVoiceConfig(dir, { output: { pocketVoice: 'george' } });
  assert.equal(readVoiceConfig(dir).output.pocketVoice, 'george');
  assert.throws(() => writeVoiceConfig(dir, { output: { pocketVoice: 'bm_george' } }), /pocketVoice/);
});
