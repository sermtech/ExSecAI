/**
 * Desk dictation hotkey table + the voice.json `desk` section that stores it.
 * docs/plans/2026-10-16-desk-dictation.md.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { parseHotkey, HOTKEY_KEYS, DEFAULT_DESK_HOTKEY, DEFAULT_DESK_CHAT_HOTKEY, HEADSET_HOTKEY } from '../scripts/core/desk-hotkeys.js';
import { readVoiceConfig, writeVoiceConfig } from '../scripts/core/voice-config.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'desk-hotkeys-'));

test('the default chord is numpad * alone, VK 0x6A, no modifiers', () => {
  const h = parseHotkey(DEFAULT_DESK_HOTKEY);
  assert.deepEqual([h.canonical, h.vk, h.mods, h.label], ['numpad_multiply', 0x6a, 0, 'Numpad *']);
});

test('the default chat chord is Ctrl + the same numpad * key, stored canonical', () => {
  const h = parseHotkey(DEFAULT_DESK_CHAT_HOTKEY);
  assert.deepEqual([h.canonical, h.vk, h.mods], [DEFAULT_DESK_CHAT_HOTKEY, 0x6a, 1]);
  assert.equal(DEFAULT_DESK_CHAT_HOTKEY, 'ctrl+numpad_multiply');
});

test('a chord is canonicalised: case, spaces and modifier order', () => {
  const h = parseHotkey(' Shift + CTRL+space ');
  assert.equal(h.canonical, 'ctrl+shift+space');
  assert.equal(h.mods, 1 | 4);
  assert.equal(h.vk, 0x20);
  assert.equal(h.label, 'Ctrl+Shift+Space');
});

test('a key that is not bare-safe is refused alone and accepted with a modifier', () => {
  assert.throws(() => parseHotkey('space'), /needs a modifier/);
  assert.throws(() => parseHotkey('numpad5'), /needs a modifier/);
  assert.equal(parseHotkey('alt+numpad5').mods, 2);
});

test('every bare-safe key is accepted alone', () => {
  const safe = HOTKEY_KEYS.filter((k) => k.bareSafe).map((k) => k.name);
  assert.deepEqual(safe.slice(0, 4), ['numpad_multiply', 'numpad_divide', 'pause', 'scroll_lock']);
  for (const name of safe) assert.equal(parseHotkey(name).mods, 0, name);
});

test('the headset middle button (Play/Pause, VK 0xB3) is bare-safe', () => {
  // RDP forwards the EarPods middle button as VK_MEDIA_PLAY_PAUSE (probe
  // 2026-10-21), and the headset binding takes it alone.
  const h = parseHotkey(HEADSET_HOTKEY);
  assert.deepEqual([h.canonical, h.vk, h.mods, h.label], ['media_play_pause', 0xb3, 0, 'Media Play/Pause']);
});

test('unknown keys, unknown or doubled modifiers, numpad_enter and empty are refused', () => {
  assert.throws(() => parseHotkey('ctrl+numpad_enter'), /not one of the bindable keys/);
  assert.throws(() => parseHotkey('hyper+f13'), /modifier "hyper"/);
  assert.throws(() => parseHotkey('ctrl+ctrl+a'), /twice/);
  assert.throws(() => parseHotkey('ctrl'), /not one of the bindable keys/);
  assert.throws(() => parseHotkey(''), /non-empty/);
  assert.throws(() => parseHotkey(42), /non-empty/);
});

test('VK codes are unique across the table (the hook matches on VK)', () => {
  const vks = HOTKEY_KEYS.map((k) => k.vk);
  assert.equal(new Set(vks).size, vks.length);
});

test('voice.json desk section: off by default, marimba, numpad *', () => {
  const cfg = readVoiceConfig(tmp());
  assert.deepEqual(cfg.desk, {
    enabled: false, hotkey: 'numpad_multiply', cues: 'marimba', prerollMs: 0, maxSeconds: 120,
    stop: 'hold', output: 'paste', headsetEnabled: false, headsetStop: 'toggle', headsetOutput: 'paste', silenceMs: 1500,
    chatEnabled: false, chatHotkey: 'ctrl+numpad_multiply', chatStop: 'hold', chatOutput: 'agent',
    chatTarget: 'general', chatConversation: 'continue',
  });
});

test('voice.json desk section: a save stores the CANONICAL chord and keeps the other fields', () => {
  const dir = tmp();
  writeVoiceConfig(dir, { desk: { enabled: true } });
  const cfg = writeVoiceConfig(dir, { desk: { hotkey: 'Ctrl + Space' } });
  assert.equal(cfg.desk.hotkey, 'ctrl+space');
  assert.equal(cfg.desk.enabled, true, 'a hotkey save does not reset enabled');
});

test('voice.json desk section: bad values are refused and nothing is written', () => {
  const dir = tmp();
  assert.throws(() => writeVoiceConfig(dir, { desk: { hotkey: 'f5' } }), /needs a modifier/);
  assert.throws(() => writeVoiceConfig(dir, { desk: { cues: 'gong' } }), /cues must be one of/);
  assert.throws(() => writeVoiceConfig(dir, { desk: { prerollMs: 5000 } }), /between 0 and 2000/);
  assert.throws(() => writeVoiceConfig(dir, { desk: { maxSeconds: 5 } }), /between 10 and 600/);
  assert.throws(() => writeVoiceConfig(dir, { desk: { enabled: 'yes' } }), /boolean/);
  assert.equal(readVoiceConfig(dir).desk.hotkey, 'numpad_multiply');
});
