import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { refreshAppMap } from '../scripts/dashboard/server/lib/app-map-refresh.js';
import { ensureWorkspace } from '../scripts/core/ensure-workspace.js';

/**
 * Boot-time APP-MAP regeneration (docs/plans/2026-11-04-gm-workspaces-terminals.md, phase 3):
 * the REAL generator runs as a child against a throwaway data root -- never the live one,
 * which EXSECAI_DATA_DIR names on this machine.
 */

test('writes MEMORY/APP-MAP.md for the given data root and resolves ok', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'app-map-refresh-'));
  ensureWorkspace(root);
  const logs = [];
  const r = await refreshAppMap({ dataRoot: root, log: { info: (m) => logs.push(['info', m]), error: (m) => logs.push(['error', m]) } });
  assert.equal(r.ok, true, JSON.stringify(logs));
  const map = fs.readFileSync(path.join(root, 'MEMORY', 'APP-MAP.md'), 'utf8');
  assert.match(map, /App Map \(generated/);
  assert.ok(logs.some(([k, m]) => k === 'info' && /APP-MAP/.test(m)), JSON.stringify(logs));
  fs.rmSync(root, { recursive: true, force: true });
});

test('a failing generator is logged loudly with its stderr and never throws', async () => {
  const missing = path.join(os.tmpdir(), 'app-map-refresh-no-such-root-xyz');
  const logs = [];
  const r = await refreshAppMap({ dataRoot: missing, log: { info: (m) => logs.push(['info', m]), error: (m) => logs.push(['error', m]) } });
  assert.equal(r.ok, false);
  const err = logs.find(([k]) => k === 'error');
  assert.ok(err, JSON.stringify(logs));
  assert.match(err[1], /APP-MAP/);
  assert.match(err[1], /exit/);
});
