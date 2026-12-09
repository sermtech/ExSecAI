// Live Assist builds its agent text through the ONE role renderer (core/agent-role.js
// renderAgentRoleBlock): role, MEMORY.md block and skills block, like chats and tasks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { loadAgentDescription } from '../scripts/dashboard/server/ws/live-assist-handler.js';
import { writePack } from './helpers/agent-pack-fixture.js';

test('loadAgentDescription returns the role block with the memory block and the skills block', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'la-role-'));
  writePack(path.join(root, 'AGENTS'), 'live-assistant', { persona: 'LIVE-PERSONA' });
  const text = loadAgentDescription(root, 'live-assistant');
  assert.match(text, /--- Your agent role \(AGENTS\/live-assistant\/agent\.md\) ---/);
  assert.match(text, /LIVE-PERSONA/);
  assert.match(text, /--- Your memory \(AGENTS\/live-assistant\/MEMORY\.md\) ---/);
  assert.match(text, /propose_skill/);
  fs.rmSync(root, { recursive: true, force: true });
});
