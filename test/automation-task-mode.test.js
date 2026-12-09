/**
 * `Type: automation` -- a Task whose body is a graph. `INTEGRATION-PLAN.md` stage 7.
 *
 * Two layers are covered here and they answer different questions:
 *
 *   - `runAutomationTask` directly, with an injected runner, for the contract:
 *     what lands in `result.json`, what the status becomes, that cost is banked
 *     from the RUN rather than from a session, and that a misconfigured task
 *     fails by name instead of quietly doing nothing.
 *   - the REAL fire path lives in `test/manual/live-automation-task.mjs`, NOT
 *     here. It spawns the actual supervisor, which drives actual Ralph loops
 *     against a real model -- so it costs money and minutes, and `npm test`
 *     must not pay that on every run. Same rule as the other live smokes.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { runAutomationTask, resolveAutomationDir } from '../scripts/supervisor/automation-task.js';
import { resolveAutomationModule, resolveAutomationsDir } from '../scripts/supervisor/automation-module.js';
import { WRITES_DIR } from '../scripts/supervisor/automation-capabilities.js';
import { approvePlan } from '../scripts/supervisor/automation-plan-hash.js';
import { resolveAutomationSlotDir, resolveAutomationSplitDir } from '../scripts/core/automation-paths.js';
import { parseTaskSummary } from '../scripts/core/parse-task.js';
import { createNodeEnv } from '../scripts/supervisor/automation-node-env.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, '..');
const CORPUS = path.join(REPO, 'scripts', 'automation', '.references', 'workflows-export');

/** A throwaway DATA root with one automation task and one workflow directory. */
function seedRoot({ automation = 'demo', fixture = 'e2e-topology-test.json', extraFrontmatter = '', module = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-task-'));
  fs.mkdirSync(path.join(root, 'TASKS'), { recursive: true });
  fs.mkdirSync(path.join(root, 'AGENTS'), { recursive: true });
  // The daily cost ledger the budget gate reads. Without it `updateDailyCost`
  // cannot write, which is how a wrong call hid for as long as it did.
  fs.mkdirSync(path.join(root, 'MEMORY'), { recursive: true });
  fs.writeFileSync(path.join(root, 'AGENTS', 'r.md'), '# Role\n', 'utf8');

  if (module) {
    fs.mkdirSync(resolveAutomationsDir(root), { recursive: true });
    fs.writeFileSync(resolveAutomationModule(root, automation), module, 'utf8');
  }

  if (fixture) {
    const dir = resolveAutomationDir(root, automation);
    fs.mkdirSync(dir, { recursive: true });
    const source = JSON.parse(fs.readFileSync(path.join(CORPUS, fixture), 'utf8'));
    for (const phase of source.phases) phase.gate = null;
    fs.writeFileSync(path.join(dir, 'workflow.json'), JSON.stringify(source, null, 2), 'utf8');
    for (const phase of source.phases) {
      for (const branch of phase.branches) {
        const bd = path.join(dir, 'branches', branch.id);
        fs.mkdirSync(bd, { recursive: true });
        fs.writeFileSync(path.join(bd, 'prd.md'), `# PRD: ${branch.name}\n\n## Overview\nx\n`, 'utf8');
      }
    }
  }

  const taskPath = path.join(root, 'TASKS', 'demo-automation.md');
  fs.writeFileSync(taskPath, [
    '# Demo Automation',
    '',
    'Status: Pending',
    'Priority: High',
    'Type: automation',
    `Automation: ${automation}`,
    extraFrontmatter,
    '',
    'Run the demo graph.',
    '',
  ].filter(Boolean).join('\n'), 'utf8');

  // A live run of an AUTOMATIONS form is refused unless its task carries the current
  // plan hash, so a module seeded here is approved the way the owner would approve it.
  if (module) approvePlan({ dataRoot: root, name: automation, taskName: 'demo-automation.md' });

  return { root, taskPath };
}

const noopLog = () => {};

function taskFrom(taskPath) {
  // `content` as well as the parsed summary: the supervisor's task objects carry
  // the raw markdown, and the module path reads `Automation Account:` and
  // `Last Run:` off it.
  const content = fs.readFileSync(taskPath, 'utf8');
  return { ...parseTaskSummary('demo-automation', content), content, path: taskPath };
}

test('the Automation field is parsed off the frontmatter', () => {
  const { root, taskPath } = seedRoot();
  try {
    const task = taskFrom(taskPath);
    assert.equal(task.type, 'automation');
    assert.equal(task.automation, 'demo');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a completed automation writes result.json with the run\'s own cost', async (t) => {
  const { root, taskPath } = seedRoot();
  const outputDir = path.join(root, 'TASKS', 'demo-automation_output');
  fs.mkdirSync(outputDir, { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  // Injected: this test is about the CONTRACT -- what lands on disk -- not about
  // the graph engine, which has its own 21 twins.
  const outcome = await runAutomationTask({
    task: taskFrom(taskPath),
    outputDir,
    dataRoot: root,
    projectRoot: REPO,
    log: noopLog,
    trace: null,
    loopService: {},
    runWorkflow: async () => ({
      status: 'complete',
      stoppedBy: 'all_phases_complete',
      cost: { total: 1.25 },
      phases: { 'phase-1': { status: 'complete', stoppedBy: 'no_gate' } },
    }),
  });

  assert.equal(outcome.status, 'Completed');
  const result = JSON.parse(fs.readFileSync(path.join(outputDir, 'result.json'), 'utf8'));
  assert.equal(result.status, 'Completed');
  assert.equal(result.task, 'demo-automation');
  // COST COMES FROM THE RUN. There is no session on this path, so
  // `getSessionStats()` has nothing to say -- if this were read from a session
  // the number would be 0 and the budget gate would never see the spend.
  assert.equal(result.cost.usd, 1.25);
  assert.equal(result.metadata.automation, 'demo');
  assert.equal(result.metadata.workflowStatus, 'complete');
  assert.match(result.metadata.runRecord, /run-record\.json$/);
  assert.deepEqual(result.summary, ['phase-1: complete (no_gate)']);
});

test('a halted automation is Failed, and says why in words a person can act on', async (t) => {
  const { root, taskPath } = seedRoot();
  const outputDir = path.join(root, 'TASKS', 'demo-automation_output');
  fs.mkdirSync(outputDir, { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const outcome = await runAutomationTask({
    task: taskFrom(taskPath),
    outputDir, dataRoot: root, projectRoot: REPO, log: noopLog, trace: null, loopService: {},
    runWorkflow: async () => ({
      status: 'halted',
      haltReason: 'budget_exceeded',
      cost: { total: 9.5 },
      phases: { 'phase-1': { status: 'complete', stoppedBy: 'no_gate' } },
    }),
  });

  assert.equal(outcome.status, 'Failed');
  const result = JSON.parse(fs.readFileSync(path.join(outputDir, 'result.json'), 'utf8'));
  assert.equal(result.status, 'Failed');
  assert.equal(result.metadata.haltReason, 'budget_exceeded');
  assert.equal(result.failureReason, 'Automation halted: budget exceeded');
  assert.equal(result.cost.usd, 9.5, 'the spend still counts even though the run failed');
});

test('a misconfigured automation fails BY NAME rather than reporting success', async (t) => {
  // The alternative -- running an empty graph and reporting Completed -- is the
  // silent-green failure this whole path is arranged to avoid.
  const missingField = seedRoot();
  t.after(() => fs.rmSync(missingField.root, { recursive: true, force: true }));
  fs.writeFileSync(
    missingField.taskPath,
    fs.readFileSync(missingField.taskPath, 'utf8').replace(/^Automation: .*$/m, ''),
    'utf8',
  );

  await assert.rejects(
    () => runAutomationTask({
      task: taskFrom(missingField.taskPath),
      outputDir: missingField.root, dataRoot: missingField.root, projectRoot: REPO,
      log: noopLog, trace: null, loopService: {}, runWorkflow: async () => ({ status: 'complete' }),
    }),
    /has no "Automation:" field/,
  );

  // NO artifact: the refusal names ALL THREE paths it looked at, because
  // "automation not found" without saying where is a message that sends the
  // reader hunting.
  const missingGraph = seedRoot({ automation: 'nope', fixture: null });
  t.after(() => fs.rmSync(missingGraph.root, { recursive: true, force: true }));
  await assert.rejects(
    () => runAutomationTask({
      task: taskFrom(missingGraph.taskPath),
      outputDir: missingGraph.root, dataRoot: missingGraph.root, projectRoot: REPO,
      log: noopLog, trace: null, loopService: {}, runWorkflow: async () => ({ status: 'complete' }),
    }),
    (err) => /none of/.test(err.message)
      && err.message.includes(path.join('WORKFLOWS', 'nope', 'workflow.json'))
      && err.message.includes(path.join('AUTOMATIONS', 'nope.ts'))
      && err.message.includes(path.join('AUTOMATIONS', 'nope', 'graph.json')),
  );
});

test('MORE THAN ONE artifact present is refused rather than ordered', async (t) => {
  // A precedence rule would mean the file the owner just edited is silently not
  // the one that ran -- the "wrong control" failure this codebase keeps finding,
  // in its quietest form.
  const { root, taskPath } = seedRoot({ module: 'export default 1;\n' });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  await assert.rejects(
    () => runAutomationTask({
      task: taskFrom(taskPath), outputDir: root, dataRoot: root, projectRoot: REPO,
      log: noopLog, trace: null, loopService: {}, runWorkflow: async () => ({ status: 'complete' }),
    }),
    /2 definitions exist/s,
  );

  // THREE, so the message cannot stop at the first pair it found: a reader who
  // deletes one file and hits the same refusal again learns nothing from it.
  const three = seedRoot({ module: 'export default 1;\n' });
  t.after(() => fs.rmSync(three.root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(three.root, 'AUTOMATIONS', 'demo'), { recursive: true });
  fs.writeFileSync(path.join(three.root, 'AUTOMATIONS', 'demo', 'graph.json'), '{}', 'utf8');

  await assert.rejects(
    () => runAutomationTask({
      task: taskFrom(three.taskPath), outputDir: three.root, dataRoot: three.root, projectRoot: REPO,
      log: noopLog, trace: null, loopService: {}, runWorkflow: async () => ({ status: 'complete' }),
    }),
    (err) => /3 definitions exist/.test(err.message)
      && err.message.includes(path.join('AUTOMATIONS', 'demo', 'graph.json')),
  );
});

test('an "Automation:" name that walks out of the data root is refused', async (t) => {
  const { root, taskPath } = seedRoot({ fixture: null });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(
    taskPath,
    fs.readFileSync(taskPath, 'utf8').replace(/^Automation: .*$/m, 'Automation: ../../escape'),
    'utf8',
  );

  await assert.rejects(
    () => runAutomationTask({
      task: taskFrom(taskPath), outputDir: root, dataRoot: root, projectRoot: REPO,
      log: noopLog, trace: null, loopService: {}, runWorkflow: async () => ({ status: 'complete' }),
    }),
    /not a usable automation name/,
  );
});

// ---------------------------------------------------------------------------
// AUTOMATIONS/<name>.ts -- the hand-authored module path
// ---------------------------------------------------------------------------

const MODULE = `
import { defineAutomation, workflow, trigger, step } from './engine.ts';

export default defineAutomation({
  id: 'demo',
  label: 'Demo',
  build({ sink, account }) {
    return workflow('demo', 'Demo', [
      trigger('fired'),
      step('report', { after: ['fired'] }, async (ctx) => {
        await sink(ctx.key('report'), 'account is ' + account);
        return 'reported';
      }),
    ]);
  },
});
`;

test('a module automation runs, writes run-record.json and result.json, and banks its cost', async (t) => {
  const { root, taskPath } = seedRoot({
    fixture: null,
    module: MODULE,
    extraFrontmatter: 'Automation Account: someone@example.com\nLast Run: 2026-09-09T06:00:00.000Z',
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const outputDir = path.join(root, 'TASKS', 'demo-automation_output');
  fs.mkdirSync(outputDir, { recursive: true });

  const outcome = await runAutomationTask({
    task: taskFrom(taskPath),
    outputDir, eventDir: outputDir, dataRoot: root, projectRoot: REPO,
    log: noopLog, trace: null,
  });

  assert.equal(outcome.status, 'Completed');

  const result = JSON.parse(fs.readFileSync(path.join(outputDir, 'result.json'), 'utf8'));
  assert.equal(result.status, 'Completed');
  assert.deepEqual(result.summary, ['fired: ok', 'report: ok']);
  assert.equal(result.metadata.event, 'schedule:demo-automation@2026-09-09T06:00:00.000Z');
  assert.match(result.metadata.module, /AUTOMATIONS[\\/]demo\.ts$/);

  // The graph engine's own durable account, from `recordDir` -- one directory per
  // run, because a `run-record.json` belongs to ONE runId.
  const record = JSON.parse(fs.readFileSync(result.metadata.runRecord, 'utf8'));
  assert.equal(record.status, 'complete');
  // ... and it lives in the automation's own folder, not beside the task.
  assert.equal(path.dirname(path.dirname(result.metadata.runRecord)), path.join(resolveAutomationSplitDir(root, 'demo'), 'runs'));
  assert.equal(path.dirname(result.metadata.runRecord), result.metadata.runFolder);

  // COST REACHES THE LEDGER. `updateDailyCost(costUsd)` was called with one
  // argument for a two-argument function until 2026-09-09, so every automation
  // run's cost was dropped into a log-only catch. A module run spends nothing, so
  // the assertion is that an ENTRY exists -- a gap in the ledger is
  // indistinguishable from "never ran".
  const ledger = JSON.parse(fs.readFileSync(path.join(root, 'MEMORY', 'daily_cost.json'), 'utf8'));
  assert.equal(ledger.session_count, 1);
  assert.equal(ledger.total_usd, 0);

  // AT MOST ONCE, on disk, keyed on the occurrence rather than the run.
  const slotDir = resolveAutomationSlotDir(root, 'demo', 'demo-automation');
  const writes = fs.readdirSync(path.join(slotDir, WRITES_DIR));
  assert.equal(writes.length, 1);
  const written = JSON.parse(fs.readFileSync(path.join(slotDir, WRITES_DIR, writes[0]), 'utf8'));
  assert.equal(written.key, 'demo|schedule:demo-automation@2026-09-09T06:00:00.000Z|report');
  assert.equal(written.summary, 'account is someone@example.com');

  // Re-running the SAME occurrence writes nothing new -- AND completes.
  //
  // The second assertion is the load-bearing one. Without it this test passed
  // while the re-run was dying on "run-record.json holds run X, but run Y was
  // requested" before touching a single node: "wrote nothing new" is what
  // at-most-once looks like and ALSO what a run that never started looks like.
  // The real fire path is what exposed it.
  const second = await runAutomationTask({
    task: taskFrom(taskPath),
    outputDir, eventDir: outputDir, dataRoot: root, projectRoot: REPO,
    log: noopLog, trace: null,
  });
  assert.equal(second.status, 'Completed', 'the re-run RAN; it was the sink that refused the write');
  assert.deepEqual(fs.readdirSync(path.join(slotDir, WRITES_DIR)), writes);
  const runFolders = fs.readdirSync(path.join(resolveAutomationSplitDir(root, 'demo'), 'runs'), { withFileTypes: true }).filter((e) => e.isDirectory());
  assert.equal(runFolders.length, 2, 'two runs, two records');
});

test('a module automation that fails still lands a result.json saying why', async (t) => {
  const { root, taskPath } = seedRoot({
    fixture: null,
    module: `
import { defineAutomation, workflow, trigger, step } from './engine.ts';
export default defineAutomation({
  id: 'demo', label: 'Demo',
  build() {
    return workflow('demo', 'Demo', [
      trigger('fired'),
      step('boom', { after: ['fired'] }, async () => { throw new Error('the capability died'); }),
    ]);
  },
});
`,
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const outputDir = path.join(root, 'TASKS', 'demo-automation_output');
  fs.mkdirSync(outputDir, { recursive: true });

  const outcome = await runAutomationTask({
    task: taskFrom(taskPath), outputDir, eventDir: outputDir,
    dataRoot: root, projectRoot: REPO, log: noopLog, trace: null,
  });

  assert.equal(outcome.status, 'Failed');
  const result = JSON.parse(fs.readFileSync(path.join(outputDir, 'result.json'), 'utf8'));
  assert.equal(result.status, 'Failed');
  assert.match(result.failureReason, /the capability died/);
});

// ---------------------------------------------------------------------------
// TYPED NODES through the SAME path the supervisor uses.
// ---------------------------------------------------------------------------

const edge = (from, to, port) => ({ from, to, ...(port === undefined ? {} : { port }) });

/**
 * trigger -> prep(set) -> check(if) -true-> each(for-each) -each-> tag(set) -> each
 *                                   \-false-> none            each -done-> fin(set)
 * Built ONLY from typed nodes: no bodies.ts anywhere.
 */
const TYPED_LOOP = {
  id: 'demo',
  label: 'Demo',
  nodes: [
    { id: 'wake', kind: 'trigger' },
    { id: 'prep', kind: 'step', type: 'set', config: { fields: { items: '{{ trigger.people }}', tag: 'vip', when: '{{ today }}' } } },
    { id: 'check', kind: 'branch', type: 'if', outputs: ['true', 'false'], config: { combinator: 'and', conditions: [{ left: '{{ prep.items | length }}', op: 'gt', right: 0 }] } },
    { id: 'each', kind: 'loop', type: 'for-each', outputs: ['done', 'each'], config: { list: '{{ prep.items }}' } },
    { id: 'tag', kind: 'step', type: 'set', config: { fields: { label: '{{ item.name }}-{{ prep.tag }}' } } },
    { id: 'fin', kind: 'step', type: 'set', config: { fields: { n: '{{ prep.items | length }}', labels: '{{ each }}' } } },
    { id: 'none', kind: 'step', type: 'set', config: { fields: { note: 'nobody' } } },
  ],
  edges: [
    edge('wake', 'prep'), edge('prep', 'check'),
    edge('check', 'each', 0), edge('check', 'none', 1),
    edge('each', 'tag', 1), edge('tag', 'each'),
    edge('each', 'fin', 0),
  ],
};

/** A data root holding the typed split automation `demo`, and the event that fires it. */
function seedTyped(t, graph, payload) {
  const { root, taskPath } = seedRoot({ fixture: null });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(resolveAutomationsDir(root), 'demo');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'graph.json'), JSON.stringify(graph), 'utf8');
  const outputDir = path.join(root, 'TASKS', 'demo-automation_output');
  fs.mkdirSync(path.join(outputDir, '_input'), { recursive: true });
  fs.writeFileSync(path.join(outputDir, '_input', 'event.json'), JSON.stringify({ type: 'webhook', ...payload }), 'utf8');
  approvePlan({ dataRoot: root, name: 'demo', taskName: 'demo-automation.md' });
  return { root, taskPath, outputDir };
}

const PEOPLE = { people: [{ name: 'Ann' }, { name: 'Bo' }, { name: 'Cy' }] };

function nodeOutputsOf(result) {
  // The executor writes `node-outputs.json` beside every run-record.json.
  const file = path.join(path.dirname(result.metadata.runRecord), 'node-outputs.json');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

test('a split automation built ONLY from typed nodes runs through runAutomationTask, references resolved', async (t) => {
  const { root, taskPath, outputDir } = seedTyped(t, TYPED_LOOP, PEOPLE);
  const outcome = await runAutomationTask({
    task: taskFrom(taskPath), outputDir, eventDir: outputDir, dataRoot: root, projectRoot: REPO,
    log: noopLog, trace: null,
  });
  assert.equal(outcome.status, 'Completed');
  const result = JSON.parse(fs.readFileSync(path.join(outputDir, 'result.json'), 'utf8'));
  assert.equal(result.status, 'Completed');
  assert.match(result.metadata.module, /AUTOMATIONS[\\/]demo[\\/]graph\.json$/);

  const recorded = JSON.stringify(nodeOutputsOf(result));
  // the trigger payload reached a node three hops away, and the loop item reached its body
  assert.match(recorded, /Ann-vip/);
  assert.match(recorded, /Bo-vip/);
  assert.match(recorded, /Cy-vip/);
  assert.match(recorded, new RegExp(`"when":"${new Date().toISOString().slice(0, 4)}-`), '{{ today }} resolved to a date');
  assert.equal(recorded.includes('{{'), false, 'no unresolved reference survived into any output');
  assert.deepEqual(result.summary.filter((l) => l.startsWith('none:')), ['none: blocked']);
});

test('a typed run that FAILS leaves onRunSuccess callbacks unrun; a run that succeeds runs them once, after', async (t) => {
  const ran = [];
  // A pre-seeded callback list: whatever is in `callbacks` is what the runner runs on success.
  const withSpy = (label) => (args) => {
    const made = createNodeEnv(args);
    made.callbacks.push(async () => { ran.push(label); });
    return made;
  };

  const ok = seedTyped(t, TYPED_LOOP, PEOPLE);
  await runAutomationTask({
    task: taskFrom(ok.taskPath), outputDir: ok.outputDir, eventDir: ok.outputDir, dataRoot: ok.root, projectRoot: REPO,
    log: noopLog, trace: null, makeNodeEnv: withSpy('after-success'),
  });
  assert.deepEqual(ran, ['after-success']);

  // The same graph, but a node reads a key that does not exist: the run throws.
  const broken = {
    ...TYPED_LOOP,
    nodes: TYPED_LOOP.nodes.map((n) => (n.id === 'prep' ? { ...n, config: { fields: { items: '{{ trigger.nobody }}' } } } : n)),
  };
  const bad = seedTyped(t, broken, PEOPLE);
  const failed = await runAutomationTask({
    task: taskFrom(bad.taskPath), outputDir: bad.outputDir, eventDir: bad.outputDir, dataRoot: bad.root, projectRoot: REPO,
    log: noopLog, trace: null, makeNodeEnv: withSpy('after-failure'),
  });
  assert.equal(failed.status, 'Failed');
  assert.deepEqual(ran, ['after-success'], 'a failed run must not record success');
  const result = JSON.parse(fs.readFileSync(path.join(bad.outputDir, 'result.json'), 'utf8'));
  assert.match(result.failureReason, /trigger\.nobody/);
});

test('a callback that throws fails the task loudly, naming why it matters', async (t) => {
  const { root, taskPath, outputDir } = seedTyped(t, TYPED_LOOP, PEOPLE);
  const outcome = await runAutomationTask({
    task: taskFrom(taskPath), outputDir, eventDir: outputDir, dataRoot: root, projectRoot: REPO,
    log: noopLog, trace: null,
    makeNodeEnv: (args) => {
      const made = createNodeEnv(args);
      made.callbacks.push(async () => { throw new Error('disk full'); });
      return made;
    },
  });
  assert.equal(outcome.status, 'Failed');
  const result = JSON.parse(fs.readFileSync(path.join(outputDir, 'result.json'), 'utf8'));
  assert.match(result.failureReason, /recording its success failed: disk full/);
});
