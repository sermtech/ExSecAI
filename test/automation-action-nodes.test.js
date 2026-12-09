/**
 * The Wave 2B node types (`google`, `file`, `notify`, `new-only`) through the REAL
 * host: the loader (effective `uses`, the serialized state queue, the attach path
 * resolver), the live task path (success callbacks) and the preview CLI. The unit
 * behaviour lives in `scripts/automation/test/action-nodes.test.ts`; what only the
 * host can prove is here.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { execute } from '../scripts/automation/src/run/execute.ts';
import { declaredActions } from '../scripts/automation/src/graph/define.ts';
import { GOOGLE_WRITE_COMMANDS } from '../scripts/automation/src/nodes/types/google.ts';
import { parseTaskSummary } from '../scripts/core/parse-task.js';
import { resolveAutomationPreviewsDir, resolveAutomationSlotDir, resolveAutomationSplitDir } from '../scripts/core/automation-paths.js';
import { approvePlan } from '../scripts/supervisor/automation-plan-hash.js';
import { createAutomationCapabilities } from '../scripts/supervisor/automation-capabilities.js';
import { loadAutomation } from '../scripts/supervisor/automation-module.js';
import { createNodeEnv } from '../scripts/supervisor/automation-node-env.js';
import { PREVIEW_READ_COMMANDS } from '../scripts/supervisor/automation-preview.js';
import { runAutomationTask } from '../scripts/supervisor/automation-task.js';

const CODE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const edge = (from, to, port = 0) => ({ from, to, kind: 'main', port, inputPort: 0 });

function tempRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'action-nodes-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'MEMORY'), { recursive: true });
  fs.mkdirSync(path.join(root, 'TASKS'), { recursive: true });
  return root;
}

function seedGraph(root, graph) {
  const dir = resolveAutomationSplitDir(root, graph.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'graph.json'), JSON.stringify(graph), 'utf8');
  return dir;
}

function fakeSpawn(spawned) {
  return (_cmd, argv) => {
    const i = argv.indexOf('google_cli.py');
    spawned.push({ command: argv[i + 1], args: argv.slice(i + 2) });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    setImmediate(() => {
      child.stdout.emit('data', JSON.stringify({ data: { id: `made-${spawned.length}` } }));
      child.emit('close', 0);
    });
    return child;
  };
}

// ---------------------------------------------------------------------------
// google: real loader, real capabilities (declaration enforced, real state file), fake CLI
// ---------------------------------------------------------------------------

const DRAFT = (id, extra = {}) => ({
  id, kind: 'step', type: 'google',
  config: { command: 'gmail-draft', args: { to: 'a@x.org', subject: `S-${id}` }, ...extra },
});

/**
 * `slowState` makes every state read hand back its snapshot LATE, which is what
 * makes two unordered read-modify-writes interleave: without it the real file
 * state answers so quickly that the race hides.
 */
async function loadWithRealCaps(t, graph, spawned, { slowState = false } = {}) {
  const root = tempRoot(t);
  seedGraph(root, graph);
  const stableDir = path.join(root, 'stable');
  const runDirAbs = path.join(root, 'runs', 'r1');
  fs.mkdirSync(runDirAbs, { recursive: true });
  fs.mkdirSync(stableDir, { recursive: true });
  let caps;
  const makeCaps = (definition) => {
    const built = createAutomationCapabilities({
      codeRoot: CODE_ROOT, dataRoot: root, configDir: path.join(root, 'CONFIG'), stableDir,
      runDir: runDirAbs, memoryDir: path.join(root, 'MEMORY'), account: null,
      declared: declaredActions(definition), automationId: definition.id,
      spawnFn: fakeSpawn(spawned),
    });
    caps = slowState
      ? { ...built, state: { ...built.state, read: async () => { const snapshot = await built.state.read(); await new Promise((r) => setTimeout(r, 5)); return snapshot; } } }
      : built;
    return caps;
  };
  const { nodeEnv } = createNodeEnv({ runDir: 'runs/r1' });
  const loaded = await loadAutomation({ dataRoot: root, codeRoot: CODE_ROOT, name: graph.id, makeCaps, nodeEnv });
  return { root, stateFile: path.join(stableDir, 'automation-state.json'), caps, ...loaded };
}

const EVENT = (id) => ({ id, at: '2026-06-15T12:00:00.000Z', payload: { who: 'ann' } });

test('google writes: parallel nodes each keep a ledger in the REAL state file, and a repeat sends nothing', async (t) => {
  const graph = {
    id: 'multi', label: 'multi',
    nodes: [{ id: 'wake', kind: 'trigger' }, DRAFT('one'), DRAFT('two'), DRAFT('three')],
    edges: [edge('wake', 'one'), edge('wake', 'two'), edge('wake', 'three')],
  };
  const spawned = [];
  const { workflow, bodies, stateFile } = await loadWithRealCaps(t, graph, spawned, { slowState: true });

  await execute(workflow, bodies, EVENT('e-1'), 'r-1');
  assert.equal(spawned.length, 3);
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.deepEqual(Object.keys(state.once).sort(), ['one', 'three', 'two'], 'no ledger was lost to a concurrent write');
  for (const id of ['one', 'two', 'three']) assert.equal(state.once[id].length, 1, id);

  await execute(workflow, bodies, EVENT('e-1'), 'r-2');
  assert.equal(spawned.length, 3, 'the same trigger again writes nothing');
  await execute(workflow, bodies, EVENT('e-2'), 'r-3');
  assert.equal(spawned.length, 6, 'a new trigger writes again');
});

test('google: the effective uses hold exactly the node commands, so the destructive twin is refused by the capability', async (t) => {
  const spawned = [];
  const graph = { id: 'twin', label: 'twin', nodes: [{ id: 'wake', kind: 'trigger' }, DRAFT('mk')], edges: [edge('wake', 'mk')] };
  const { caps, definition } = await loadWithRealCaps(t, graph, spawned);
  assert.deepEqual([...definition.uses].sort(), ['google:gmail-draft', 'state']);
  await assert.rejects(caps.google('gmail-send', []), /gmail-send/);
  await caps.google('gmail-draft', ['--to', 'x']);
  assert.equal(spawned.length, 1);
});

test('google attach: becomes an absolute path inside the data root, from the automation folder or the run folder', async (t) => {
  const spawned = [];
  const graph = {
    id: 'att', label: 'att',
    nodes: [{ id: 'wake', kind: 'trigger' }, DRAFT('mk', { attach: '{{ trigger.files }}' })],
    edges: [edge('wake', 'mk')],
  };
  const { root, workflow, bodies } = await loadWithRealCaps(t, graph, spawned);
  const event = { ...EVENT('e-1'), payload: { files: ['assets/logo.png', 'runs/r1/report.pdf'] } };
  await execute(workflow, bodies, event, 'r-1');
  const args = spawned[0].args;
  const attached = args.flatMap((a, i) => (a === '--attach' ? [args[i + 1]] : []));
  assert.deepEqual(attached, [
    path.join(resolveAutomationSplitDir(root, 'att'), 'assets', 'logo.png'),
    path.resolve(root, 'runs/r1/report.pdf'),
  ]);
});

test('google attach: a path that leaves the folders is refused before the CLI is spawned', async (t) => {
  const spawned = [];
  const graph = { id: 'esc', label: 'esc', nodes: [{ id: 'wake', kind: 'trigger' }, DRAFT('mk', { attach: '{{ trigger.f }}' })], edges: [edge('wake', 'mk')] };
  const { workflow, bodies } = await loadWithRealCaps(t, graph, spawned);
  for (const f of ['../../.env', '/etc/hosts', 'C:\\Windows\\win.ini']) {
    await assert.rejects(execute(workflow, bodies, { ...EVENT('e-1'), payload: { f } }, `r-${f.length}`), /attachment/);
  }
  assert.equal(spawned.length, 0);
});

test('google attach: a junction inside the automation that points outside the data root is refused (real containment rule)', async (t) => {
  const spawned = [];
  const graph = { id: 'jct', label: 'jct', nodes: [{ id: 'wake', kind: 'trigger' }, DRAFT('mk', { attach: 'link/secret.txt' })], edges: [edge('wake', 'mk')] };
  const { root, workflow, bodies } = await loadWithRealCaps(t, graph, spawned);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'outside-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'x', 'utf8');
  fs.symlinkSync(outside, path.join(resolveAutomationSplitDir(root, 'jct'), 'link'), 'junction');
  await assert.rejects(execute(workflow, bodies, EVENT('e-1'), 'r-1'), /resolves outside its root/);
  assert.equal(spawned.length, 0, 'the CLI never saw the path');
});

// ---------------------------------------------------------------------------
// new-only: the success callback through the LIVE task path
// ---------------------------------------------------------------------------

const MAIL = { mail: [{ id: 'a', subject: 'one' }, { id: 'b', subject: 'two' }] };

const NEW_ONLY_GRAPH = (afterFresh = { id: 'shape', kind: 'step', type: 'set', config: { fields: { n: '{{ fresh | length }}' } } }) => ({
  id: 'demo', label: 'Demo',
  nodes: [
    { id: 'wake', kind: 'trigger' },
    { id: 'fresh', kind: 'step', type: 'new-only', config: { list: '{{ trigger.mail }}', key: '{{ item.id }}' } },
    afterFresh,
  ],
  edges: [edge('wake', 'fresh'), edge('fresh', afterFresh.id)],
});

function seedTask(t, graph, payload) {
  const root = tempRoot(t);
  seedGraph(root, graph);
  const outputDir = path.join(root, 'TASKS', 'demo-automation_output');
  fs.mkdirSync(path.join(outputDir, '_input'), { recursive: true });
  fs.writeFileSync(path.join(outputDir, '_input', 'event.json'), JSON.stringify({ type: 'webhook', ...payload }), 'utf8');
  const taskPath = path.join(root, 'TASKS', 'demo-automation.md');
  fs.writeFileSync(taskPath, '# Demo\n\nStatus: Pending\nPriority: High\nType: automation\nAutomation: demo\n\nRun.\n', 'utf8');
  // Armed the way the owner arms one: the current plan is approved before the first fire.
  approvePlan({ dataRoot: root, name: 'demo', taskName: 'demo-automation.md' });
  const content = fs.readFileSync(taskPath, 'utf8');
  return { root, outputDir, task: { ...parseTaskSummary('demo-automation', content), content, path: taskPath } };
}

const fire = ({ root, outputDir, task }) => runAutomationTask({
  task, outputDir, eventDir: outputDir, dataRoot: root, projectRoot: CODE_ROOT, log: () => {}, trace: null,
});

const outputsOf = (seeded) => {
  const result = JSON.parse(fs.readFileSync(path.join(seeded.outputDir, 'result.json'), 'utf8'));
  return JSON.parse(fs.readFileSync(path.join(path.dirname(result.metadata.runRecord), 'node-outputs.json'), 'utf8'));
};

test('live run: new-only records its keys after the run succeeds, and the next run is offered only what is new', async (t) => {
  const seeded = seedTask(t, NEW_ONLY_GRAPH(), MAIL);
  const stateFile = path.join(resolveAutomationSlotDir(seeded.root, 'demo', 'demo-automation'), 'automation-state.json');

  const first = await fire(seeded);
  assert.equal(first.status, 'Completed');
  assert.deepEqual(JSON.parse(fs.readFileSync(stateFile, 'utf8')).newOnly.fresh.sort(), ['a', 'b']);
  assert.deepEqual(outputsOf(seeded).nodes.fresh.output.map((m) => m.id), ['a', 'b']);

  // a later trigger carrying one old and one new item
  fs.writeFileSync(path.join(seeded.outputDir, '_input', 'event.json'), JSON.stringify({ type: 'webhook', mail: [...MAIL.mail, { id: 'c' }] }), 'utf8');
  const second = await fire(seeded);
  assert.equal(second.status, 'Completed');
  assert.deepEqual(outputsOf(seeded).nodes.fresh.output.map((m) => m.id), ['c']);
  assert.deepEqual(JSON.parse(fs.readFileSync(stateFile, 'utf8')).newOnly.fresh.sort(), ['a', 'b', 'c']);
});

test('live run that FAILS later records nothing, so the same items come back', async (t) => {
  const breaks = { id: 'shape', kind: 'step', type: 'set', config: { fields: { n: '{{ trigger.nobody }}' } } };
  const seeded = seedTask(t, NEW_ONLY_GRAPH(breaks), MAIL);
  const outcome = await fire(seeded);
  assert.equal(outcome.status, 'Failed');
  const stateFile = path.join(resolveAutomationSlotDir(seeded.root, 'demo', 'demo-automation'), 'automation-state.json');
  const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : {};
  assert.equal(state.newOnly, undefined, 'a failed run must not consume anything');
});

// ---------------------------------------------------------------------------
// preview never records
// ---------------------------------------------------------------------------

test('PREVIEW never records new-only keys or a google ledger, though it shows the items and captures the write', (t) => {
  const graph = NEW_ONLY_GRAPH({ id: 'mk', kind: 'step', type: 'google', config: { command: 'gmail-draft', args: { to: 'a@x.org', subject: '{{ fresh[0].subject }}' } } });
  const root = tempRoot(t);
  seedGraph(root, graph);
  const stateFile = path.join(root, 'cursor.json');
  fs.writeFileSync(stateFile, '{}', 'utf8');
  const payloadFile = path.join(root, 'event.json');
  fs.writeFileSync(payloadFile, JSON.stringify({ type: 'webhook', ...MAIL }), 'utf8');

  const res = spawnSync(process.execPath, [
    '--import', 'tsx/esm', path.join(CODE_ROOT, 'scripts', 'preview-automation.js'), 'demo',
    `--payload=${payloadFile}`, `--state=${stateFile}`, '--run-id=preview-nolive',
  ], { cwd: CODE_ROOT, env: { ...process.env, EXSECAI_DATA_DIR: root }, encoding: 'utf8' });
  assert.equal(res.status, 0, res.stdout + res.stderr);

  const recorded = JSON.parse(fs.readFileSync(path.join(resolveAutomationPreviewsDir(root, 'demo'), 'preview-nolive', 'node-outputs.json'), 'utf8'));
  assert.deepEqual(recorded.nodes.fresh.output.map((m) => m.id), ['a', 'b'], 'the preview shows what a live run would be offered');
  assert.match(res.stdout, /would call\s+gmail-draft/, 'the write was captured, not performed');

  assert.equal(fs.readFileSync(stateFile, 'utf8'), '{}', 'the cursor file the preview read is untouched');
  assert.equal(res.stdout.includes('newOnly'), false, 'no new-only write was even captured: the callback never ran');
  assert.match(res.stdout, /would set state.*once/, 'the ledger write is captured, and only captured');
});

// ---------------------------------------------------------------------------
// the write list against the CLI itself
// ---------------------------------------------------------------------------

test('every google-all command is a read (preview allowlist), a listed write, or knowingly not a node', () => {
  const source = fs.readFileSync(path.join(CODE_ROOT, '.pi', 'skills', 'google-all', 'google_cli.py'), 'utf8');
  const commands = [...source.matchAll(/sub\.add_parser\("([a-z-]+)"/g)].map((m) => m[1]);
  assert.ok(commands.length > 30, `parsed ${commands.length} commands from google_cli.py`);

  // Writes google-all gained on 2026-10-02 with no typed node yet: knowingly
  // unreachable from an automation until a node declares each one.
  const NOT_NODES = new Set(['batch', 'authorize', 'list-accounts',
    'gmail-draft-update', 'gmail-draft-delete', 'gmail-draft-send', 'gmail-modify', 'gmail-label-create',
    'drive-upload', 'drive-update-content', 'drive-mkdir', 'drive-copy', 'drive-move', 'drive-rename',
    'drive-trash', 'drive-comment-reply',
    // calendar-new (create a secondary calendar) arrived in google-all later: a write, no node yet.
    'calendar-new',
    // store-sync writes the local store; store-mail-open may fetch and cache a body. No node yet.
    'store-sync', 'store-mail-open']);
  const writes = new Set(GOOGLE_WRITE_COMMANDS);
  for (const c of commands) {
    const homes = [PREVIEW_READ_COMMANDS.has(c), writes.has(c), NOT_NODES.has(c)].filter(Boolean).length;
    assert.equal(homes, 1, `"${c}" must be in exactly one of: read allowlist, GOOGLE_WRITE_COMMANDS, not-a-node (found in ${homes})`);
  }
  for (const w of GOOGLE_WRITE_COMMANDS) assert.ok(commands.includes(w), `write "${w}" is not a google-all command`);
});
