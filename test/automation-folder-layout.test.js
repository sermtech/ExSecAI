/**
 * Phase 2 of the visual automation builder: ONE FOLDER PER AUTOMATION and
 * PLAN-HASH ARMING. Contract: docs/plans/2026-09-28-visual-automation-builder-phase2-spec.md.
 *
 * Everything runs through `runAutomationTask` in a throwaway data root -- the
 * path the supervisor takes -- so a test that passes here passes on the fire path
 * and not merely against a helper. Nothing here touches the live data root.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import {
  automationSlot,
  localDateParts,
  resolveAutomationForms,
  resolveAutomationIndexFile,
  resolveAutomationRunsDir,
  resolveAutomationSlotDir,
  resolveAutomationSplitDir,
} from '../scripts/core/automation-paths.js';
import { executeStateMigration, planStateMigration } from '../scripts/core/automation-state-migration.js';
import { parseTaskField } from '../scripts/core/parse-task.js';
import { runAutomationTask } from '../scripts/supervisor/automation-task.js';
import { approvePlan, planHash } from '../scripts/supervisor/automation-plan-hash.js';
import { AutomationService } from '../scripts/dashboard/server/lib/automation-service.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, '..');

const edge = (from, to, port) => ({ from, to, ...(port === undefined ? {} : { port }) });

/** trigger -> fresh (new-only) -> note (writes into the run folder) */
const GRAPH_A = {
  id: 'demo',
  label: 'Demo',
  nodes: [
    { id: 'wake', kind: 'trigger' },
    { id: 'fresh', kind: 'step', type: 'new-only', config: { list: '{{ trigger.mail }}', key: '{{ item.id }}' } },
    { id: 'note', kind: 'step', type: 'file', config: { op: 'write', path: '{{ run.folder }}/out.txt', content: 'hello {{ fresh | length }}' } },
  ],
  edges: [edge('wake', 'fresh'), edge('fresh', 'note')],
};
const MAIL = { type: 'webhook', mail: [{ id: 'a' }, { id: 'b' }] };

/** trigger -> mk -> carry (reads the LAST ok run's `mk`) */
const GRAPH_PREV = {
  id: 'demo',
  label: 'Demo',
  nodes: [
    { id: 'wake', kind: 'trigger' },
    { id: 'mk', kind: 'step', type: 'set', config: { fields: { n: '{{ trigger.n }}' } } },
    { id: 'carry', kind: 'step', type: 'set', config: { fields: { last: '{{ previous.mk.n }}' } } },
  ],
  edges: [edge('wake', 'mk'), edge('mk', 'carry')],
};
/** the same automation before it looked back, so a first ok run can exist */
const GRAPH_PLAIN = {
  ...GRAPH_PREV,
  nodes: GRAPH_PREV.nodes.map((n) => (n.id === 'carry' ? { ...n, config: { fields: { last: 'none' } } } : n)),
};

/**
 * A data root with `AUTOMATIONS/demo` and one arming task per name in `tasks`,
 * each `Type: automation` + `Automation: demo`. Tasks start UNAPPROVED.
 */
function seed(t, { graph = GRAPH_A, bodies = null, tasks = ['a.md'] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-folder-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const d of ['TASKS', 'MEMORY', 'CONFIG', 'AGENTS']) fs.mkdirSync(path.join(root, d), { recursive: true });
  const dir = resolveAutomationSplitDir(root, 'demo');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'graph.json'), JSON.stringify(graph), 'utf8');
  if (bodies) fs.writeFileSync(path.join(dir, 'bodies.ts'), bodies, 'utf8');
  for (const name of tasks) {
    const file = path.join(root, 'TASKS', name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '# Arm\n\nStatus: Pending\nPriority: High\nType: automation\nAutomation: demo\n\nRun.\n', 'utf8');
  }
  // A working Telegram channel, so a refusal's notification is actually sent.
  fs.writeFileSync(path.join(root, 'CONFIG', 'channels-config.json'), JSON.stringify({
    telegram: { enabled: true, bot_token: 'test-token', notifications: { default_chat_id: '4242' } },
  }), 'utf8');
  fs.writeFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), JSON.stringify({ action_tiers: { system_notification: 'approval_required' } }), 'utf8');

  const approve = (taskName) => approvePlan({ dataRoot: root, name: 'demo', taskName });
  const setGraph = (g) => fs.writeFileSync(path.join(dir, 'graph.json'), JSON.stringify(g), 'utf8');
  const sent = [];
  /** Fire one task once, the way the supervisor does. */
  const fire = async (taskName, payload = MAIL) => {
    const taskFile = path.join(root, 'TASKS', taskName);
    const outputDir = taskFile.replace(/\.md$/, '_output');
    fs.mkdirSync(path.join(outputDir, '_input'), { recursive: true });
    fs.writeFileSync(path.join(outputDir, '_input', 'event.json'), JSON.stringify(payload), 'utf8');
    const content = fs.readFileSync(taskFile, 'utf8');
    await sleep(5); // run ids are `<name>-<ms>`; two runs in one ms would share a folder
    const outcome = await runAutomationTask({
      task: { name: taskName, path: taskFile, content, automation: 'demo' },
      outputDir, eventDir: outputDir, dataRoot: root, projectRoot: REPO,
      log: () => {}, trace: null,
      sendImpl: async (chatId, text) => { sent.push({ chatId, text }); },
    });
    const result = JSON.parse(fs.readFileSync(path.join(outputDir, 'result.json'), 'utf8'));
    return { outcome, result, outputDir };
  };
  return { root, dir, approve, setGraph, fire, sent };
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const runFolders = (root) => {
  const dir = resolveAutomationRunsDir(root, 'demo');
  return fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : [];
};
const filesUnder = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name)).replaceAll('\\', '/')).sort();
const outputsOf = (result) => readJson(path.join(result.metadata.runFolder, 'node-outputs.json'));

// ---------------------------------------------------------------------------
// slot names
// ---------------------------------------------------------------------------

test('a slot is the task name made path-safe, and anything else is refused', () => {
  assert.equal(automationSlot('Personal/priority-inbox.md'), 'Personal--priority-inbox');
  assert.equal(automationSlot('x.md'), 'x');
  // General/x.md and x.md are one task (resolveTaskPath maps one onto the other), so one slot
  assert.equal(automationSlot('General/x.md'), 'x');
  assert.equal(automationSlot('WORK\\x.md'), 'WORK--x');
  for (const bad of ['', '../x.md', 'a/../b.md', '.hidden.md', 'a:b.md', 'a--b.md', 'WORK//x.md', 'x.md/', undefined, 7]) {
    assert.throws(() => automationSlot(bad), /state slot/, `should refuse ${JSON.stringify(bad)}`);
  }
  assert.throws(() => resolveAutomationSlotDir('/r', 'demo', '../escape'), /not a usable state slot/);
});

// ---------------------------------------------------------------------------
// the folder a run leaves
// ---------------------------------------------------------------------------

test('a typed run writes its run folder, work/, run.json, an INDEX line and a state slot, and nothing else new under TASKS', async (t) => {
  const s = seed(t, { tasks: ['Personal/inbox.md'] });
  s.approve('Personal/inbox.md');
  const { outcome, result, outputDir } = await s.fire('Personal/inbox.md');
  assert.equal(outcome.status, 'Completed', JSON.stringify(result));

  const folders = runFolders(s.root);
  assert.equal(folders.length, 1);
  const folder = path.join(resolveAutomationRunsDir(s.root, 'demo'), folders[0]);
  assert.equal(result.metadata.runFolder, folder, 'result.json names the run folder');
  assert.deepEqual(filesUnder(folder), ['node-outputs.json', 'run-record.json', 'run.json', 'work/out.txt']);
  // the file node's `{{ run.folder }}` landed in work/, never beside run-record.json
  assert.equal(fs.readFileSync(path.join(folder, 'work', 'out.txt'), 'utf8'), 'hello 2');

  const run = readJson(path.join(folder, 'run.json'));
  assert.equal(run.status, 'ok');
  assert.equal(run.task, 'Personal/inbox.md');
  assert.equal(run.slot, 'Personal--inbox');
  assert.match(run.runId, /^demo-\d+$/);
  assert.match(run.event.id, /^webhook:/);
  assert.equal(typeof run.event.at, 'string');
  assert.deepEqual(run.routedFailures, {});
  assert.ok(run.startedAt <= run.endedAt);
  // the folder name is LOCAL time, taken from the start of the run
  const { day, time } = localDateParts(new Date(run.startedAt));
  assert.equal(folders[0], `${day}_${time.replace(':', '')}_${run.runId}`);

  const index = fs.readFileSync(resolveAutomationIndexFile(s.root, 'demo'), 'utf8');
  assert.equal(index, `- ${day} ${time} | Personal/inbox.md | ok | 3 nodes | runs/${folders[0]}/\n`);

  const slot = resolveAutomationSlotDir(s.root, 'demo', 'Personal--inbox');
  assert.deepEqual(readJson(path.join(slot, 'automation-state.json')).newOnly.fresh.sort(), ['a', 'b']);

  // TASKS holds the task, the event the trigger daemon would have written, and result.json
  assert.deepEqual(filesUnder(path.join(s.root, 'TASKS')), ['Personal/inbox.md', 'Personal/inbox_output/_input/event.json', 'Personal/inbox_output/result.json']);
  assert.equal(outputDir, path.join(s.root, 'TASKS', 'Personal', 'inbox_output'));
});

test('a FAILED run still leaves run.json (status failed) and an INDEX line naming it failed', async (t) => {
  const s = seed(t, { graph: GRAPH_PLAIN });
  s.approve('a.md');
  const { outcome, result } = await s.fire('a.md', { type: 'webhook' }); // no `n`: {{ trigger.n }} throws
  assert.equal(outcome.status, 'Failed');
  assert.match(result.failureReason, /trigger\.n/);
  const folders = runFolders(s.root);
  assert.equal(folders.length, 1);
  const run = readJson(path.join(resolveAutomationRunsDir(s.root, 'demo'), folders[0], 'run.json'));
  assert.equal(run.status, 'failed');
  assert.match(fs.readFileSync(resolveAutomationIndexFile(s.root, 'demo'), 'utf8'), /\| a\.md \| failed \| \d+ nodes \| runs\//);
  assert.equal(result.metadata.runFolder, path.join(resolveAutomationRunsDir(s.root, 'demo'), folders[0]));
});

test('two tasks pointing at one automation keep separate state slots', async (t) => {
  const s = seed(t, { tasks: ['a.md', 'WORK/b.md'] });
  s.approve('a.md');
  s.approve('WORK/b.md');
  const a = await s.fire('a.md');
  const b = await s.fire('WORK/b.md');
  assert.equal(a.outcome.status, 'Completed');
  assert.equal(b.outcome.status, 'Completed');
  // b saw BOTH mails as new even though a had already consumed them: it has its own cursor
  assert.deepEqual(outputsOf(b.result).nodes.fresh.output.map((m) => m.id), ['a', 'b']);
  for (const slot of ['a', 'WORK--b']) {
    const file = path.join(resolveAutomationSlotDir(s.root, 'demo', slot), 'automation-state.json');
    assert.deepEqual(readJson(file).newOnly.fresh.sort(), ['a', 'b'], slot);
  }
  // and a second fire of a sees nothing new
  const a2 = await s.fire('a.md');
  assert.deepEqual(outputsOf(a2.result).nodes.fresh.output, []);
});

test('previous resolves to the last ok run of the SAME slot, ignoring failed runs and other slots', async (t) => {
  const s = seed(t, { graph: GRAPH_PLAIN, tasks: ['a.md', 'b.md'] });
  s.approve('a.md');
  s.approve('b.md');
  assert.equal((await s.fire('a.md', { type: 'webhook', n: 1 })).outcome.status, 'Completed');

  // the automation now looks back; the graph changed, so both tasks are re-approved
  s.setGraph(GRAPH_PREV);
  s.approve('a.md');
  s.approve('b.md');
  const second = await s.fire('a.md', { type: 'webhook', n: 2 });
  assert.equal(second.outcome.status, 'Completed', JSON.stringify(second.result));
  assert.equal(outputsOf(second.result).nodes.carry.output.last, 1, 'previous.mk.n is the earlier ok run');

  // a FAILED run in between must not become "previous"
  assert.equal((await s.fire('a.md', { type: 'webhook' })).outcome.status, 'Failed');
  const fourth = await s.fire('a.md', { type: 'webhook', n: 4 });
  assert.equal(fourth.outcome.status, 'Completed', JSON.stringify(fourth.result));
  assert.equal(outputsOf(fourth.result).nodes.carry.output.last, 2, 'the failed run was skipped, run 2 is the newest ok one');

  // another slot has no ok run of its own: `previous` is absent for it, and says so
  const other = await s.fire('b.md', { type: 'webhook', n: 9 });
  assert.equal(other.outcome.status, 'Failed');
  assert.match(other.result.failureReason, /"previous" is not available/);
});

// ---------------------------------------------------------------------------
// plan-hash arming
// ---------------------------------------------------------------------------

test('an unapproved automation is refused, both hashes named, one notification, no run folder', async (t) => {
  const s = seed(t);
  const current = planHash({ dataRoot: s.root, name: 'demo' });
  const first = await s.fire('a.md');
  assert.equal(first.outcome.status, 'Failed');
  assert.equal(first.result.status, 'Failed');
  assert.ok(first.result.failureReason.includes(current), 'names the current hash');
  assert.ok(first.result.failureReason.includes('(none)'), 'names the approved hash (there is none)');
  assert.match(first.result.failureReason, /re-approve the plan/);
  assert.deepEqual(runFolders(s.root), [], 'nothing ran');
  assert.equal(fs.existsSync(resolveAutomationIndexFile(s.root, 'demo')), false);
  assert.equal(s.sent.length, 1, 'ONE notification');
  assert.ok(s.sent[0].text.includes(current));
  assert.deepEqual(first.result.metadata.notified, { sent: true });

  // the same refusal again (a five-minute poll) does not message him again
  await s.fire('a.md');
  assert.equal(s.sent.length, 1, 'the same refusal speaks once');
});

test('a stale approval is refused with BOTH hashes in the reason, and approving lets it run', async (t) => {
  const s = seed(t);
  const approved = s.approve('a.md').hash;
  s.setGraph({ ...GRAPH_A, label: 'Demo, edited' });
  const current = planHash({ dataRoot: s.root, name: 'demo' });
  assert.notEqual(current, approved);

  const refused = await s.fire('a.md');
  assert.equal(refused.outcome.status, 'Failed');
  assert.ok(refused.result.failureReason.includes(approved));
  assert.ok(refused.result.failureReason.includes(current));
  assert.deepEqual(refused.result.metadata.planRefused, { approved, current });
  assert.equal(s.sent.length, 1);

  s.approve('a.md');
  const ran = await s.fire('a.md');
  assert.equal(ran.outcome.status, 'Completed', JSON.stringify(ran.result));
});

test('a one-byte change to graph.json refuses the run', async (t) => {
  const s = seed(t);
  s.approve('a.md');
  const file = path.join(s.dir, 'graph.json');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('hello', 'hellp'), 'utf8');
  const refused = await s.fire('a.md');
  assert.equal(refused.outcome.status, 'Failed');
  assert.match(refused.result.failureReason, /Plan not approved/);
});

test('a one-byte change to bodies.ts refuses the run; the untouched file runs', async (t) => {
  const graph = { id: 'demo', label: 'Demo', nodes: [{ id: 'wake', kind: 'trigger' }, { id: 'go', kind: 'step' }], edges: [edge('wake', 'go')] };
  const s = seed(t, { graph, bodies: "export default () => ({ go: async () => 'x' });\n" });
  s.approve('a.md');
  assert.equal((await s.fire('a.md')).outcome.status, 'Completed', 'approved and untouched runs');

  const file = path.join(s.dir, 'bodies.ts');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace("'x'", "'y'"), 'utf8');
  const refused = await s.fire('a.md');
  assert.equal(refused.outcome.status, 'Failed');
  assert.match(refused.result.failureReason, /Plan not approved/);
});

test('the hash ignores formatting and layout, so a canvas drag or a reformat does not force a re-approve', (t) => {
  const s = seed(t);
  const before = planHash({ dataRoot: s.root, name: 'demo' });
  fs.writeFileSync(path.join(s.dir, 'graph.json'), JSON.stringify(GRAPH_A, null, 8), 'utf8');
  fs.writeFileSync(path.join(s.dir, 'layout.json'), '{"wake":{"x":1,"y":2}}', 'utf8');
  assert.equal(planHash({ dataRoot: s.root, name: 'demo' }), before);
  // the same wiring with its top-level keys in another order, and a different $schema path:
  // hashed as parse+serialise, so still the same plan (a raw-text hash would call it new)
  const { id, label, nodes, edges } = GRAPH_A;
  fs.writeFileSync(path.join(s.dir, 'graph.json'), JSON.stringify({ edges, nodes, label, $schema: '../elsewhere.json', id }), 'utf8');
  assert.equal(planHash({ dataRoot: s.root, name: 'demo' }), before);
});

test('the hash covers the EFFECTIVE uses: the same graph under another llm backend is a different plan', (t) => {
  const graph = {
    id: 'demo', label: 'Demo',
    nodes: [
      { id: 'wake', kind: 'trigger' },
      { id: 'pick', kind: 'branch', type: 'decide', outputs: ['yes', 'no'], config: { prompt: 'ok?' } },
      { id: 'y', kind: 'step', type: 'set', config: { fields: { v: 1 } } },
      { id: 'n', kind: 'step', type: 'set', config: { fields: { v: 2 } } },
    ],
    edges: [edge('wake', 'pick'), edge('pick', 'y', 0), edge('pick', 'n', 1)],
  };
  const s = seed(t, { graph });
  assert.notEqual(
    planHash({ dataRoot: s.root, name: 'demo', llmBackend: 'pi' }),
    planHash({ dataRoot: s.root, name: 'demo', llmBackend: 'claude' }),
  );
});

test('approving is idempotent and refuses a task that is not this automation\'s', (t) => {
  const s = seed(t, { tasks: ['a.md'] });
  fs.writeFileSync(path.join(s.root, 'TASKS', 'plain.md'), '# Plain\n\nStatus: Pending\n\nDo a thing.\n', 'utf8');
  const first = s.approve('a.md');
  assert.equal(first.changed, true);
  assert.equal(parseTaskField(fs.readFileSync(first.taskPath, 'utf8'), 'Approved Plan'), first.hash);
  const bytes = fs.readFileSync(first.taskPath, 'utf8');
  const second = s.approve('a.md');
  assert.equal(second.changed, false);
  assert.equal(fs.readFileSync(first.taskPath, 'utf8'), bytes, 'a second approve rewrites nothing');
  assert.equal((bytes.match(/^Approved Plan:/gm) ?? []).length, 1);
  assert.throws(() => s.approve('plain.md'), /would arm nothing/);
  assert.throws(() => s.approve('missing.md'), /no task/);
});

test('plan-automation.js --approve prints the plan and writes the field', (t) => {
  const s = seed(t);
  const run = () => spawnSync(process.execPath, [
    '--import', 'tsx/esm', path.join(REPO, 'scripts', 'plan-automation.js'), 'demo', '--approve=a.md',
  ], { cwd: REPO, env: { ...process.env, EXSECAI_DATA_DIR: s.root }, encoding: 'utf8' });
  const res = run();
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const hash = planHash({ dataRoot: s.root, name: 'demo' });
  assert.equal(parseTaskField(fs.readFileSync(path.join(s.root, 'TASKS', 'a.md'), 'utf8'), 'Approved Plan'), hash);
  assert.match(res.stdout, new RegExp(`approved: a\\.md now carries Approved Plan ${hash}`));
  assert.match(run().stdout, /already approved/);
});

// ---------------------------------------------------------------------------
// the module form must not be mistaken for a split form by the folder it now owns
// ---------------------------------------------------------------------------

const MODULE = `
import { defineAutomation, workflow, trigger, step } from './engine.ts';
export default defineAutomation({
  id: 'demo', label: 'Demo',
  build() {
    return workflow('demo', 'Demo', [trigger('fired'), step('report', { after: ['fired'] }, async () => 'reported')]);
  },
});
`;

test('a module automation gets a runs/ folder beside its .ts and is still a MODULE, and still runs', async (t) => {
  const s = seed(t);
  fs.rmSync(path.join(s.dir, 'graph.json'));
  fs.writeFileSync(path.join(path.dirname(s.dir), 'demo.ts'), MODULE, 'utf8');
  s.approve('a.md');

  const first = await s.fire('a.md');
  assert.equal(first.outcome.status, 'Completed', JSON.stringify(first.result));
  assert.equal(fs.existsSync(path.join(s.dir, 'runs')), true, 'the run folder exists next to demo.ts');
  const forms = resolveAutomationForms(s.root, 'demo');
  assert.equal(forms.hasModule, true);
  assert.equal(forms.hasSplit, false, 'a folder of runs is not a graph.json');

  // a second run goes through the same dispatch: had the folder read as a split form it
  // would now be refused as "exists in BOTH forms"
  const second = await s.fire('a.md');
  assert.equal(second.outcome.status, 'Completed', JSON.stringify(second.result));
  assert.equal(runFolders(s.root).length, 2);
});

test('editing the module .ts changes its hash', (t) => {
  const s = seed(t);
  fs.rmSync(path.join(s.dir, 'graph.json'));
  const file = path.join(path.dirname(s.dir), 'demo.ts');
  fs.writeFileSync(file, MODULE, 'utf8');
  const before = planHash({ dataRoot: s.root, name: 'demo' });
  fs.writeFileSync(file, MODULE.replace("'reported'", "'reporteD'"), 'utf8');
  assert.notEqual(planHash({ dataRoot: s.root, name: 'demo' }), before);
});

// ---------------------------------------------------------------------------
// the dashboard reads the new layout
// ---------------------------------------------------------------------------

test('AutomationService lists and opens runs recorded in the automation folder', async (t) => {
  const s = seed(t, { tasks: ['a.md'] });
  fs.writeFileSync(path.join(s.root, 'TASKS', 'a.md'), '# Arm\n\nStatus: Pending\nType: automation\nAutomation: demo\nAutomation Account: me@example.com\n\nRun.\n', 'utf8');
  s.approve('a.md');
  const { result } = await s.fire('a.md');
  const service = new AutomationService(s.root, REPO);
  const runs = await service.runs('demo');
  assert.equal(runs.length, 1);
  assert.equal(runs[0].source, 'live');
  assert.equal(runs[0].task, 'a.md');
  assert.equal(runs[0].account, 'me@example.com');
  const opened = await service.run('demo', runs[0].runId);
  assert.equal(opened.record.runId, runs[0].runId);
  assert.deepEqual(Object.keys(opened.outputs.nodes).sort(), ['fresh', 'note', 'wake']);
  assert.equal(result.metadata.runFolder.includes(runs[0].runId), true);
});

// ---------------------------------------------------------------------------
// migration
// ---------------------------------------------------------------------------

function seedOldState(t) {
  const s = seed(t, { tasks: ['WORK/inbox.md'] });
  const old = path.join(s.root, 'TASKS', 'WORK', 'inbox_output');
  fs.mkdirSync(path.join(old, 'automation-writes'), { recursive: true });
  fs.mkdirSync(path.join(old, 'automation-notifies'), { recursive: true });
  fs.writeFileSync(path.join(old, 'automation-state.json'), '{"newOnly":{"fresh":["a"]}}', 'utf8');
  fs.writeFileSync(path.join(old, 'automation-writes', 'w1.json'), '{"key":"k1"}', 'utf8');
  fs.writeFileSync(path.join(old, 'automation-notifies', 'n1.json'), '{"key":"k2"}', 'utf8');
  // a task whose automation is a WORKFLOWS one is not migrated
  fs.mkdirSync(path.join(s.root, 'WORKFLOWS', 'wf'), { recursive: true });
  fs.writeFileSync(path.join(s.root, 'TASKS', 'wf-task.md'), '# Wf\n\nStatus: Pending\nType: automation\nAutomation: wf\n\nRun.\n', 'utf8');
  const cli = (...args) => spawnSync(process.execPath, [path.join(REPO, 'scripts', 'migrate-automation-state.js'), `--data-root=${s.root}`, ...args], { cwd: REPO, encoding: 'utf8' });
  const slot = resolveAutomationSlotDir(s.root, 'demo', 'WORK--inbox');
  return { ...s, old, slot, cli };
}

test('migration without --execute prints the plan and copies nothing', (t) => {
  const m = seedOldState(t);
  const res = m.cli();
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /WORK\/inbox\.md\s+->\s+AUTOMATIONS\/demo\/state\/WORK--inbox\//);
  assert.match(res.stdout, /automation-state\.json/);
  assert.match(res.stdout, /dry run: nothing copied/);
  assert.equal(res.stdout.includes('wf-task'), false, 'a WORKFLOWS automation is left alone');
  assert.equal(fs.existsSync(m.slot), false);
});

test('migration --execute COPIES the three state items and leaves the originals', (t) => {
  const m = seedOldState(t);
  const res = m.cli('--execute');
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /copied 3 file\(s\)/);
  assert.deepEqual(filesUnder(m.slot), ['automation-notifies/n1.json', 'automation-state.json', 'automation-writes/w1.json']);
  assert.equal(fs.readFileSync(path.join(m.slot, 'automation-state.json'), 'utf8'), '{"newOnly":{"fresh":["a"]}}');
  assert.equal(fs.existsSync(path.join(m.old, 'automation-state.json')), true, 'copied, never moved');
  assert.equal(fs.existsSync(path.join(m.old, 'automation-writes', 'w1.json')), true);
});

test('migration refuses to overwrite an existing destination and copies nothing', (t) => {
  const m = seedOldState(t);
  fs.mkdirSync(path.join(m.slot, 'automation-writes'), { recursive: true });
  fs.writeFileSync(path.join(m.slot, 'automation-writes', 'w1.json'), 'NEWER', 'utf8');
  const res = m.cli('--execute');
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stderr, /refusing to overwrite 1 existing file/);
  assert.equal(fs.readFileSync(path.join(m.slot, 'automation-writes', 'w1.json'), 'utf8'), 'NEWER');
  assert.equal(fs.existsSync(path.join(m.slot, 'automation-state.json')), false, 'nothing half-migrated');
  // the library agrees, so the dashboard could call it too
  assert.throws(() => executeStateMigration(planStateMigration(m.root)), /refusing to overwrite/);
});
