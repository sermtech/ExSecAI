/**
 * Tests for the `app_index` SHARED AGENT TOOL wrapper in shared-agent-tools.js.
 *
 * app-index.test.js proves the query functions. This file proves the thing an
 * agent actually touches: that the tool is PRESENT in the shared set (so chat,
 * supervisor tasks and the claude-code MCP lane all receive it), that its three
 * levels render, and that a truncated listing says it is truncated -- an agent
 * that believes it saw every task stops looking, which is the exact failure the
 * tool exists to prevent.
 *
 * Seeds a throwaway root under the OS temp dir. NEVER the live D:\ExSecAI-Data
 * root -- see the hard safety rule in the root AGENTS.md.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createSharedAgentTools } from '../scripts/supervisor/shared-agent-tools.js';

function seedRoot({ taskCount = 3 } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'app-index-tool-'));
  fs.mkdirSync(path.join(root, 'TASKS'), { recursive: true });
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify({}));
  for (let i = 0; i < taskCount; i++) {
    fs.writeFileSync(path.join(root, 'TASKS', `task-${i}.md`), [
      'Status: Pending',
      'Priority: Medium',
      '',
      `# Task Number ${i}`,
      '',
      'Body.',
      '',
    ].join('\n'));
  }
  return root;
}

function appIndexOf(root) {
  const tools = createSharedAgentTools(root, { logFn: () => {} });
  const tool = tools.find(t => t.name === 'app_index');
  assert.ok(tool, 'app_index must be in the shared agent tool set');
  return tool;
}

function textOf(result) {
  return result.content.map(c => c.text).join('\n');
}

test('app_index is present in the shared tool set for every lane', () => {
  const root = seedRoot();
  const tools = createSharedAgentTools(root, { logFn: () => {} });
  const names = tools.map(t => t.name);
  assert.ok(names.includes('app_index'), `app_index missing from: ${names.join(', ')}`);
});

test('level 0: no arguments returns a census naming every kind, and stays small', async () => {
  const root = seedRoot();
  const out = textOf(await appIndexOf(root).execute('id', {}));
  for (const kind of ['task', 'prompt', 'agent', 'workspace', 'thread', 'ralph', 'automation', 'workflow', 'council', 'chat']) {
    assert.ok(out.includes(`${kind}:`), `census must name the "${kind}" kind, got:\n${out}`);
  }
  assert.ok(out.length < 600, `census must stay tiny, got ${out.length} chars`);
});

test('level 1: a kind lists its entries with the true total', async () => {
  const root = seedRoot({ taskCount: 3 });
  const out = textOf(await appIndexOf(root).execute('id', { kind: 'task' }));
  assert.match(out, /3 task\(s\)/);
  assert.ok(out.includes('Task Number 0'), `expected a task name in:\n${out}`);
});

test('a truncated listing says so rather than reading as complete', async () => {
  const root = seedRoot({ taskCount: 5 });
  const out = textOf(await appIndexOf(root).execute('id', { kind: 'task', limit: 2 }));
  assert.match(out, /Showing 2 of 5/, `a capped list must announce the cap, got:\n${out}`);
});

test('a complete listing does NOT claim to be truncated', async () => {
  const root = seedRoot({ taskCount: 2 });
  const out = textOf(await appIndexOf(root).execute('id', { kind: 'task', limit: 40 }));
  assert.ok(!/Showing \d+ of/.test(out), `a complete list must not print a cap notice, got:\n${out}`);
});

test('query filters the listing', async () => {
  const root = seedRoot({ taskCount: 3 });
  const out = textOf(await appIndexOf(root).execute('id', { kind: 'task', query: 'Number 1' }));
  assert.ok(out.includes('Task Number 1'), `expected the matching task in:\n${out}`);
  assert.ok(!out.includes('Task Number 2'), `expected non-matching tasks filtered out of:\n${out}`);
});

test('an unknown kind answers with the valid kinds, never a bare error', async () => {
  const root = seedRoot();
  const out = textOf(await appIndexOf(root).execute('id', { kind: 'nonsense' }));
  assert.match(out, /Valid kinds:/);
  assert.ok(out.includes('workspace'), 'the valid-kind list must be spelled out');
});

test('an empty kind reports emptiness plainly', async () => {
  const root = seedRoot();
  const out = textOf(await appIndexOf(root).execute('id', { kind: 'council' }));
  assert.match(out, /No council entries/);
});

test('level 2: kind + id returns the full record including its path', async () => {
  const root = seedRoot({ taskCount: 2 });
  const listed = await appIndexOf(root).execute('id', { kind: 'task' });
  const firstId = listed.details && listed.details.total > 0
    ? textOf(listed).split('\n').find(l => l.startsWith('- ')).slice(2).split(' ')[0]
    : null;
  assert.ok(firstId, 'could not parse an id out of the listing');

  const out = textOf(await appIndexOf(root).execute('id', { kind: 'task', id: firstId }));
  assert.ok(out.includes('"path"'), `the record must carry its on-disk path, got:\n${out}`);
});

test('an unknown id points back at the listing instead of failing silently', async () => {
  const root = seedRoot();
  const out = textOf(await appIndexOf(root).execute('id', { kind: 'task', id: 'no-such-id' }));
  assert.match(out, /No task with id/);
  assert.match(out, /list what exists/);
});
