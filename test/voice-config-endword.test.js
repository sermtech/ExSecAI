/**
 * The `endword` end-of-turn mode's server-side config: the third value of
 * `endpoint.mode`, the phrases that end a turn, and the long-form ceiling.
 *
 * The ceiling is validated here rather than left as a comment because butler
 * shipped exactly this value with nothing reading it -- so its RANGE has to
 * exclude the conversational cap it kept being confused with.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  readVoiceConfig,
  writeVoiceConfig,
  VOICE_DEFAULTS,
  ENDPOINT_MODES,
} from '../scripts/core/voice-config.js';

function tmpConfig() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'voice-endword-'));
}

test('endword is a selectable endpoint mode', () => {
  assert.deepEqual([...ENDPOINT_MODES], ['vad', 'smartturn', 'endword']);
  const dir = tmpConfig();
  const saved = writeVoiceConfig(dir, { endpoint: { mode: 'endword' } });
  assert.equal(saved.endpoint.mode, 'endword');
  assert.equal(readVoiceConfig(dir).endpoint.mode, 'endword');
});

test('the default phrases are butler\'s four plus the owner\'s own phrasing', () => {
  // Deliberately awkward: a natural phrase ("done", "okay") submits your
  // half-finished thought the first time you say it in passing, which defeats
  // the whole mode.
  //
  // 'okay send it' is listed SEPARATELY even though 'send it' already fires on
  // it. Longest-first ordering then strips the whole phrase; without it the
  // agent reads a trailing 'okay' as part of the instruction -- measured, not
  // assumed: stripEndPhrase('okay send it') returned 'okay' before this entry.
  const expected = ['over to you', 'okay send it', 'send it', 'go ahead', 'over'];
  assert.deepEqual([...VOICE_DEFAULTS.endpoint.phrases], expected);
  assert.deepEqual([...readVoiceConfig(tmpConfig()).endpoint.phrases], expected);
});

test('the phrases are user-editable and round-trip', () => {
  const dir = tmpConfig();
  const saved = writeVoiceConfig(dir, { endpoint: { phrases: ['thats all', 'take it'] } });
  assert.deepEqual(saved.endpoint.phrases, ['thats all', 'take it']);
  assert.deepEqual(readVoiceConfig(dir).endpoint.phrases, ['thats all', 'take it']);
});

test('a phrase list that could never end a turn is refused, not stored', () => {
  const dir = tmpConfig();
  // Empty matches NOTHING, so the ceiling would become the only way to send.
  assert.throws(() => writeVoiceConfig(dir, { endpoint: { phrases: [] } }), /phrases/i);
  assert.throws(() => writeVoiceConfig(dir, { endpoint: { phrases: ['ok', ''] } }), /phrases/i);
  assert.throws(() => writeVoiceConfig(dir, { endpoint: { phrases: ['ok', '   '] } }), /phrases/i);
  assert.throws(() => writeVoiceConfig(dir, { endpoint: { phrases: ['ok', 7] } }), /phrases/i);
  assert.throws(() => writeVoiceConfig(dir, { endpoint: { phrases: 'send it' } }), /phrases/i);
});

test('the long-form ceiling defaults to five minutes and is validated', () => {
  const dir = tmpConfig();
  assert.equal(VOICE_DEFAULTS.endpoint.maxTurnMs, 300000);
  assert.equal(readVoiceConfig(dir).endpoint.maxTurnMs, 300000);
  assert.equal(writeVoiceConfig(dir, { endpoint: { maxTurnMs: 600000 } }).endpoint.maxTurnMs, 600000);
  assert.throws(() => writeVoiceConfig(dir, { endpoint: { maxTurnMs: 5000 } }), /maxTurnMs/i);
  assert.throws(() => writeVoiceConfig(dir, { endpoint: { maxTurnMs: 'long' } }), /maxTurnMs/i);
});

test('the ceiling cannot be confused with the conversational hard cap', () => {
  // maxWaitMs tops out at 30 s and is measured against SILENCE, which endword
  // ignores entirely. If the ceiling could be set that low the mode would be
  // back to cutting long-form turns off mid-thought.
  const dir = tmpConfig();
  assert.throws(() => writeVoiceConfig(dir, { endpoint: { maxTurnMs: 30000 } }), /maxTurnMs/i);
  assert.ok(VOICE_DEFAULTS.endpoint.maxTurnMs > 30000);
});

test('saving one endpoint field leaves the phrases and the ceiling alone', () => {
  const dir = tmpConfig();
  writeVoiceConfig(dir, { endpoint: { phrases: ['take it'], maxTurnMs: 120000 } });
  writeVoiceConfig(dir, { endpoint: { mode: 'endword' } });
  const cfg = readVoiceConfig(dir);
  assert.deepEqual(cfg.endpoint.phrases, ['take it']);
  assert.equal(cfg.endpoint.maxTurnMs, 120000);
});
