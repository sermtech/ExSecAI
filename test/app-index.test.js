/**
 * Tests for app-index.js -- the single definition site for "what app entities
 * exist and where". Seeds a throwaway root under the OS temp dir (never the
 * live D:\ExSecAI-Data root -- see the root AGENTS.md hard safety rule) with a
 * few tasks, prompts, agents, a workspace with a thread, a ralph loop and an
 * automation, then exercises all four exported functions against it.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { listKinds, listEntities, getEntity, buildAppMap } from '../scripts/supervisor/app-index.js';
import { createThread } from '../scripts/dashboard/server/lib/thread-store.js';
import { agentText, writePack } from './helpers/agent-pack-fixture.js';

const KIND_NAMES = ['task', 'prompt', 'agent', 'workspace', 'thread', 'ralph', 'automation', 'workflow', 'council', 'chat'];

function seedRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'app-index-'));
  fs.mkdirSync(path.join(root, 'TASKS', 'GENERAL'), { recursive: true });
  fs.mkdirSync(path.join(root, 'TASKS', 'PROMPTS'), { recursive: true });
  fs.mkdirSync(path.join(root, 'AGENTS'), { recursive: true });
  fs.mkdirSync(path.join(root, 'CONFIG'), { recursive: true });
  fs.mkdirSync(path.join(root, 'CONFIG', 'ralph-loops'), { recursive: true });
  fs.mkdirSync(path.join(root, 'AUTOMATIONS', 'my-automation'), { recursive: true });
  fs.mkdirSync(path.join(root, 'WORKFLOWS'), { recursive: true });
  fs.mkdirSync(path.join(root, 'COUNCILS'), { recursive: true });
  fs.mkdirSync(path.join(root, 'CHAT-SESSIONS'), { recursive: true });

  // projects-config.json registers GENERAL/PROMPTS so scanTasks walks them
  fs.writeFileSync(path.join(root, 'CONFIG', 'projects-config.json'), JSON.stringify({
    GENERAL: { enabled: true, order: 0 },
    PROMPTS: { enabled: true, order: 1 },
  }));

  // A couple of ordinary tasks (top-level -> "General" project)
  fs.writeFileSync(path.join(root, 'TASKS', 'task-one.md'), [
    'Status: Pending',
    'Priority: High',
    '',
    '# Task One',
    '',
    'Body one.',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(root, 'TASKS', 'task-two.md'), [
    'Status: Completed',
    'Priority: Low',
    '',
    '# Task Two',
    '',
    'Body two.',
    '',
  ].join('\n'));

  // A prompt
  fs.writeFileSync(path.join(root, 'TASKS', 'PROMPTS', 'prompt-week.md'), [
    'Status: Pending',
    'Type: prompt',
    'Prompt ID: id-1',
    'Folder: Work',
    'Description: Weekly brief',
    '',
    '# Week Brief',
    '',
    'Step 1.',
    '',
  ].join('\n'));

  // An agent pack (AGENTS/<slug>/agent.md)
  writePack(path.join(root, 'AGENTS'), 'demo-agent', agentText({
    description: 'A demo agent for tests',
    persona: 'You are a demo agent.',
  }));

  // A workspace + a thread inside it
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-index-ws-'));
  fs.writeFileSync(path.join(root, 'CONFIG', 'workspaces.json'), JSON.stringify({
    workspaces: {
      'fw-demo0001': {
        id: 'fw-demo0001',
        name: 'Demo Workspace',
        directory: wsDir.replace(/\\/g, '/'),
        createdAt: new Date().toISOString(),
        lastOpenedAt: new Date().toISOString(),
        model: null,
        agent: null,
        color: '#3b82f6',
      },
    },
  }));
  createThread(wsDir, { title: 'Demo Thread', prompt: 'do the thing', mode: 'local' });

  // A ralph loop: thin pointer in CONFIG/ralph-loops + full config beside its directory
  const loopDir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-index-loop-'));
  fs.writeFileSync(path.join(root, 'CONFIG', 'ralph-loops', 'loop-1.json'), JSON.stringify({
    id: 'loop-1', directory: loopDir,
  }));
  fs.writeFileSync(path.join(loopDir, 'ralph-loop.json'), JSON.stringify({
    id: 'loop-1', name: 'Demo Loop', status: 'idle', mode: 'prd', directory: loopDir,
    createdAt: new Date().toISOString(),
  }));

  // A split-form automation
  fs.writeFileSync(path.join(root, 'AUTOMATIONS', 'my-automation', 'graph.json'), JSON.stringify({
    id: 'my-automation', label: 'My Automation', uses: [], nodes: [],
  }));

  return { root, wsDir, loopDir };
}

function cleanup(paths) {
  for (const p of paths) fs.rmSync(p, { recursive: true, force: true });
}

// --- buildAppMap ---

test('buildAppMap: <= 1500 chars and names every kind', () => {
  const { root, wsDir, loopDir } = seedRoot();
  const map = buildAppMap(root);
  assert.ok(map.length <= 1500, `expected <=1500 chars, got ${map.length}`);
  for (const kind of KIND_NAMES) {
    assert.match(map, new RegExp(kind, 'i'), `expected app map to mention "${kind}"`);
  }
  assert.ok(map.includes('Call app_index'));
  cleanup([root, wsDir, loopDir]);
});

// --- listKinds ---

test('listKinds: one entry per kind, renders compactly', () => {
  const { root, wsDir, loopDir } = seedRoot();
  const kinds = listKinds(root);
  assert.equal(kinds.length, KIND_NAMES.length);
  for (const kind of KIND_NAMES) {
    assert.ok(kinds.some(k => k.kind === kind), `missing kind ${kind}`);
  }
  // task, prompt, agent, workspace, ralph, automation each have exactly one seeded row
  const byKind = Object.fromEntries(kinds.map(k => [k.kind, k.count]));
  // 3, not 2: TASKS/PROMPTS/prompt-week.md is both a "task" file (scanTasks walks
  // every registered project subfolder, PROMPTS included) and a "prompt" -- a
  // prompt IS a task file with Type: prompt, so the two kinds legitimately overlap.
  assert.equal(byKind.task, 3);
  assert.equal(byKind.prompt, 1);
  assert.equal(byKind.agent, 1);
  assert.equal(byKind.workspace, 1);
  assert.equal(byKind.thread, 1);
  assert.equal(byKind.ralph, 1);
  assert.equal(byKind.automation, 1);
  assert.equal(byKind.workflow, 0);
  assert.equal(byKind.council, 0);
  assert.equal(byKind.chat, 0);

  const rendered = kinds.map(k => `${k.kind}:${k.count}`).join(' ');
  assert.ok(rendered.length < 400, `expected <400 chars, got ${rendered.length}`);
  cleanup([root, wsDir, loopDir]);
});

// --- listEntities ---

test('listEntities: caps at 40 rows and reports the true total', () => {
  const { root, wsDir, loopDir } = seedRoot();
  // Write 45 more top-level tasks to push the total past the 40-row cap.
  for (let i = 0; i < 45; i++) {
    fs.writeFileSync(path.join(root, 'TASKS', `task-extra-${i}.md`), [
      'Status: Pending',
      '',
      `# Extra ${i}`,
      '',
      'Body.',
      '',
    ].join('\n'));
  }
  const result = listEntities(root, 'task');
  assert.equal(result.total, 48); // 2 seeded top-level + 1 prompt file (also a task) + 45 extra
  assert.equal(result.shown, 40);
  assert.equal(result.rows.length, 40);
  cleanup([root, wsDir, loopDir]);
});

test('listEntities: query filters by name/signal substring, case-insensitively', () => {
  const { root, wsDir, loopDir } = seedRoot();
  const result = listEntities(root, 'prompt', { query: 'weekly' });
  assert.equal(result.total, 1);
  assert.equal(result.rows[0].name, 'Week Brief');
  const miss = listEntities(root, 'prompt', { query: 'nonexistent-xyz' });
  assert.equal(miss.total, 0);
  cleanup([root, wsDir, loopDir]);
});

test('listEntities: unknown kind returns the list of valid kinds, not a throw or null', () => {
  const { root, wsDir, loopDir } = seedRoot();
  const result = listEntities(root, 'nonsense-kind');
  assert.ok(result !== null);
  assert.deepEqual(result.rows, []);
  assert.equal(result.total, 0);
  assert.ok(Array.isArray(result.validKinds));
  for (const kind of KIND_NAMES) assert.ok(result.validKinds.includes(kind));
  cleanup([root, wsDir, loopDir]);
});

// --- getEntity ---

test('getEntity: returns the full record with an absolute path for a known id', () => {
  const { root, wsDir, loopDir } = seedRoot();
  const entity = getEntity(root, 'ralph', 'loop-1');
  assert.ok(entity);
  assert.equal(entity.name, 'Demo Loop');
  assert.ok(path.isAbsolute(entity.path));
  cleanup([root, wsDir, loopDir]);
});

test('getEntity: returns null for an unknown id or an unknown kind', () => {
  const { root, wsDir, loopDir } = seedRoot();
  assert.equal(getEntity(root, 'ralph', 'nope'), null);
  assert.equal(getEntity(root, 'nonsense-kind', 'x'), null);
  cleanup([root, wsDir, loopDir]);
});

// --- robustness: one broken registry must not take out the whole index ---

test('robustness: corrupt CONFIG/workspaces.json yields workspace count 0, task count unaffected', () => {
  const { root, wsDir, loopDir } = seedRoot();
  fs.writeFileSync(path.join(root, 'CONFIG', 'workspaces.json'), '{not valid json!!');
  const kinds = listKinds(root);
  const byKind = Object.fromEntries(kinds.map(k => [k.kind, k.count]));
  assert.equal(byKind.workspace, 0);
  assert.equal(byKind.task, 3); // unaffected by the broken workspace registry
  cleanup([root, wsDir, loopDir]);
});

test('robustness: AGENTS being a file (not a directory) does not crash the whole index', () => {
  // fs.readdirSync on a file throws ENOTDIR with no per-file try/catch to catch
  // it (unlike a corrupt individual agent file) -- this is what actually proves
  // listKinds' outer per-kind try/catch, not just an internal existsSync guard.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'app-index-notdir-'));
  fs.mkdirSync(path.join(root, 'TASKS'), { recursive: true });
  fs.writeFileSync(path.join(root, 'TASKS', 't.md'), 'Status: Pending\n\n# T\n\nBody\n');
  fs.writeFileSync(path.join(root, 'AGENTS'), 'not a directory');
  const kinds = listKinds(root);
  const byKind = Object.fromEntries(kinds.map(k => [k.kind, k.count]));
  assert.equal(byKind.agent, 0);
  assert.ok(kinds.find(k => k.kind === 'agent').error, 'expected an error string on the agent kind');
  assert.equal(byKind.task, 1); // unaffected by the broken AGENTS path
  fs.rmSync(root, { recursive: true, force: true });
});

test('robustness: missing AUTOMATIONS dir reports automation count 0 without throwing', () => {
  const { root, wsDir, loopDir } = seedRoot();
  fs.rmSync(path.join(root, 'AUTOMATIONS'), { recursive: true, force: true });
  const kinds = listKinds(root);
  const byKind = Object.fromEntries(kinds.map(k => [k.kind, k.count]));
  assert.equal(byKind.automation, 0);
  assert.equal(byKind.task, 3);
  cleanup([root, wsDir, loopDir]);
});
