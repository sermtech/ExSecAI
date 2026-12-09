/**
 * Desk CHAT (a third desk key, default Ctrl+Numpad *, whose transcript goes to
 * an agent): the voice.json `desk` fields that configure it and the chord
 * collisions they must refuse, on master's per-binding model (each binding has
 * its own stop + output). docs/plans/2026-10-21-desk-chat-hotkey.md. Temp dirs only.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  readVoiceConfig, writeVoiceConfig, parseDeskChatTarget, DESK_CHAT_CONVERSATIONS, DESK_OUTPUTS,
} from '../scripts/core/voice-config.js';
import { DEFAULT_DESK_CHAT_HOTKEY } from '../scripts/core/desk-hotkeys.js';
import { validateShortcuts } from '../scripts/core/desk-shortcuts.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'desk-chat-cfg-'));

test('defaults: off, Ctrl+Numpad *, hold, to the agent, the General chat, continue', () => {
  const { desk } = readVoiceConfig(tmp());
  assert.deepEqual(
    [desk.chatEnabled, desk.chatHotkey, desk.chatStop, desk.chatOutput, desk.chatTarget, desk.chatConversation],
    [false, DEFAULT_DESK_CHAT_HOTKEY, 'hold', 'agent', 'general', 'continue'],
  );
  assert.equal(DEFAULT_DESK_CHAT_HOTKEY, 'ctrl+numpad_multiply');
  assert.deepEqual(DESK_CHAT_CONVERSATIONS, ['continue', 'new']);
  assert.ok(DESK_OUTPUTS.includes('agent'));
});

test('the chat chord is stored canonical, and a save keeps the other desk fields', () => {
  const dir = tmp();
  writeVoiceConfig(dir, { desk: { chatEnabled: true, chatTarget: 'workspace:fw-abc', chatStop: 'silence' } });
  const cfg = writeVoiceConfig(dir, { desk: { chatHotkey: 'Alt + F13', chatConversation: 'new', chatOutput: 'paste' } });
  assert.equal(cfg.desk.chatHotkey, 'alt+f13');
  assert.equal(cfg.desk.chatEnabled, true);
  assert.equal(cfg.desk.chatTarget, 'workspace:fw-abc');
  assert.equal(cfg.desk.chatStop, 'silence');
  assert.equal(cfg.desk.chatConversation, 'new');
  assert.equal(cfg.desk.chatOutput, 'paste');
  assert.equal(cfg.desk.hotkey, 'numpad_multiply', 'the dictate binding is untouched');
});

test('every stop mode a key binding may use is open to the chat key, hold included', () => {
  const dir = tmp();
  for (const mode of ['hold', 'toggle', 'silence', 'endword', 'smartturn']) {
    assert.equal(writeVoiceConfig(dir, { desk: { chatStop: mode } }).desk.chatStop, mode);
  }
});

test('bad values are refused and nothing is written', () => {
  const dir = tmp();
  assert.throws(() => writeVoiceConfig(dir, { desk: { chatHotkey: 'space' } }), /needs a modifier/);
  assert.throws(() => writeVoiceConfig(dir, { desk: { chatEnabled: 'yes' } }), /boolean/);
  assert.throws(() => writeVoiceConfig(dir, { desk: { chatStop: 'forever' } }), /chatStop must be one of/);
  assert.throws(() => writeVoiceConfig(dir, { desk: { chatOutput: 'email' } }), /chatOutput must be one of/);
  assert.throws(() => writeVoiceConfig(dir, { desk: { chatConversation: 'sometimes' } }), /chatConversation must be one of/);
  assert.throws(() => writeVoiceConfig(dir, { desk: { chatTarget: 'nowhere' } }), /chatTarget/);
  assert.throws(() => writeVoiceConfig(dir, { desk: { chatTarget: 'workspace:' } }), /chatTarget/);
  assert.throws(() => writeVoiceConfig(dir, { desk: { chatTarget: 42 } }), /chatTarget/);
  assert.equal(fs.existsSync(path.join(dir, 'voice.json')), false);
});

test('dictation and chat may not share a chord while both are on', () => {
  const dir = tmp();
  assert.throws(
    () => writeVoiceConfig(dir, { desk: { enabled: true, chatEnabled: true, chatHotkey: 'numpad_multiply' } }),
    /already/,
  );
  // Either order: chat stored first, dictation turned on second.
  const b = tmp();
  writeVoiceConfig(b, { desk: { enabled: false, chatEnabled: true, chatHotkey: 'Numpad_Multiply' } });
  assert.throws(() => writeVoiceConfig(b, { desk: { enabled: true } }), /already/);
  assert.equal(readVoiceConfig(b).desk.enabled, false);
  // One side off: the stored chord is inert, so it is allowed.
  const cfg = writeVoiceConfig(dir, { desk: { enabled: false, chatEnabled: true, chatHotkey: 'numpad_multiply' } });
  assert.equal(cfg.desk.chatHotkey, 'numpad_multiply');
});

test('chat may not take the headset key while the headset is on', () => {
  const dir = tmp();
  writeVoiceConfig(dir, { desk: { chatEnabled: true, chatHotkey: 'media_play_pause' } }); // headset off: allowed
  assert.throws(() => writeVoiceConfig(dir, { desk: { headsetEnabled: true } }), /already/);
  assert.equal(readVoiceConfig(dir).desk.headsetEnabled, false);
  const b = tmp();
  writeVoiceConfig(b, { desk: { headsetEnabled: true } });
  assert.throws(() => writeVoiceConfig(b, { desk: { chatEnabled: true, chatHotkey: 'media_play_pause' } }), /already/);
  assert.equal(readVoiceConfig(b).desk.chatEnabled, false);
});

test('parseDeskChatTarget names the kind and the workspace id', () => {
  assert.deepEqual(parseDeskChatTarget('general'), { kind: 'general' });
  assert.deepEqual(parseDeskChatTarget('workspace:fw-1'), { kind: 'workspace', workspaceId: 'fw-1' });
  assert.throws(() => parseDeskChatTarget('chat:x'), /chatTarget/);
  assert.throws(() => parseDeskChatTarget('workspace:'), /chatTarget/);
  assert.throws(() => parseDeskChatTarget(undefined), /chatTarget/);
});

test('a desk shortcut may not reuse the chat chord', () => {
  const row = { label: 'Proj', path: 'E:/x', agent: 'pi', chord: 'ctrl+numpad_multiply' };
  assert.throws(
    () => validateShortcuts({ enabled: true, rows: [row] }, { chatHotkey: 'ctrl+numpad_multiply' }),
    /already talks to the agent/,
  );
  assert.equal(validateShortcuts({ enabled: true, rows: [row] }, {}).rows.length, 1);
});
