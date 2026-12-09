/**
 * voice.json `desk` section: the headset button keys and the per-device headset
 * block. docs/plans/2026-10-21-headset-button.md ("Contracts").
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  readVoiceConfig, writeVoiceConfig, validateDeviceHeadset,
  DESK_STOP_MODES, DESK_OUTPUTS, HEADSET_BROWSER_OUTPUTS, DEVICE_HEADSET_KEYS,
} from '../scripts/core/voice-config.js';
import { HEADSET_HOTKEY } from '../scripts/core/desk-hotkeys.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'voice-config-desk-'));

test('defaults keep today\'s behaviour: hold, paste, headset off', () => {
  const desk = readVoiceConfig(tmp()).desk;
  assert.deepEqual(
    [desk.stop, desk.output, desk.headsetEnabled, desk.headsetStop, desk.headsetOutput, desk.silenceMs],
    ['hold', 'paste', false, 'toggle', 'paste', 1500],
  );
});

test('the vocabularies are exported in the order the page lists them', () => {
  assert.deepEqual(DESK_STOP_MODES, ['hold', 'toggle', 'silence', 'endword', 'smartturn']);
  assert.deepEqual(DESK_OUTPUTS, ['paste', 'paste_enter', 'composer', 'composer_send', 'agent']);
  assert.deepEqual(HEADSET_BROWSER_OUTPUTS, ['composer', 'composer_send']);
  assert.deepEqual(DEVICE_HEADSET_KEYS, ['enabled', 'output']);
});

test('flat keys round-trip and a partial save keeps the others', () => {
  const dir = tmp();
  writeVoiceConfig(dir, { desk: { stop: 'silence', output: 'composer_send', silenceMs: 2500 } });
  const cfg = writeVoiceConfig(dir, { desk: { headsetEnabled: true, headsetStop: 'endword', headsetOutput: 'paste_enter' } });
  assert.deepEqual(
    [cfg.desk.stop, cfg.desk.output, cfg.desk.silenceMs, cfg.desk.headsetEnabled, cfg.desk.headsetStop, cfg.desk.headsetOutput],
    ['silence', 'composer_send', 2500, true, 'endword', 'paste_enter'],
  );
  assert.equal(readVoiceConfig(dir).desk.hotkey, 'numpad_multiply');
});

test('bad values are refused and nothing is written', () => {
  const dir = tmp();
  assert.throws(() => writeVoiceConfig(dir, { desk: { stop: 'forever' } }), /stop must be one of/);
  assert.throws(() => writeVoiceConfig(dir, { desk: { output: 'email' } }), /output must be one of/);
  assert.throws(() => writeVoiceConfig(dir, { desk: { headsetOutput: 'email' } }), /headsetOutput must be one of/);
  assert.throws(() => writeVoiceConfig(dir, { desk: { headsetStop: 'forever' } }), /headsetStop must be one of/);
  assert.throws(() => writeVoiceConfig(dir, { desk: { headsetEnabled: 'yes' } }), /boolean/);
  assert.throws(() => writeVoiceConfig(dir, { desk: { silenceMs: 400 } }), /between 500 and 5000/);
  assert.throws(() => writeVoiceConfig(dir, { desk: { silenceMs: 5001 } }), /between 500 and 5000/);
  assert.equal(fs.existsSync(path.join(dir, 'voice.json')), false);
});

test('both dictate bindings may send their transcript to the agent', () => {
  const cfg = writeVoiceConfig(tmp(), { desk: { output: 'agent', headsetOutput: 'agent' } });
  assert.deepEqual([cfg.desk.output, cfg.desk.headsetOutput], ['agent', 'agent']);
});

test('headsetStop "hold" is refused, naming the lost key-up', () => {
  const dir = tmp();
  assert.throws(() => writeVoiceConfig(dir, { desk: { headsetStop: 'hold' } }), /key-up/);
  // the numpad * binding may still hold
  assert.equal(writeVoiceConfig(dir, { desk: { stop: 'hold' } }).desk.stop, 'hold');
});

test('the headset key cannot also be the dictation hotkey while the headset is on', () => {
  assert.equal(HEADSET_HOTKEY, 'media_play_pause');
  const a = tmp();
  writeVoiceConfig(a, { desk: { hotkey: 'media_play_pause' } });     // headset off: allowed
  assert.throws(() => writeVoiceConfig(a, { desk: { headsetEnabled: true } }), /media_play_pause/);
  assert.equal(readVoiceConfig(a).desk.headsetEnabled, false);
  const b = tmp();
  writeVoiceConfig(b, { desk: { headsetEnabled: true } });
  assert.throws(() => writeVoiceConfig(b, { desk: { hotkey: 'Media_Play_Pause' } }), /media_play_pause/);
  assert.equal(readVoiceConfig(b).desk.hotkey, 'numpad_multiply');
});

test('validateDeviceHeadset: enabled boolean, browser outputs only, null clears', () => {
  validateDeviceHeadset({ enabled: true, output: 'composer' });
  validateDeviceHeadset({ output: 'composer_send' });
  validateDeviceHeadset({ enabled: null, output: null });
  validateDeviceHeadset({});
  assert.throws(() => validateDeviceHeadset({ enabled: 'yes' }), /enabled must be true or false/);
  assert.throws(() => validateDeviceHeadset({ output: 'paste' }), /output must be one of: composer, composer_send/);
  assert.throws(() => validateDeviceHeadset({ stop: 'toggle' }), /unknown device headset setting: stop/);
});
