import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  resolveSttModel,
  readVoiceConfig,
  writeVoiceConfig,
  filePath,
} from '../scripts/core/voice-config.js';

const EN_MODEL = 'parakeet-unified-en-0.6b';
const MULTI_MODEL = 'nemotron-3.5-asr-streaming-0.6b';

function tmpConfig() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'voice-'));
}

test('resolveSttModel maps English locales to the English model', () => {
  assert.equal(resolveSttModel('en'), EN_MODEL);
  assert.equal(resolveSttModel('en-US'), EN_MODEL);
  assert.equal(resolveSttModel('EN'), EN_MODEL);
  assert.equal(resolveSttModel('en-GB'), EN_MODEL);
});

test('resolveSttModel maps non-English locales to the multilingual model', () => {
  assert.equal(resolveSttModel('es-ES'), MULTI_MODEL);
  assert.equal(resolveSttModel('fr-FR'), MULTI_MODEL);
  assert.equal(resolveSttModel('de'), MULTI_MODEL);
});

test('resolveSttModel treats empty/undefined language as English (default)', () => {
  assert.equal(resolveSttModel(''), EN_MODEL);
  assert.equal(resolveSttModel(undefined), EN_MODEL);
  assert.equal(resolveSttModel(null), EN_MODEL);
});

test('readVoiceConfig defaults to auto (detect the spoken language, multilingual model) when no file exists', () => {
  const dir = tmpConfig();
  const cfg = readVoiceConfig(dir);
  assert.equal(cfg.language, 'auto');
  assert.equal(resolveSttModel(cfg.language), MULTI_MODEL);
  // Phase 2: the config carries every voice setting, not just the language.
  // Full default shape is asserted in voice-config-full.test.js.
  for (const section of ['input', 'wake', 'endpoint', 'output']) {
    assert.equal(typeof cfg[section], 'object', `${section} section is present`);
  }
});

test('writeVoiceConfig persists and readVoiceConfig round-trips it', () => {
  const dir = tmpConfig();
  const saved = writeVoiceConfig(dir, { language: 'es-ES' });
  assert.equal(saved.language, 'es-ES');
  assert.equal(readVoiceConfig(dir).language, 'es-ES');
  // and it is really on disk at CONFIG/voice.json
  const raw = JSON.parse(fs.readFileSync(filePath(dir), 'utf8'));
  assert.equal(raw.language, 'es-ES');
});

/**
 * THE WAKE AGENT'S OWN END-OF-TURN MODE (2026-08-28).
 *
 * `wake.endpoint` split from `endpoint.mode` because the two surfaces do not
 * have the same way out of an open turn: at the mic button you can click stop,
 * while a woken turn holds the wake detector OFF for its whole length, so under
 * `endword` a missed phrase leaves the agent deaf until the ceiling -- and the
 * ceiling close is a watchdog close, which delivers nothing. Twenty such turns
 * in the owner's voice trace, each at exactly 300.0 s.
 *
 * ABSENCE MUST MEAN 'vad', not "inherit endpoint.mode": every voice.json stored
 * before today has no such key and is precisely the set with the bug, so an
 * inheriting default would ship a field that fixes nothing.
 */
test('wake.endpoint defaults to vad and is independent of endpoint.mode', () => {
  const dir = tmpConfig();
  assert.equal(readVoiceConfig(dir).wake.endpoint, 'vad', 'the shipped default');

  // A stored file that predates the field: the composer is on endword and the
  // wake agent must NOT inherit it.
  fs.writeFileSync(filePath(dir), JSON.stringify({ endpoint: { mode: 'endword' } }));
  const legacy = readVoiceConfig(dir);
  assert.equal(legacy.endpoint.mode, 'endword');
  assert.equal(legacy.wake.endpoint, 'vad', 'absence is vad, never inherit');

  // And it is genuinely settable, so the control in front of it is not a lie.
  const saved = writeVoiceConfig(dir, { wake: { endpoint: 'smartturn' } });
  assert.equal(saved.wake.endpoint, 'smartturn');
  assert.equal(saved.endpoint.mode, 'endword', 'the composer is left alone');
});

test('wake.endpoint refuses a mode the capture reducer cannot run', () => {
  const dir = tmpConfig();
  assert.throws(
    () => writeVoiceConfig(dir, { wake: { endpoint: 'whenever' } }),
    /must be one of/,
  );
});

test('writeVoiceConfig fails fast on a blank / non-string language', () => {
  const dir = tmpConfig();
  assert.throws(() => writeVoiceConfig(dir, { language: '' }), /non-empty string/);
  assert.throws(() => writeVoiceConfig(dir, { language: '   ' }), /non-empty string/);
  assert.throws(() => writeVoiceConfig(dir, { language: 42 }), /non-empty string/);
  // CONTRACT CHANGE (Phase 2): writes MERGE, so an empty patch is a valid no-op
  // rather than an error -- a settings UI saves one field at a time and must not
  // be forced to resend the language with every unrelated change.
  assert.doesNotThrow(() => writeVoiceConfig(dir, {}));
  assert.equal(readVoiceConfig(dir).language, 'auto', 'a no-op patch leaves a sane default');
});

test('wake.engine defaults to sherpa, is settable, and refuses an unknown engine', () => {
  const dir = tmpConfig();
  assert.equal(readVoiceConfig(dir).wake.engine, 'sherpa', 'the shipped default');
  assert.equal(writeVoiceConfig(dir, { wake: { engine: 'openwakeword' } }).wake.engine, 'openwakeword');
  assert.throws(() => writeVoiceConfig(dir, { wake: { engine: 'porcupine' } }), /engine must be one of/);
});

test('wake.phrases defaults to ["hey jarvis"] and stores trimmed, lower-cased, single-spaced', () => {
  const dir = tmpConfig();
  assert.deepEqual(readVoiceConfig(dir).wake.phrases, ['hey jarvis']);
  const saved = writeVoiceConfig(dir, { wake: { phrases: ["  Hey   PHOENIX ", "O'Brien"] } });
  assert.deepEqual(saved.wake.phrases, ['hey phoenix', "o'brien"]);
});

test('wake.phrases refuses bad shapes, naming the field and the offending value', () => {
  const dir = tmpConfig();
  const bad = [
    [[], /wake\.phrases/],
    ['hey jarvis', /wake\.phrases/],
    [[42], /wake\.phrases.*42/],
    [['   '], /wake\.phrases/],
    [['hey j4rvis'], /wake\.phrases.*hey j4rvis/],
    [['a'.repeat(41)], /wake\.phrases/],
    [Array.from({ length: 11 }, (_, i) => 'word'.concat(' ', 'x'.repeat(1)).replace('x', 'abcdefghijk'[i])), /wake\.phrases/],
  ];
  for (const [value, re] of bad) {
    assert.throws(() => writeVoiceConfig(dir, { wake: { phrases: value } }), re, JSON.stringify(value));
  }
  assert.deepEqual(readVoiceConfig(dir).wake.phrases, ['hey jarvis'], 'nothing was stored');
});

// --- wake.words: rebindable wake words ---------------------------------------
// docs/plans/2026-10-25-rebindable-wake-words.md, "Contracts -> Config".

import { VOICE_DEFAULTS, cueLineError } from '../scripts/core/voice-config.js';
import { DEFAULT_WAKE_WORDS, wakePhrasesOf } from '../scripts/core/voice-wake-set.js';

const WW_WORK = { phrase: 'agent work', workspaceId: 'fw-work' };
const multiWith = (agents = [WW_WORK]) => ({ routing: { mode: 'multi', agents } });

test('wake.words defaults to jarvis as the one general word, and absence reads as it', () => {
  assert.strictEqual(VOICE_DEFAULTS.wake.words, DEFAULT_WAKE_WORDS);
  const dir = tmpConfig();
  assert.deepEqual(readVoiceConfig(dir).wake.words, { hey_jarvis: 'general' });
  // A stored wake section from before the field reads the default too.
  fs.writeFileSync(filePath(dir), JSON.stringify({ language: 'en-US', wake: { engine: 'openwakeword' } }));
  assert.deepEqual(readVoiceConfig(dir).wake.words, { hey_jarvis: 'general' });
});

test('a config with no wake.words keeps today\'s refusal list exactly', () => {
  const dir = tmpConfig();
  assert.deepEqual(wakePhrasesOf(readVoiceConfig(dir)), ['hey jarvis', 'jarvis']);
});

test('wake.words merges PER KEY over stored, and null deletes a key', () => {
  const dir = tmpConfig();
  writeVoiceConfig(dir, { wake: { words: { hey_phoenix: 'general' } } });
  assert.deepEqual(readVoiceConfig(dir).wake.words, { hey_jarvis: 'general', hey_phoenix: 'general' });
  writeVoiceConfig(dir, { wake: { words: { hey_jarvis: null } } });
  assert.deepEqual(readVoiceConfig(dir).wake.words, { hey_phoenix: 'general' });
  const stored = JSON.parse(fs.readFileSync(filePath(dir), 'utf8'));
  assert.ok(!('hey_jarvis' in stored.wake.words), 'a deleted word is gone, not stored as null');
  // Another wake field's save does not disturb the words.
  writeVoiceConfig(dir, { wake: { threshold: 0.6 } });
  assert.deepEqual(readVoiceConfig(dir).wake.words, { hey_phoenix: 'general' });
});

test('wake.words refuses every shape that is not id -> general | null | { workspaceId }', () => {
  const dir = tmpConfig();
  for (const words of [['hey_jarvis'], 'general', null]) {
    assert.throws(() => writeVoiceConfig(dir, { wake: { words } }), /words/, JSON.stringify(words));
  }
  for (const words of [
    { 'Hey-Jarvis': 'general' },
    { hey_jarvis: 'loud' },
    { hey_jarvis: true },
    { hey_jarvis: { workspaceId: '' } },
    { hey_jarvis: { workspaceId: 'main-chat', extra: 1 } },
  ]) {
    assert.throws(() => writeVoiceConfig(dir, { wake: { words } }), /wake\.words/, JSON.stringify(words));
  }
  assert.deepEqual(readVoiceConfig(dir).wake.words, { hey_jarvis: 'general' }, 'nothing was stored');
});

test('under openwakeword at least one word must stay general', () => {
  const dir = tmpConfig();
  writeVoiceConfig(dir, { wake: { engine: 'openwakeword' } });
  assert.throws(() => writeVoiceConfig(dir, { wake: { words: { hey_jarvis: null } } }), /general/);
  // ...and switching TO openwakeword with no general word is the same refusal.
  const dir2 = tmpConfig();
  writeVoiceConfig(dir2, { wake: { words: { hey_jarvis: null } } });
  assert.throws(() => writeVoiceConfig(dir2, { wake: { engine: 'openwakeword' } }), /general/);
});

test('a bound word needs routing.mode multi, naming the word', () => {
  const dir = tmpConfig();
  assert.throws(
    () => writeVoiceConfig(dir, { wake: { words: { hey_phoenix: { workspaceId: 'main-chat' } } } }),
    /hey_phoenix[\s\S]*multi/,
  );
  writeVoiceConfig(dir, { ...multiWith(), wake: { words: { hey_phoenix: { workspaceId: 'main-chat' } } } });
  assert.throws(() => writeVoiceConfig(dir, { routing: { mode: 'single' } }), /hey_phoenix/);
});

test('a bound workspaceId must be main-chat or a ROUTE row\'s workspace', () => {
  const dir = tmpConfig();
  writeVoiceConfig(dir, multiWith([WW_WORK, { phrase: 'switch to church', workspaceId: 'fw-church', action: 'view' }]));
  assert.throws(
    () => writeVoiceConfig(dir, { wake: { words: { hey_phoenix: { workspaceId: 'fw-church' } } } }),
    /hey_phoenix[\s\S]*fw-church/,
  );
  writeVoiceConfig(dir, { wake: { words: { hey_phoenix: { workspaceId: 'fw-work' } } } });
  assert.deepEqual(readVoiceConfig(dir).wake.words.hey_phoenix, { workspaceId: 'fw-work' });
});

test('a word may be bound to the manager sentinel with no roster row', () => {
  const dir = tmpConfig();
  writeVoiceConfig(dir, { ...multiWith(), wake: { words: { hey_phoenix: { workspaceId: 'manager' } } } });
  assert.deepEqual(readVoiceConfig(dir).wake.words.hey_phoenix, { workspaceId: 'manager' });
});

test('deleting the last route row for a bound workspace is refused', () => {
  const dir = tmpConfig();
  writeVoiceConfig(dir, { ...multiWith([WW_WORK, { phrase: 'agent home', workspaceId: 'fw-home' }]),
    wake: { words: { hey_phoenix: { workspaceId: 'fw-work' } } } });
  assert.throws(
    () => writeVoiceConfig(dir, { routing: { agents: [{ phrase: 'agent home', workspaceId: 'fw-home' }] } }),
    /hey_phoenix/,
  );
});

test('the self-wake refusal follows the CONFIGURED words', () => {
  const dir = tmpConfig();
  writeVoiceConfig(dir, { wake: { engine: 'openwakeword', words: { hey_phoenix: 'general', hey_jarvis: null } } });
  // hey phoenix is loaded: a call phrase or a cue saying it would wake the app.
  assert.throws(
    () => writeVoiceConfig(dir, { routing: { mode: 'multi', agents: [{ phrase: 'hey phoenix notes', action: 'dictate' }] } }),
    /wake phrase "hey phoenix"/,
  );
  assert.throws(
    () => writeVoiceConfig(dir, { ...multiWith(), routing: { mode: 'multi', agents: [WW_WORK], cues: { sent: ['Hey Phoenix has it.'] } } }),
    /sent cue: .*hey phoenix/,
  );
  // jarvis is OFF under openwakeword, so saying it can no longer wake anything.
  writeVoiceConfig(dir, { routing: { mode: 'multi', agents: [WW_WORK, { phrase: 'jarvis notes', action: 'dictate' }] } });
  assert.equal(cueLineError('Jarvis has it.', wakePhrasesOf(readVoiceConfig(dir))), null);
});

test('turning a word ON is refused when a stored cue already says it', () => {
  const dir = tmpConfig();
  writeVoiceConfig(dir, { routing: { mode: 'multi', agents: [WW_WORK], cues: { sent: ['Hey Phoenix has it.'] } } });
  assert.throws(
    () => writeVoiceConfig(dir, { wake: { engine: 'openwakeword', words: { hey_phoenix: 'general' } } }),
    /sent cue: .*hey phoenix/,
  );
});
