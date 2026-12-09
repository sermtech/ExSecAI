/**
 * TDD tests for Fix 1: editor_command validation in PUT /api/settings.
 *
 * editor_command was an unvalidated key -- any value (including shell-chaining
 * payloads like "code & calc.exe") was persisted verbatim via Object.assign.
 * The fix adds editor_command to FIELD_VALIDATORS with a metachar-reject rule
 * using the same METACHAR_RE already used in the open-in-editor route.
 *
 * Tests run RED until the validator is added to settings.js.
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';

const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-test-'));
const { default: settingsRouter } = await import('../scripts/dashboard/server/routes/system/settings.js');

const app = express();
app.use(express.json());
app.use('/api/settings', settingsRouter(configDir));

let server;
let base;

before(() => {
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/settings`;
});

after(() => {
  server.close();
  try { fs.rmSync(configDir, { recursive: true }); } catch { /* ignore */ }
});

function put(body) {
  return fetch(base, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

// --- Exploit test (most important - was RCE vector) ---

test('PUT /api/settings with editor_command containing & is rejected with 400', async () => {
  const res = await put({ editor_command: 'code & calc.exe' });
  assert.equal(res.status, 400, 'shell-chaining editor_command must be rejected');
  const json = await res.json();
  assert.ok(json.error, 'response must include an error field');
  // Confirm the poisoned value was NOT persisted to disk.
  const cfgFile = path.join(configDir, 'advanced-settings.json');
  if (fs.existsSync(cfgFile)) {
    const stored = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    assert.notEqual(stored.editor_command, 'code & calc.exe',
      'poisoned editor_command must never be persisted');
  }
});

test('PUT /api/settings with editor_command containing | is rejected with 400', async () => {
  const res = await put({ editor_command: 'code|evil' });
  assert.equal(res.status, 400);
  const json = await res.json();
  assert.ok(json.error);
});

test('PUT /api/settings with editor_command containing ^ is rejected with 400', async () => {
  const res = await put({ editor_command: 'x^y' });
  assert.equal(res.status, 400);
});

test('PUT /api/settings with editor_command containing < is rejected with 400', async () => {
  const res = await put({ editor_command: 'code < file' });
  assert.equal(res.status, 400);
});

test('PUT /api/settings with editor_command containing > is rejected with 400', async () => {
  const res = await put({ editor_command: 'code > file' });
  assert.equal(res.status, 400);
});

test('PUT /api/settings with editor_command containing double-quote is rejected with 400', async () => {
  const res = await put({ editor_command: '"code"' });
  assert.equal(res.status, 400);
});

test('PUT /api/settings with editor_command containing % is rejected with 400', async () => {
  const res = await put({ editor_command: '%COMSPEC%' });
  assert.equal(res.status, 400);
});

test('PUT /api/settings with non-string editor_command is rejected with 400', async () => {
  const res = await put({ editor_command: 42 });
  assert.equal(res.status, 400);
  const json = await res.json();
  assert.ok(json.error);
});

// --- Happy path: safe editor_command values must be accepted ---

test('PUT /api/settings with editor_command "code" is accepted (200)', async () => {
  const res = await put({ editor_command: 'code' });
  assert.equal(res.status, 200, '"code" is a safe editor_command and must be accepted');
  const json = await res.json();
  assert.equal(json.ok, true);
});

test('PUT /api/settings with editor_command "cursor" is accepted (200)', async () => {
  const res = await put({ editor_command: 'cursor' });
  assert.equal(res.status, 200);
});

test('PUT /api/settings with editor_command plain path is accepted (200)', async () => {
  // Plain path with no metachars -- safe even on Windows
  const res = await put({ editor_command: 'C:/Apps/code.cmd' });
  assert.equal(res.status, 200);
});

test('PUT /api/settings with null editor_command is accepted (clears override)', async () => {
  const res = await put({ editor_command: null });
  // null resets to default -- accepted (string_or_null type)
  assert.equal(res.status, 200);
});
