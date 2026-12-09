import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveWorkspaceDir } from '../scripts/core/workspace-registry.js';
import { parseTaskSummary, buildPromptContent } from '../scripts/core/parse-task.js';

function setup(workspaces) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wsreg-'));
  const configDir = path.join(root, 'CONFIG');
  fs.mkdirSync(configDir);
  fs.writeFileSync(path.join(configDir, 'workspaces.json'), JSON.stringify({ workspaces }));
  return { root, configDir };
}

test('a registered workspace id resolves to its existing directory', async () => {
  const { root, configDir } = setup({});
  const proj = path.join(root, 'proj');
  fs.mkdirSync(proj);
  fs.writeFileSync(path.join(configDir, 'workspaces.json'),
    JSON.stringify({ workspaces: { 'fw-a': { id: 'fw-a', directory: proj.split(path.sep).join('/') } } }));
  assert.strictEqual(await resolveWorkspaceDir(configDir, 'fw-a'), path.resolve(proj));
});

test('an unknown id throws, naming the id', async () => {
  const { configDir } = setup({});
  await assert.rejects(resolveWorkspaceDir(configDir, 'fw-nope'), /fw-nope/);
});

test('a registered id whose folder is gone throws, naming the folder', async () => {
  const { root, configDir } = setup({});
  const gone = path.join(root, 'missing').split(path.sep).join('/');
  fs.writeFileSync(path.join(configDir, 'workspaces.json'),
    JSON.stringify({ workspaces: { 'fw-b': { id: 'fw-b', directory: gone } } }));
  await assert.rejects(resolveWorkspaceDir(configDir, 'fw-b'), /missing/);
});

test('a missing registry file throws instead of reading as empty', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wsreg-'));
  await assert.rejects(resolveWorkspaceDir(path.join(root, 'CONFIG'), 'fw-a'), /workspaces\.json/);
});

test('an empty or non-string id throws', async () => {
  const { configDir } = setup({});
  await assert.rejects(resolveWorkspaceDir(configDir, ''), /workspace id/i);
  await assert.rejects(resolveWorkspaceDir(configDir, null), /workspace id/i);
});

test('parseTaskSummary reads the Workspace field; absent means undefined', () => {
  assert.strictEqual(parseTaskSummary('t.md', 'Status: Pending\nWorkspace: fw-a\n\n# T\n').workspace, 'fw-a');
  assert.strictEqual(parseTaskSummary('t.md', 'Status: Pending\n\n# T\n').workspace, undefined);
});

test('buildPromptContent writes the Workspace line and it parses back', () => {
  const out = buildPromptContent({ id: 'p1', workspace: 'fw-a' }, 'Title', 'Body text');
  assert.match(out, /^Workspace: fw-a$/m);
  assert.strictEqual(parseTaskSummary('p.md', out).workspace, 'fw-a');
  assert.doesNotMatch(buildPromptContent({ id: 'p1' }, 'Title', 'Body'), /^Workspace:/m);
});

test('parseHeaderField reads only the header block, after an optional title line', async () => {
  const { parseHeaderField } = await import('../scripts/core/parse-task.js');
  assert.strictEqual(parseHeaderField('# Task: x\nStatus: Pending\nWorkspace: fw-a\n\nbody', 'Workspace'), 'fw-a');
  assert.strictEqual(parseHeaderField('Status: Pending\n\nbody\nWorkspace: fw-a\n', 'Workspace'), null);
  assert.strictEqual(parseHeaderField('Status: Pending\nType: prompt\n\n# Title\n\nWorkspace: fw-a\n', 'Workspace'), null);
});
