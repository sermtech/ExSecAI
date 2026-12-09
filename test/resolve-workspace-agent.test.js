// ATDD: Space generation follows the workspace's LIVE agent backend/model (the
// Pi | Claude Code toggle in the Agent tab), read from the agent-store. The
// current selection is the newest agent chat; fall back to the workspace config
// default when the Agent tab was never opened. Target:
// scripts/dashboard/server/lib/resolve-workspace-agent.js (does not exist yet).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAgentChat } from '../scripts/dashboard/server/lib/agent-store.js';
import { resolveWorkspaceAgent } from '../scripts/dashboard/server/lib/resolve-workspace-agent.js';

const tmpWs = () => fs.mkdtempSync(path.join(os.tmpdir(), 'resolve-agent-'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('falls back to the workspace config when no agent chat exists', () => {
  const r = resolveWorkspaceAgent(tmpWs(), { agent: 'pi', model: 'ws-model' });
  assert.deepEqual(r, { agent: 'pi', model: 'ws-model' });
});

test('falls back to nulls when no chat and no config', () => {
  assert.deepEqual(resolveWorkspaceAgent(tmpWs(), {}), { agent: null, model: null });
});

test('uses the current agent chat backend + model over the config default', () => {
  const ws = tmpWs();
  createAgentChat(ws, { backend: 'claude-code', model: 'claude-sonnet-5' });
  const r = resolveWorkspaceAgent(ws, { agent: 'pi', model: 'ws-model' });
  assert.equal(r.agent, 'claude-code');
  assert.equal(r.model, 'claude-sonnet-5');
});

test('the NEWEST agent chat wins (reflects the latest Agent-tab toggle)', async () => {
  const ws = tmpWs();
  createAgentChat(ws, { backend: 'pi', model: null });
  await wait(5);
  createAgentChat(ws, { backend: 'claude-code', model: 'opus' });
  const r = resolveWorkspaceAgent(ws, { agent: 'pi', model: null });
  assert.equal(r.agent, 'claude-code');
  assert.equal(r.model, 'opus');
});
