import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { resolveChatBackendModel } from '../scripts/dashboard/server/lib/chat-selection.js';

function rootWith(settings) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatsel-'));
  fs.mkdirSync(path.join(dir, 'CONFIG'), { recursive: true });
  if (settings) fs.writeFileSync(path.join(dir, 'CONFIG', 'advanced-settings.json'), JSON.stringify(settings));
  return dir;
}

test('defaults to Pi with no model when nothing is set', () => {
  assert.deepEqual(resolveChatBackendModel(rootWith(null)), { backend: 'pi', model: null });
});

test('Pi backend prefers chat_model_override over default_model', () => {
  const dir = rootWith({ chat_backend: 'pi', chat_model_override: 'openrouter/foo', default_model: 'anthropic/bar' });
  assert.deepEqual(resolveChatBackendModel(dir), { backend: 'pi', model: 'openrouter/foo' });
});

test('Pi backend falls back to default_model', () => {
  const dir = rootWith({ chat_backend: 'pi', default_model: 'anthropic/bar' });
  assert.deepEqual(resolveChatBackendModel(dir), { backend: 'pi', model: 'anthropic/bar' });
});

test('Claude backend uses chat_claude_model', () => {
  const dir = rootWith({ chat_backend: 'claude-code', chat_claude_model: 'claude-opus-4-8', claude_code_default_model: 'claude-sonnet-5' });
  assert.deepEqual(resolveChatBackendModel(dir), { backend: 'claude-code', model: 'claude-opus-4-8' });
});

test('Claude backend falls back to claude_code_default_model', () => {
  const dir = rootWith({ chat_backend: 'claude-code', claude_code_default_model: 'claude-sonnet-5' });
  assert.deepEqual(resolveChatBackendModel(dir), { backend: 'claude-code', model: 'claude-sonnet-5' });
});

test('an unknown chat_backend value is treated as Pi', () => {
  const dir = rootWith({ chat_backend: 'weird', default_model: 'anthropic/bar' });
  assert.deepEqual(resolveChatBackendModel(dir), { backend: 'pi', model: 'anthropic/bar' });
});

test('accepts injected settings without reading disk', () => {
  assert.deepEqual(
    resolveChatBackendModel('/nonexistent', { chat_backend: 'claude-code', chat_claude_model: 'x' }),
    { backend: 'claude-code', model: 'x' },
  );
});
