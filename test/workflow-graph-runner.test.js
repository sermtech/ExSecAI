/**
 * `runGraphWorkflow` -- the adapter that makes the folded engine reachable.
 *
 * `test/automation-equivalence.test.js` proves the two ENGINES agree on what they
 * ask `loopService` to do. This file covers the layer above that: the drop-in
 * runner, its `entry.commands` control plane, and the projection onto
 * `workflow-state.json` that every existing reader depends on.
 *
 * Two of these tests close gaps the equivalence gate names as uncovered -- pause
 * / play, and the state a control command leaves behind.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { runGraphWorkflow } from '../scripts/supervisor/workflow-graph-runner.js';
import { WorkflowService } from '../scripts/dashboard/server/lib/workflow-service.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORPUS = path.join(HERE, '..', 'scripts', 'automation', '.references', 'workflows-export');

function mockLoopService() {
  let nextId = 1;
  const loops = new Map();
  const created = [];
  const started = [];
  const stopped = [];
  return {
    created, started, stopped,
    createLoop(options) {
      const loop = { id: `loop-${nextId++}`, ...options, status: 'complete' };
      loops.set(loop.id, loop);
      created.push(path.basename(options.directory));
      return loop;
    },
    startLoop(id) { started.push(path.basename(loops.get(id).directory)); return { ok: true }; },
    stopLoop(id) { stopped.push(path.basename(loops.get(id)?.directory ?? id)); return { ok: true }; },
    updateLoop: () => ({ ok: true }),
    getLoop: (id) => loops.get(id) ?? { id, status: 'complete' },
    listLoops: () => [...loops.values()],
  };
}

function tempWorkflow(fixture, transform = (w) => w) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graph-runner-'));
  const source = transform(JSON.parse(fs.readFileSync(path.join(CORPUS, fixture), 'utf8')));
  fs.writeFileSync(path.join(dir, 'workflow.json'), JSON.stringify(source, null, 2), 'utf8');
  for (const phase of source.phases) {
    for (const branch of phase.branches) {
      const branchDir = path.join(dir, 'branches', branch.id);
      fs.mkdirSync(branchDir, { recursive: true });
      fs.writeFileSync(path.join(branchDir, 'prd.md'), `# PRD: ${branch.name}\n\n## Overview\nx\n`, 'utf8');
    }
  }
  return { dir, source };
}

const stripGates = (w) => ({ ...w, phases: w.phases.map((p) => ({ ...p, gate: null })) });

function readState(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'workflow-state.json'), 'utf8'));
}

/** Statuses only -- timestamps and ids legitimately differ between engines. */
function statusShape(state, source) {
  const shape = { status: state.status, phases: {} };
  for (const phase of source.phases) {
    shape.phases[phase.id] = {
      status: state.phases[phase.id].status,
      branches: Object.fromEntries(
        phase.branches.map((b) => [b.id, state.phases[phase.id].branches[b.id].status]),
      ),
    };
  }
  return shape;
}

async function waitFor(predicate, what, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (predicate()) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

const cmd = (type, branchId) => ({
  type, branchId, resolve: () => {}, reject: () => {},
});

/**
 * WHAT THE LEGACY ENGINE DID, recorded on 2026-09-10 before it was deleted.
 *
 * These two tests compared the two engines live. With one engine there is
 * nothing to compare against, so the legacy engine's answer is FROZEN here as
 * the expectation instead of being recomputed. That keeps the coverage the
 * twins bought -- a regression still fails -- and stops the file importing a
 * module that no longer exists.
 *
 * Captured from `runWorkflow` on `lecture.json` with gates stripped.
 */
const LEGACY_LECTURE_ORDER = Object.freeze([
  'branch-1a', 'branch-1b', 'branch-1c',
  'branch-3a', 'branch-3b', 'branch-3c', 'branch-3d',
  'branch-4a',
  'branch-2a', 'branch-2b', 'branch-2c', 'branch-2d',
]);

const LEGACY_LECTURE_SHAPE = Object.freeze({
  status: 'complete',
  phases: {
    'phase-1': { status: 'complete', branches: { 'branch-1a': 'complete', 'branch-1b': 'complete', 'branch-1c': 'complete' } },
    'phase-3': { status: 'complete', branches: { 'branch-3a': 'complete', 'branch-3b': 'complete', 'branch-3c': 'complete', 'branch-3d': 'complete' } },
    'phase-4': { status: 'complete', branches: { 'branch-4a': 'complete' } },
    'phase-2': { status: 'complete', branches: { 'branch-2a': 'complete', 'branch-2b': 'complete', 'branch-2c': 'complete', 'branch-2d': 'complete' } },
  },
});

test('the graph runner leaves the workflow-state.json shape the legacy engine left', async (t) => {
  // The projection is what every existing reader depends on -- the dashboard,
  // the REST API, the resume path in `WorkflowService.startWorkflow`. If it
  // diverges, the fold breaks the UI without breaking a single engine test.
  const graph = tempWorkflow('lecture.json', stripGates);
  t.after(() => fs.rmSync(graph.dir, { recursive: true, force: true }));

  const graphService = mockLoopService();
  await runGraphWorkflow(graph.dir, graphService, {
    projectRoot: graph.dir,
    entry: { commands: [] },
    pollMs: 1,
    commandPollMs: 5,
  });

  assert.deepEqual(graphService.created, [...LEGACY_LECTURE_ORDER], 'the same branches ran, in order');
  assert.deepEqual(
    statusShape(readState(graph.dir), graph.source),
    LEGACY_LECTURE_SHAPE,
    'the state file the dashboard reads',
  );
  assert.equal(readState(graph.dir).status, 'complete');

  // And the graph engine additionally leaves its own durable record.
  assert.ok(fs.existsSync(path.join(graph.dir, 'run-record.json')), 'run-record.json');
});

test('a WORKFLOW-LEVEL model reaches every branch', async (t) => {
  // A silent, corpus-confirmed divergence found by the criterion-2 audit.
  //
  // The legacy engine passed the workflow's model down -- `startPendingBranches`
  // called `startBranch(..., { model: workflow?.model })` and
  // `workflow-branch-launcher.js#resolveBranchIdentity` resolves
  // `opts.model || branch.model || null`, so a workflow-level model OVERRIDES
  // the branch's. The graph runner called `ralphBody(branch, {...})` without it
  // and `ralph-body.ts` read `branch.model` alone, so the workflow's model was
  // dropped and every branch fell back to the loop's default.
  //
  // NOT THEORETICAL: `test.json`, one of the five live workflows, sets `model`
  // at the top level and no branch model at all. This repo has been burned by
  // exactly this shape before -- "a branch repointed at a working provider came
  // back up on the dead one".
  const MODEL = 'llama-swap/bartowski/Ornith-1.0-9B-Q5_K_L';   // the value test.json really sets
  const graph = tempWorkflow('e2e-topology-test.json', (w) => ({ ...w, model: MODEL }));
  t.after(() => fs.rmSync(graph.dir, { recursive: true, force: true }));

  const graphService = mockLoopService();
  await runGraphWorkflow(graph.dir, graphService, {
    projectRoot: graph.dir, entry: { commands: [] }, pollMs: 1, commandPollMs: 5,
  });

  assert.deepEqual(
    graphService.listLoops().map((l) => l.model),
    [MODEL, MODEL, MODEL, MODEL],
    'every branch got the workflow-level model',
  );
});

test('a queued stop halts the run and is reflected in the state file', async (t) => {
  const graph = tempWorkflow('e2e-topology-test.json');
  t.after(() => fs.rmSync(graph.dir, { recursive: true, force: true }));

  // Stopped at the same observable moment the equivalence twin uses: the instant
  // the first Ralph loop is created.
  const entry = { commands: [] };
  const service = mockLoopService();
  const create = service.createLoop.bind(service);
  service.createLoop = (options) => {
    const loop = create(options);
    entry.commands.push(cmd('stop_workflow'));
    return loop;
  };

  const state = await runGraphWorkflow(graph.dir, service, {
    projectRoot: graph.dir, entry, pollMs: 1, commandPollMs: 5,
  });

  assert.equal(state.status, 'halted');
  // The host's own word, so a folded run record reads the same either way.
  assert.equal(state.haltReason, 'user_stopped');
  assert.deepEqual(service.created, ['branch-1a'], 'no later phase started');
  assert.deepEqual(service.stopped, ['branch-1a'], 'the live loop was collected, not abandoned');
  assert.equal(readState(graph.dir).status, 'halted', 'and it is on disk');
});

test('PAUSE holds a branch, is visible on disk, and PLAY releases it', async (t) => {
  // The gap `INTEGRATION-PLAN.md` names as uncovered. `lecture.json` phase-1 has
  // three branches under `maxParallelBranches: 1`, so pausing branch-1b holds
  // the phase: branch-1c cannot start until it is released.
  const graph = tempWorkflow('lecture.json', stripGates);
  t.after(() => fs.rmSync(graph.dir, { recursive: true, force: true }));

  const entry = { commands: [cmd('pause_branch', 'branch-1b')] };
  const service = mockLoopService();

  const done = runGraphWorkflow(graph.dir, service, {
    projectRoot: graph.dir, entry, pollMs: 1, commandPollMs: 5,
  });

  // 1. The pause is OBSERVABLE. A held branch blocks inside `controller.settle()`
  //    before the executor writes `running`, so the run record still reads
  //    `pending` -- the runner asks the controller, or an operator would be shown
  //    a pause that appeared to do nothing.
  await waitFor(
    () => readState(graph.dir).phases['phase-1'].branches['branch-1b'].status === 'paused',
    'branch-1b to read paused on disk',
  );

  // 2. And it is a real hold, not a label: branch-1a ran, branch-1c is behind it.
  assert.ok(service.created.includes('branch-1a'), 'the branch before it ran');
  assert.ok(!service.created.includes('branch-1b'), 'the paused branch got no loop');
  assert.ok(!service.created.includes('branch-1c'), 'and nothing behind it ran either');

  // 3. Play releases it, and the run finishes.
  entry.commands.push(cmd('play_branch', 'branch-1b'));
  const state = await done;

  assert.equal(state.status, 'complete');
  assert.equal(service.created.length, 12, 'all twelve branches ran in the end');
  assert.deepEqual(
    service.created.slice(0, 3), ['branch-1a', 'branch-1b', 'branch-1c'],
    'the released branch kept its declaration order',
  );
  assert.equal(readState(graph.dir).phases['phase-1'].branches['branch-1b'].status, 'complete');
});

test('a queued skip means the branch is never launched, and the run still completes', async (t) => {
  const graph = tempWorkflow('lecture.json', stripGates);
  t.after(() => fs.rmSync(graph.dir, { recursive: true, force: true }));

  const service = mockLoopService();
  const state = await runGraphWorkflow(graph.dir, service, {
    projectRoot: graph.dir,
    entry: { commands: [cmd('skip_branch', 'branch-1b')] },
    pollMs: 1,
    commandPollMs: 5,
  });

  assert.equal(state.status, 'complete');
  assert.equal(service.created.length, 11);
  assert.ok(!service.created.includes('branch-1b'));
  assert.deepEqual(service.stopped, [], 'a skip is not a stop -- nothing was running to kill');
  // `skipped` is a DECISION and the projection must not launder it into
  // `upstream_failed`, which is the word for "nothing reached it".
  assert.equal(readState(graph.dir).phases['phase-1'].branches['branch-1b'].status, 'skipped');
});

test('stop_branch stops ONE branch and FAILS it, without stopping the run', async (t) => {
  // This was refused with a 501 until the controller gained `interrupt`, because
  // `signal` was run-wide: a body could be told "the run is over" and never
  // "just you, stop". The host's `stop_branch` transitions the branch to
  // `failed` (`workflow-commands.js:102`), and a failed branch stops its phase
  // with `branch_failed` -- so an interrupt is a node FAILURE here, not a
  // control stop, and the phase reacts exactly as if the branch had died.
  const graph = tempWorkflow('lecture.json', stripGates);
  t.after(() => fs.rmSync(graph.dir, { recursive: true, force: true }));

  // Issued once the branch HAS a loop, which is the case that needs the external
  // process collected. A stop aimed at a branch that has not started yet also
  // fails it, and stops nothing -- the host behaves the same way, because
  // `workflow-commands.js:99` only calls `stopLoop` for a running or paused one.
  const entry = { commands: [] };
  const service = mockLoopService();
  const create = service.createLoop.bind(service);
  service.createLoop = (options) => {
    const loop = create(options);
    if (path.basename(options.directory) === 'branch-1a') {
      entry.commands.push(cmd('stop_branch', 'branch-1a'));
    }
    return loop;
  };

  const state = await runGraphWorkflow(graph.dir, service, {
    projectRoot: graph.dir, entry, pollMs: 1, commandPollMs: 5,
  });

  // 1. The RUN did not stop for a control reason -- it failed, because a branch did.
  assert.notEqual(state.haltReason, 'user_stopped', 'stopping one branch is not stopping the run');
  const onDisk = readState(graph.dir);
  assert.equal(onDisk.phases['phase-1'].status, 'failed');
  assert.equal(onDisk.phases['phase-1'].stoppedBy, 'branch_failed', 'the host\'s word for exactly this');

  // 2. The external loop was collected. An operator stopping a branch must not
  //    leave a coding agent running.
  assert.deepEqual(service.stopped, ['branch-1a'], 'its loop was stopped, once');
});

test('PAUSE then STOP_BRANCH on the same branch does not wedge the run', async (t) => {
  // Two clicks in the dashboard, and before 2026-09-09 they hung the workflow.
  // `controller.interrupt` fired the node's signal but never released the paused
  // waiter, so the branch sat inside `settle()` forever -- and a paused node has
  // no body yet to receive that signal. Only stopping the WHOLE workflow got it
  // back. `skip` had solved the identical problem two methods away, with a
  // comment saying a waiter nothing releases wedges the run forever.
  //
  // The host has always been able to say this: `paused -> failed` is legal in
  // `workflow-fsm.js` and `workflow-commands.js` stop_branch does exactly that
  // to a paused branch.
  const graph = tempWorkflow('lecture.json', stripGates);
  t.after(() => fs.rmSync(graph.dir, { recursive: true, force: true }));

  const entry = { commands: [cmd('pause_branch', 'branch-1b')] };
  const service = mockLoopService();

  const done = runGraphWorkflow(graph.dir, service, {
    projectRoot: graph.dir, entry, pollMs: 1, commandPollMs: 5,
  });

  await waitFor(
    () => readState(graph.dir).phases['phase-1'].branches['branch-1b'].status === 'paused',
    'branch-1b to be held',
  );
  entry.commands.push(cmd('stop_branch', 'branch-1b'));

  // The whole point: this await used to never return.
  const state = await done;

  const bs = readState(graph.dir).phases['phase-1'].branches['branch-1b'];
  assert.equal(bs.status, 'failed', 'stopping a paused branch fails it, as the host does');
  assert.notEqual(state.haltReason, 'user_stopped', 'the RUN was not stopped, only the branch');
  assert.ok(!service.created.includes('branch-1b'), 'a branch stopped while held never got a loop');
});

test('SKIP_PHASE skips a phase and lets the REST OF THE RUN carry on', async (t) => {
  // Also refused until the controller could say which kind of skip was meant.
  // The host marks the phase complete and continues; this engine's default kills
  // every successor, so folding them would have stranded the rest of the run --
  // silently, which is the worst way to lose a phase.
  //
  // `lecture.json`'s phases form a chain (1 -> 3 -> 4 -> 2), so skipping phase-1
  // is the sharpest case: if the skip did not propagate, NOTHING else would run.
  const graph = tempWorkflow('lecture.json', stripGates);
  t.after(() => fs.rmSync(graph.dir, { recursive: true, force: true }));

  fs.writeFileSync(path.join(graph.dir, 'steering.md'), '# notes\nSKIP_PHASE phase-1\n', 'utf8');

  const service = mockLoopService();
  const state = await runGraphWorkflow(graph.dir, service, {
    projectRoot: graph.dir, entry: { commands: [] }, pollMs: 1, commandPollMs: 5,
  });

  assert.equal(state.status, 'complete', 'the run finished');
  assert.equal(service.created.length, 9, 'phase-1\'s three branches were skipped, the other nine ran');
  for (const id of ['branch-1a', 'branch-1b', 'branch-1c']) {
    assert.ok(!service.created.includes(id), `${id} never ran`);
  }
  const onDisk = readState(graph.dir);
  assert.equal(onDisk.phases['phase-1'].status, 'skipped');
  for (const id of ['phase-3', 'phase-4', 'phase-2']) {
    assert.equal(onDisk.phases[id].status, 'complete', `${id} still ran`);
  }
});

test('a failed phase leaves the SAME status word the host would, per schedule', async (t) => {
  // THE HOST'S TWO MODES DISAGREE WITH EACH OTHER: a failed phase leaves
  // `halted` on the sequential path (`workflow-orchestrator.js#runWorkflow:726-728`) and
  // `failed` on the concurrent one (`#runPhasesConcurrently:641-643`). The runner wrote `halted` in
  // both, so it diverged from the host on every `parallelPhases: true` workflow.
  // Reproducing the host's own inconsistency is the job -- the delete gate is
  // equivalence, not tidiness.
  const dead = () => {
    const service = mockLoopService();
    service.getLoop = (id) => ({ id, status: 'failed' });
    return service;
  };

  for (const [parallelPhases, expected] of [[false, 'halted'], [true, 'failed']]) {
    const graph = tempWorkflow('e2e-topology-test.json', (w) => ({ ...w, parallelPhases }));
    t.after(() => fs.rmSync(graph.dir, { recursive: true, force: true }));

    const state = await runGraphWorkflow(graph.dir, dead(), {
      projectRoot: graph.dir,
      entry: { commands: [] },
      pollMs: 1,
      commandPollMs: 5,
      // The ralph body restarts a dead loop three times with a real backoff
      // (5s, 10s, 20s), which this test has no reason to sit through.
      sleep: async () => {},
    });

    assert.equal(state.status, expected, `parallelPhases: ${parallelPhases}`);
    assert.equal(state.haltReason, 'phase_failed');
  }
});

test('a command the branch\'s state forbids is REFUSED, exactly as the host refuses it', async (t) => {
  // `workflow-commands.js` runs every branch command through
  // `transition(BRANCH_TRANSITIONS, ...)` first, so pausing a `complete` branch
  // is rejected. The controller has no such check -- it is a control plane, not
  // a state machine -- so without one the runner answered `{ok:true}` to
  // commands the host refuses and the caller believed something had happened.
  const graph = tempWorkflow('lecture.json', stripGates);
  t.after(() => fs.rmSync(graph.dir, { recursive: true, force: true }));

  const answered = [];
  const record = (type, branchId) => ({
    type, branchId,
    resolve: (v) => answered.push([type, 'resolve', v]),
    reject: (e) => answered.push([type, 'reject', e.message]),
  });

  // The case only the FSM can catch, and the one the legacy test names: a
  // command aimed at a branch that has already COMPLETED. The controller cannot
  // refuse it -- it has no idea the work finished -- so without the FSM check
  // this resolved `{ok: true}` and the caller believed the branch was paused.
  //
  // `branch-1c` is held RUNNING so the workflow is still alive when the command
  // arrives. Without that the run ends first and the command is answered by the
  // end-of-run sweep instead, which tests a different thing.
  const entry = { commands: [] };
  const held = { release: false };
  const service = mockLoopService();
  const baseGet = service.getLoop.bind(service);
  service.getLoop = (id) => {
    const loop = baseGet(id);
    const isHeld = loop.directory && path.basename(loop.directory) === 'branch-1c';
    return isHeld && !held.release ? { ...loop, status: 'running' } : loop;
  };

  const done = runGraphWorkflow(graph.dir, service, {
    projectRoot: graph.dir, entry, pollMs: 1, commandPollMs: 5,
  });

  await waitFor(
    () => (readState(graph.dir).phases['phase-1']?.branches['branch-1a']?.status) === 'complete',
    'branch-1a to complete',
  );
  entry.commands.push(record('pause_branch', 'branch-1a'));
  entry.commands.push({
    type: 'no_such_command',
    resolve: () => {},
    reject: (e) => answered.push(['unknown', 'reject', e.message]),
  });
  await waitFor(() => answered.length >= 2, 'both commands to be answered');
  held.release = true;
  await done;

  const paused = answered.find(([type]) => type === 'pause_branch');
  assert.ok(paused, 'the pause was answered at all');
  assert.equal(paused[1], 'reject', 'a completed branch cannot be paused');
  assert.match(paused[2], /Invalid branch transition: complete -> paused/, 'and says so in the host\'s words');

  const unknown = answered.find(([type]) => type === 'unknown');
  assert.ok(unknown, 'the unknown command was answered');
  assert.match(unknown[2], /Unknown command type/);
});

test('a control command this engine cannot honour is REFUSED, never answered ok', async (t) => {
  // Two defects the criterion-2 audit found, both the same shape and both the
  // one this rail names most often: a control that exists and is wrong.
  //
  //   play_branch on a COMPLETE (or failed) branch -- the host restarts it. Here
  //     `controller.resume` is a no-op on a node that was never paused, so the
  //     caller was told `{ok: true}` and nothing whatever happened.
  //   skip_branch on a RUNNING branch -- the host marks it skipped and stops its
  //     loop. Here the controller is consulted at `settle()`, BEFORE a body runs,
  //     so the branch ran to completion, reported `complete`, and left its coding
  //     agent going while the operator believed it was skipped.
  //
  // Both now refuse with 501, which is the holding position this file already
  // took for `stop_branch` and `SKIP_PHASE` before the controller could express
  // them. A refusal an operator can see beats a success that did nothing.
  const graph = tempWorkflow('lecture.json', stripGates);
  t.after(() => fs.rmSync(graph.dir, { recursive: true, force: true }));

  const answered = [];
  const record = (type, branchId) => ({
    type, branchId,
    resolve: (v) => answered.push([type, 'resolve', v]),
    reject: (e) => answered.push([type, 'reject', e.message, e.status]),
  });

  // branch-1c is held RUNNING so the workflow is still alive when the commands
  // arrive, and so there is a genuinely running branch to aim the skip at.
  const entry = { commands: [] };
  const held = { release: false };
  const service = mockLoopService();
  const baseGet = service.getLoop.bind(service);
  service.getLoop = (id) => {
    const loop = baseGet(id);
    const isHeld = loop.directory && path.basename(loop.directory) === 'branch-1c';
    return isHeld && !held.release ? { ...loop, status: 'running' } : loop;
  };

  const done = runGraphWorkflow(graph.dir, service, {
    projectRoot: graph.dir, entry, pollMs: 1, commandPollMs: 5,
  });

  await waitFor(
    () => readState(graph.dir).phases['phase-1'].branches['branch-1a'].status === 'complete',
    'branch-1a to complete',
  );
  entry.commands.push(record('play_branch', 'branch-1a'));    // complete -> nothing to resume
  entry.commands.push(record('skip_branch', 'branch-1c'));    // already running -> too late to skip
  await waitFor(() => answered.length >= 2, 'both commands to be answered');
  held.release = true;
  await done;

  const play = answered.find(([type]) => type === 'play_branch');
  assert.equal(play[1], 'reject', 'play on a branch that is not paused must not claim success');
  assert.equal(play[3], 501);
  assert.match(play[2], /not paused/i);

  const skip = answered.find(([type]) => type === 'skip_branch');
  assert.equal(skip[1], 'reject', 'skip on a branch that has already started must not claim success');
  assert.equal(skip[3], 501);
  assert.match(skip[2], /already started/i);

  // And the refusal is honest in the other direction too: branch-1c really did
  // keep running rather than being quietly skipped.
  assert.equal(readState(graph.dir).phases['phase-1'].branches['branch-1c'].status, 'complete');
});

test('a stop marks the RUNNING branches failed, which the run record cannot say', async (t) => {
  // An abort is a control error and deliberately NOT a node failure, so those
  // nodes stay `running` in the record. Projecting that verbatim reported a
  // stopped workflow as still working. `workflow-commands.js:36-40` marks them
  // failed; so does this.
  const graph = tempWorkflow('e2e-topology-test.json');
  t.after(() => fs.rmSync(graph.dir, { recursive: true, force: true }));

  const entry = { commands: [] };
  const service = mockLoopService();
  const create = service.createLoop.bind(service);
  service.createLoop = (options) => {
    const loop = create(options);
    entry.commands.push(cmd('stop_workflow'));
    return loop;
  };
  // Hold the branch in `running` so the stop lands while it is genuinely live.
  service.getLoop = (id) => ({ id, status: 'running', directory: `${graph.dir}/branches/branch-1a` });

  const state = await runGraphWorkflow(graph.dir, service, {
    projectRoot: graph.dir, entry, pollMs: 1, commandPollMs: 5,
  });

  assert.equal(state.status, 'halted');
  const bs = readState(graph.dir).phases['phase-1'].branches['branch-1a'];
  assert.equal(bs.status, 'failed', 'a stopped branch is not left reading as running');
  assert.ok(bs.completedAt, 'and it is stamped');
});

test('an unknown branch id is reported, not silently dropped', async (t) => {
  const graph = tempWorkflow('e2e-topology-test.json');
  t.after(() => fs.rmSync(graph.dir, { recursive: true, force: true }));

  const rejected = [];
  const entry = {
    commands: [{
      type: 'pause_branch', branchId: 'no-such-branch',
      resolve: () => {}, reject: (err) => rejected.push(err),
    }],
  };

  await runGraphWorkflow(graph.dir, mockLoopService(), {
    projectRoot: graph.dir, entry, pollMs: 1, commandPollMs: 5,
  });

  assert.equal(rejected.length, 1);
  assert.match(rejected[0].message, /Branch not found/);
});

test('a completed workflow is not re-run', async (t) => {
  const graph = tempWorkflow('e2e-topology-test.json');
  t.after(() => fs.rmSync(graph.dir, { recursive: true, force: true }));

  const first = mockLoopService();
  await runGraphWorkflow(graph.dir, first, {
    projectRoot: graph.dir, entry: { commands: [] }, pollMs: 1, commandPollMs: 5,
  });
  assert.equal(first.created.length, 4);

  const second = mockLoopService();
  const state = await runGraphWorkflow(graph.dir, second, {
    projectRoot: graph.dir, entry: { commands: [] }, pollMs: 1, commandPollMs: 5,
  });

  assert.equal(state.status, 'complete');
  assert.deepEqual(second.created, [], 'the second call did nothing, exactly as runWorkflow does');
});

test('a command that outlives the run is ANSWERED, never left in the queue', async (t) => {
  // Every queued command carries a promise a caller is awaiting --
  // `WorkflowService.stopWorkflow` hands it straight to an HTTP handler. A
  // command left behind is therefore a request that hangs forever, which is
  // strictly worse than one that is refused. The already-complete path is the
  // sharpest case: it does no work at all, so nothing else would drain it.
  const graph = tempWorkflow('e2e-topology-test.json');
  t.after(() => fs.rmSync(graph.dir, { recursive: true, force: true }));

  await runGraphWorkflow(graph.dir, mockLoopService(), {
    projectRoot: graph.dir, entry: { commands: [] }, pollMs: 1, commandPollMs: 5,
  });

  const answered = [];
  const entry = {
    commands: [
      { type: 'stop_workflow', resolve: (v) => answered.push(['resolve', v]), reject: (e) => answered.push(['reject', e]) },
      { type: 'pause_branch', branchId: 'branch-1a', resolve: (v) => answered.push(['resolve', v]), reject: (e) => answered.push(['reject', e]) },
    ],
  };

  await runGraphWorkflow(graph.dir, mockLoopService(), {
    projectRoot: graph.dir, entry, pollMs: 1, commandPollMs: 5,
  });

  assert.equal(entry.commands.length, 0, 'the queue was emptied');
  assert.equal(answered.length, 2, 'both callers were answered');
  // A stop resolves: the run it wanted stopped is over, which is how
  // `WorkflowService.stopWorkflow` already treats an already-halted workflow.
  assert.deepEqual(answered[0], ['resolve', { ok: true }]);
  assert.equal(answered[1][0], 'reject');
  assert.match(answered[1][1].message, /no longer running/);
});

// ---------------------------------------------------------------------------
// The routing flag. `WorkflowService.startWorkflow` picks an engine; everything
// below that line is identical, which is the point of the drop-in signature.
// ---------------------------------------------------------------------------

/** A workflow small enough that the legacy engine's 5s branch poll costs one tick. */
function oneBranchWorkflow(engine) {
  return {
    id: `wf_route_${engine ?? 'default'}`,
    name: `Route ${engine ?? 'default'}`,
    version: 2,
    ...(engine ? { engine } : {}),
    phases: [{
      id: 'phase-1',
      name: 'Only',
      dependsOn: [],
      branches: [{ id: 'branch-1a', name: 'Only Branch', agent: 'pi', agentPersona: null, maxIterations: 5 }],
      gate: null,
    }],
  };
}

/**
 * Lay a workflow out under `<root>/WORKFLOWS/routed` WITHOUT constructing a
 * service. Separate from `serviceOn` because the boot-reconcile test below needs
 * the directory to exist, and to be crashed into, BEFORE the first
 * `WorkflowService` is built -- its constructor is the thing under test there.
 */
function layOutWorkflow(root, source) {
  const configDir = path.join(root, 'CONFIG');
  fs.mkdirSync(path.join(configDir, 'ralph-loops'), { recursive: true });
  const dir = path.join(root, 'WORKFLOWS', 'routed');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'workflow.json'), JSON.stringify(source, null, 2), 'utf8');
  for (const phase of source.phases) {
    for (const branch of phase.branches) {
      fs.mkdirSync(path.join(dir, 'branches', branch.id), { recursive: true });
      fs.writeFileSync(path.join(dir, 'branches', branch.id, 'prd.md'), '# PRD\n\nx\n', 'utf8');
    }
  }
  return { dir, configDir };
}

function serviceOn(root, source) {
  const { dir, configDir } = layOutWorkflow(root, source);
  const service = new WorkflowService(root, configDir);
  service.loopService = mockLoopService();   // never touch a real Ralph loop
  return { service, dir };
}

async function startAndSettle(service, source) {
  service.startWorkflow('routed');
  const entry = service._runningWorkflows.get(source.id);
  assert.ok(entry, 'the workflow was registered as running');
  await entry.promise;
}

test('EVERY workflow runs on the graph engine now, engine field or not', async (t) => {
  // This replaced two tests that asserted the opposite -- that an absent
  // `engine` routed to the legacy orchestrator, and that the API could switch
  // back and forth. Both were correct until the `INTEGRATION-PLAN.md` stage 6
  // delete gate passed on 2026-09-10 and the legacy engine stopped existing.
  //
  // `run-record.json` is still the discriminator: only the graph engine writes
  // one, so this cannot pass by accident.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'graph-route-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }));

  // NO ENGINE FIELD -- the shape of all five of the owner's live workflows.
  const source = oneBranchWorkflow(undefined);
  const { service, dir } = serviceOn(root, source);
  await startAndSettle(service, source);

  assert.equal(readState(dir).status, 'complete');
  assert.ok(
    fs.existsSync(path.join(dir, 'run-record.json')),
    'a workflow with no engine field ran on the graph engine',
  );
  assert.deepEqual(service.loopService.created, ['branch-1a']);

  // And the way BACK is refused rather than ignored: a control that still
  // accepted 'legacy' would read as if an engine were there to go back to.
  assert.throws(
    () => service.updateWorkflow('routed', { engine: 'legacy' }),
    (err) => err.status === 410,
  );
});

test('the Ralph loop id is written to disk, or a restart cannot collect the process', async (t) => {
  // `bs.ralphLoopId` is the ONLY handle anyone has on a running coding agent.
  // Four host paths read it -- boot reconcile, stopWorkflow's not-running path,
  // delete, and the client's link -- and all four were dead on a graph run,
  // because the id lived only in a closure inside the body.
  const graph = tempWorkflow('e2e-topology-test.json');
  t.after(() => fs.rmSync(graph.dir, { recursive: true, force: true }));

  const service = mockLoopService();
  await runGraphWorkflow(graph.dir, service, {
    projectRoot: graph.dir, entry: { commands: [] }, pollMs: 1, commandPollMs: 5,
  });

  const state = readState(graph.dir);
  for (const phase of graph.source.phases) {
    for (const branch of phase.branches) {
      const bs = state.phases[phase.id].branches[branch.id];
      assert.match(bs.ralphLoopId ?? '', /^loop-\d+$/, `${branch.id} recorded its loop`);
      assert.ok(bs.startedAt, `${branch.id} recorded when it started`);
    }
  }

  // Distinct loops, not one id smeared across every branch.
  const ids = graph.source.phases.flatMap((p) => p.branches.map((b) => state.phases[p.id].branches[b.id].ralphLoopId));
  assert.equal(new Set(ids).size, ids.length, 'one loop per branch');
});

test('a STOPPED run leaves the loop id on disk, so the not-running stop path can reach it', async (t) => {
  // The failure this closes: stop the workflow, restart the dashboard, and the
  // only thing that could still kill the external process is the id in this file.
  const graph = tempWorkflow('e2e-topology-test.json');
  t.after(() => fs.rmSync(graph.dir, { recursive: true, force: true }));

  const entry = { commands: [] };
  const service = mockLoopService();
  const create = service.createLoop.bind(service);
  service.createLoop = (options) => {
    const loop = create(options);
    entry.commands.push(cmd('stop_workflow'));
    return loop;
  };

  const state = await runGraphWorkflow(graph.dir, service, {
    projectRoot: graph.dir, entry, pollMs: 1, commandPollMs: 5,
  });

  assert.equal(state.status, 'halted');
  const onDisk = readState(graph.dir).phases['phase-1'].branches['branch-1a'];
  assert.match(onDisk.ralphLoopId ?? '', /^loop-\d+$/, 'the handle survived the stop');
});

test('RESUME: a STOPPED graph workflow can be started again and finishes the rest', async (t) => {
  // THE PATH AN OPERATOR ACTUALLY TAKES, and the one nothing else here covers:
  // stop a run, then press start again. Every other test in this file and every
  // equivalence twin runs a workflow exactly ONCE, so a run record that refuses
  // a second run was invisible to all of them.
  //
  // Driven through `WorkflowService` rather than the runner, because the reset
  // rules that make a restart legal live in `startWorkflow:404-435` -- testing
  // below them would mean reimplementing those rules in the test and then
  // asserting my own reimplementation.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'graph-resume-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }));

  const source = JSON.parse(fs.readFileSync(path.join(CORPUS, 'e2e-topology-test.json'), 'utf8'));
  source.engine = 'graph';
  const { service, dir } = serviceOn(root, source);

  // Stop the moment the first branch is created, so there is real work left.
  const create = service.loopService.createLoop.bind(service.loopService);
  service.loopService.createLoop = (options) => {
    const loop = create(options);
    service.stopWorkflow('routed');   // pushes onto the live entry's queue
    return loop;
  };
  await startAndSettle(service, source);

  assert.equal(readState(dir).status, 'halted', 'run 1 stopped');
  assert.equal(readState(dir).haltReason, 'user_stopped');
  assert.deepEqual(service.loopService.created, ['branch-1a'], 'and only got one branch in');

  // Run 2: a fresh service, as after a dashboard restart. No stop hook this time.
  const resumed = new WorkflowService(root, path.join(root, 'CONFIG'));
  resumed.loopService = mockLoopService();
  await startAndSettle(resumed, source);

  assert.equal(readState(dir).status, 'complete', 'the restart finished the workflow');
  assert.ok(
    resumed.loopService.created.length > 0,
    'and it actually ran work -- a resume that launches nothing is a dead workflow, not a resume',
  );
  for (const phase of source.phases) {
    assert.equal(readState(dir).phases[phase.id].status, 'complete', `${phase.id} completed`);
  }
});

test('BOOT RECONCILE: a graph run whose process DIED is collected at boot and resumes', async (t) => {
  // `INTEGRATION-PLAN.md` stage 6, criterion 4 -- the one the first three cannot
  // detect. Every other test here and every equivalence twin runs both engines to
  // completion inside ONE process, so nothing had ever asked what happens when
  // the process does not survive the run.
  //
  // The RESUME test above walks past this path rather than through it: a clean
  // stop leaves `workflow-state.json` reading `halted`, and
  // `workflow-lifecycle.js#reconcileWorkflows` skips anything that is not
  // `running`. Only a process that dies without unwinding leaves the zombie
  // reconcile exists for, so this kills a real child.
  //
  // WHAT WOULD FAIL WITHOUT RECONCILE, precisely: `workflow-service.js:432`
  // refuses a workflow whose persisted state says `running` with a 409, so the
  // crashed workflow would be permanently unstartable -- the same class of defect
  // as the run record that used to refuse a second run.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'graph-crash-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }));

  const source = JSON.parse(fs.readFileSync(path.join(CORPUS, 'e2e-topology-test.json'), 'utf8'));
  source.engine = 'graph';
  const { dir, configDir } = layOutWorkflow(root, source);

  // The loader is resolved to an ABSOLUTE file URL for the same reason
  // `supervisor/roots.js#supervisorArgv` does it: `--import` resolves against the
  // CHILD's cwd, and the runner imports `.ts` that plain node cannot load.
  const loader = pathToFileURL(createRequire(import.meta.url).resolve('tsx/esm')).href;
  const child = spawn(process.execPath, [
    '--import', loader,
    path.join(HERE, 'helpers', 'graph-workflow-crash-child.mjs'),
    dir,
  ], { cwd: HERE, stdio: ['ignore', 'pipe', 'pipe'] });

  // THE PARENT MUST NOT READ THE RUN DIRECTORY WHILE THE CHILD IS ALIVE.
  // The readiness check used to live here, polling both JSON files every 5ms,
  // and it BROKE THE RUN it was watching: `atomicWriteJson` ends with
  // `renameSync(tmp, file)`, and on Windows a rename over a file another PROCESS
  // holds open fails with EPERM. The executor surfaced that as a node failure
  // and the workflow halted `phase_failed` roughly 35s in, long before the shape
  // this was waiting for could appear. The child now announces `READY` on stdout
  // from inside its own process, where `readFileSync` and `renameSync` cannot
  // interleave.
  let childOut = '';
  let ready = false;
  child.stdout.on('data', (b) => {
    childOut += b.toString();
    if (childOut.includes('READY')) ready = true;
  });
  child.stderr.on('data', (b) => { childOut += b.toString(); });
  let childExit = null;
  child.on('exit', (code, signal) => { childExit = `exit=${code} signal=${signal}`; });
  // `childExit`, NOT `child.exitCode`. A process terminated by a signal leaves
  // `exitCode` null and reports itself in `signalCode` -- measured -- so
  // `exitCode === null` is still true after this test's own SIGKILL and the
  // guard never once refused. Harmless in practice (Node answers a kill on a
  // reaped child with false rather than reaching the OS), but a guard that is
  // always true is a control that exists and is wrong.
  t.after(() => { if (childExit === null) child.kill('SIGKILL'); });

  const recordFile = path.join(dir, 'run-record.json');
  const readRecord = () => JSON.parse(fs.readFileSync(recordFile, 'utf8'));

  // 60s for a step that takes well under a second on an idle machine. The
  // generosity is for the child's COLD START, not for the run: it loads the
  // whole strict-TypeScript automation subtree through tsx, and one full-suite
  // run -- where this competes with every other test file -- timed out at 30s
  // having produced no output at all. A test that fails because the box was busy
  // teaches nothing.
  try {
    await waitFor(() => ready || childExit !== null, 'the child to reach a live branch', 60000);
    assert.equal(childExit, null, 'the child exited instead of reaching a live branch');
  } catch (cause) {
    // The child's own output is the only account of why it never got there, and
    // it must be read AFTER the wait -- interpolating it into the message up
    // front reports an empty string whatever the child said.
    throw new Error(`${cause.message}\nchild ${childExit ?? 'still running'}:\n${childOut}`);
  }

  child.kill('SIGKILL');
  await once(child, 'exit');
  const crashed = readRecord();

  // 1. The crash left a genuine zombie -- asserted rather than assumed, because
  //    if the writer unwound cleanly this test would be reconciling nothing.
  const crashedState = readState(dir);
  assert.equal(crashedState.status, 'running', 'the state file still claims a live run');
  assert.equal(
    crashedState.phases['phase-1'].branches['branch-1a'].status, 'running',
    'and a branch still claims to be working',
  );
  assert.equal(crashed.status, 'running', 'so does the run record');

  // 2. BOOT. The constructor is the boot reconcile: it builds a real
  //    RalphLoopService, which knows nothing of the dead child's fabricated loop
  //    id, so the branch is reconciled to `failed` exactly as it would be in
  //    production for a loop that did not survive.
  const booted = new WorkflowService(root, configDir);
  const afterBoot = readState(dir);
  assert.equal(afterBoot.status, 'halted', 'the zombie was collected');
  assert.equal(
    afterBoot.phases['phase-1'].branches['branch-1a'].status, 'failed',
    'and its branch is no longer reported as working',
  );

  // 3. RESUME. From here it is the ordinary restart path, and the point is that
  //    it is reachable at all.
  booted.loopService = mockLoopService();
  await startAndSettle(booted, source);

  assert.equal(readState(dir).status, 'complete', 'the restart finished the workflow');
  assert.deepEqual(
    booted.loopService.created,
    ['branch-1a', 'branch-2a', 'branch-3a', 'branch-4a'],
    'every branch ran -- nothing had completed before the crash, so nothing may be skipped',
  );

  // 4. And the record is the record of a NEW run, not the dead one continued.
  //    `rearmRunRecord` refuses to graft one run's history onto another's, and
  //    the `resumed` event is what names the run that died.
  const resumedRecord = readRecord();
  assert.notEqual(resumedRecord.runId, crashed.runId, 'a new run id');
  assert.ok(
    resumedRecord.events.some((e) => e.type === 'resumed' && e.previousRunId === crashed.runId),
    'the record names the run it took over from',
  );
  for (const [key, node] of Object.entries(resumedRecord.nodes)) {
    assert.equal(node.status, 'ok', `${key} settled ok`);
  }
});

test('a gate rejection is projected as gate.retries, counted from the other end', async (t) => {
  // The subgraph records ATTEMPTS; the host records RETRIES. The projection is
  // the one place that translation happens, and getting it wrong would show the
  // operator a gate that had never retried.
  const graph = tempWorkflow('lecture.json', (w) => ({
    ...w,
    phases: w.phases.map((p, i) => (i === 0 ? p : { ...p, gate: null })),
  }));
  t.after(() => fs.rmSync(graph.dir, { recursive: true, force: true }));

  const script = ['fail', 'pass'];
  let i = 0;
  const state = await runGraphWorkflow(graph.dir, mockLoopService(), {
    projectRoot: graph.dir,
    entry: { commands: [] },
    pollMs: 1,
    commandPollMs: 5,
    evaluateGate: async () => ({
      verdict: script[Math.min(i++, script.length - 1)],
      reasoning: 'twin', criteriaResults: [], feedback: 'twin',
    }),
  });

  assert.equal(state.status, 'complete');
  const ps = readState(graph.dir).phases['phase-1'];
  assert.equal(ps.gate.retries, 1, 'one gate retry, as the host counts it');
  // And the retry did real work: the remediation story is what makes it so.
  const prd = fs.readFileSync(path.join(graph.dir, 'branches', 'branch-1a', 'prd.md'), 'utf8');
  assert.match(prd, /### US-GATE-1: Address gate feedback/);

  // THE GATE MUST NOT BE LEFT MID-JUDGEMENT. Nothing on the graph path wrote the
  // verdict back, so the phase kept whatever `gate.status` it was last given.
  // This test injects its own evaluator so it observes `pending`; in production
  // the real `evaluateGate` sets `evaluating` on the way in
  // (`gate-evaluator.js:177`) and `PhaseNode.tsx:56` renders that as
  // "evaluating...", so a finished phase showed as permanently judging.
  assert.equal(ps.gate.status, 'passed', 'the gate recorded its verdict');
  assert.equal(ps.gate.attempts.length, 2, 'and both attempts, the rejection and the pass');
  assert.deepEqual(ps.gate.attempts.map((a) => a.verdict), ['fail', 'pass']);
  assert.equal(ps.stoppedBy, 'gate_passed', 'a judge accepted this work, and the phase says so');
});

test('every terminal phase records WHY it ended, never just that it ended', async (t) => {
  // `workflow-stopped-by.test.js` pins this for the legacy engine: "NEVER leaves
  // a terminal phase without a reason". "the branches exited" is far weaker
  // evidence than "a gate assessed the work", and recording both as plain
  // `complete` leaves them indistinguishable afterwards.
  const graph = tempWorkflow('e2e-topology-test.json');   // four gate-free phases
  t.after(() => fs.rmSync(graph.dir, { recursive: true, force: true }));

  const state = await runGraphWorkflow(graph.dir, mockLoopService(), {
    projectRoot: graph.dir, entry: { commands: [] }, pollMs: 1, commandPollMs: 5,
  });

  assert.equal(state.status, 'complete');
  const onDisk = readState(graph.dir);
  for (const phase of graph.source.phases) {
    assert.equal(onDisk.phases[phase.id].stoppedBy, 'no_gate', `${phase.id} says no gate judged it`);
  }
  assert.equal(onDisk.stoppedBy, 'all_phases_complete');
});

test('a phase whose branches were all skipped says so, rather than claiming a gate passed', async (t) => {
  const graph = tempWorkflow('e2e-topology-test.json');
  t.after(() => fs.rmSync(graph.dir, { recursive: true, force: true }));

  await runGraphWorkflow(graph.dir, mockLoopService(), {
    projectRoot: graph.dir,
    entry: { commands: [cmd('skip_branch', 'branch-1a')] },
    pollMs: 1,
    commandPollMs: 5,
  });

  const onDisk = readState(graph.dir);
  assert.equal(onDisk.phases['phase-1'].stoppedBy, 'all_branches_skipped');
  assert.equal(onDisk.phases['phase-2'].stoppedBy, 'no_gate', 'the rest still ran');
});

// ---------------------------------------------------------------------------
// THE BUDGET IS NEVER SILENT (2026-09-11)
//
// `workflow-generator.js:100-101` writes `budget: null` with
// `budgetAction: 'halt'` into every workflow it creates, and `checkBudget`
// returns early unless `budget > 0`. So every generated workflow shipped a halt
// configured against no threshold -- a control that exists and is wrong, which
// reads as safety. Measured on the owner's real root: all four live workflows
// (lecture 11 branches, B 13, C 17, D 11) were in
// that state, and nothing anywhere said so.
//
// The fix is deliberately NOT a default number -- a threshold invented in code
// could halt a real lecture run half way through. It is that the answer is
// impossible to miss.
// ---------------------------------------------------------------------------

const setSetting = (dir, key, value) => {
  fs.mkdirSync(path.join(dir, 'CONFIG'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'CONFIG', 'advanced-settings.json'),
    JSON.stringify({ [key]: value }), 'utf8');
};
const logOf = (dir) => fs.readFileSync(path.join(dir, 'workflow.log'), 'utf8');

test('a workflow with NO budget says so in words, instead of implying a brake', async (t) => {
  const graph = tempWorkflow('e2e-topology-test.json', (w) => stripGates({ ...w, budget: null }));
  t.after(() => fs.rmSync(graph.dir, { recursive: true, force: true }));

  const state = await runGraphWorkflow(graph.dir, mockLoopService(), {
    projectRoot: graph.dir, entry: { commands: [] }, commandPollMs: 5,
  });

  const log = logOf(graph.dir);
  assert.match(log, /Budget: none/, 'the absence of a ceiling is stated, not left to be inferred');
  assert.match(log, /will not halt on cost/, 'and what that MEANS is spelled out');
  // NOT an instruction. The owner ruled on 2026-09-11 that he wants no ceiling,
  // so this is the normal case; telling him to set one on every run of every
  // workflow is how a line stops being read at all.
  assert.ok(!/Set `budget`/.test(log), 'and it does not nag about a decision already made');
  assert.equal(state.cost?.budget ?? null, null, 'no ceiling is in force');
});

test('workflow_budget_usd supplies a ceiling to a workflow that declares none', async (t) => {
  const graph = tempWorkflow('e2e-topology-test.json', (w) => stripGates({ ...w, budget: null }));
  t.after(() => fs.rmSync(graph.dir, { recursive: true, force: true }));
  setSetting(graph.dir, 'workflow_budget_usd', 5);

  const state = await runGraphWorkflow(graph.dir, mockLoopService(), {
    projectRoot: graph.dir, entry: { commands: [] }, commandPollMs: 5,
  });

  assert.equal(state.cost?.budget, 5, 'the setting became the run ceiling');
  assert.match(logOf(graph.dir), /Budget: \$5\.00 per run \(workflow_budget_usd setting\)/,
    'and the log says WHICH source it came from -- the two are not interchangeable to a reader');
});

test("a workflow's OWN budget beats the setting, and the log says which won", async (t) => {
  const graph = tempWorkflow('e2e-topology-test.json', (w) => stripGates({ ...w, budget: 3 }));
  t.after(() => fs.rmSync(graph.dir, { recursive: true, force: true }));
  setSetting(graph.dir, 'workflow_budget_usd', 5);

  const state = await runGraphWorkflow(graph.dir, mockLoopService(), {
    projectRoot: graph.dir, entry: { commands: [] }, commandPollMs: 5,
  });

  assert.equal(state.cost?.budget, 3, 'the per-workflow value wins');
  assert.match(logOf(graph.dir), /Budget: \$3\.00 per run \(workflow\.json\)/);
});

// ---------------------------------------------------------------------------
// GATE SPEND REACHES BOTH LEDGERS (2026-09-11)
//
// `gate-evaluator.js` runs an LLM judge and now reports what it cost
// (`test/workflow-gate-cost.test.js` covers the measurement itself). This is the
// half that makes the number MATTER: the per-run `state.cost` the budget brake
// reads, and `MEMORY/daily_cost.json`, which the supervisor's daily budget gate
// reads (`supervisor.js:527,1466,1572`). Before this, both counted Ralph branch
// spend only, so the owner's `lecture` -- four LLM gates per run, each retryable
// -- spent real money that neither ledger could see.
// ---------------------------------------------------------------------------

/** One gate, on phase-1; every other phase left gate-free. */
const oneGate = (w) => ({
  ...w,
  phases: w.phases.map((p, i) => (i === 0 ? p : { ...p, gate: null })),
});

const readDailyCost = (root) =>
  JSON.parse(fs.readFileSync(path.join(root, 'MEMORY', 'daily_cost.json'), 'utf8'));

test('a GATE\'S spend lands in state.cost, per phase and in the total', async (t) => {
  const graph = tempWorkflow('lecture.json', oneGate);
  t.after(() => fs.rmSync(graph.dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(graph.dir, 'MEMORY'), { recursive: true });

  const state = await runGraphWorkflow(graph.dir, mockLoopService(), {
    projectRoot: graph.dir,
    entry: { commands: [] },
    pollMs: 1,
    commandPollMs: 5,
    evaluateGate: async () => ({
      verdict: 'pass', reasoning: 'ok', criteriaResults: [], feedback: '', cost: 0.0125,
    }),
  });

  assert.equal(state.status, 'complete');
  assert.ok(Math.abs(state.cost.total - 0.0125) < 1e-12, `the run total, got ${state.cost.total}`);
  assert.ok(
    Math.abs(state.cost.byPhase['phase-1'] - 0.0125) < 1e-12,
    'charged to the phase whose gate spent it, not to the run at large',
  );
  // And it is on disk, because the dashboard reads the file and not this object.
  const onDisk = readState(graph.dir);
  assert.ok(Math.abs(onDisk.cost.total - 0.0125) < 1e-12, 'the state file agrees');
});

test('EVERY gate attempt is banked, so a retried gate is not counted once', async (t) => {
  // `actionOnFail: retry_branch` is what the owner's real workflows use, and a
  // rejected gate runs the judge again -- a second model call, a second charge.
  // Banking only the final verdict would under-report the exact runs that cost
  // the most.
  const graph = tempWorkflow('lecture.json', oneGate);
  t.after(() => fs.rmSync(graph.dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(graph.dir, 'MEMORY'), { recursive: true });

  const script = ['fail', 'pass'];
  let i = 0;
  const state = await runGraphWorkflow(graph.dir, mockLoopService(), {
    projectRoot: graph.dir,
    entry: { commands: [] },
    pollMs: 1,
    commandPollMs: 5,
    evaluateGate: async () => ({
      verdict: script[Math.min(i++, script.length - 1)],
      reasoning: 'twin', criteriaResults: [], feedback: 'twin', cost: 0.01,
    }),
  });

  assert.equal(state.status, 'complete');
  assert.equal(i, 2, 'the judge really did run twice');
  assert.ok(Math.abs(state.cost.total - 0.02) < 1e-12, `both attempts banked, got ${state.cost.total}`);
});

test('gate spend reaches MEMORY/daily_cost.json -- the DAILY ledger, with its memoryDir', async (t) => {
  // READ BACK FROM DISK, deliberately, rather than spying on the call. A spy
  // sees `updateDailyCost(cost, ...)` and cannot see a MISSING second argument:
  // `automation-task.js:356-370` records exactly that -- the one-argument call
  // lived for the whole life of the file, threw inside a log-only catch, and
  // every automation's cost vanished. Only the file proves the write happened.
  const graph = tempWorkflow('lecture.json', oneGate);
  t.after(() => fs.rmSync(graph.dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(graph.dir, 'MEMORY'), { recursive: true });

  const script = ['fail', 'pass'];
  let i = 0;
  await runGraphWorkflow(graph.dir, mockLoopService(), {
    projectRoot: graph.dir,
    entry: { commands: [] },
    pollMs: 1,
    commandPollMs: 5,
    evaluateGate: async () => ({
      verdict: script[Math.min(i++, script.length - 1)],
      reasoning: 'twin', criteriaResults: [], feedback: 'twin', cost: 0.01,
    }),
  });

  const ledger = readDailyCost(graph.dir);
  assert.equal(ledger.date, new Date().toISOString().slice(0, 10));
  assert.ok(Math.abs(ledger.total_usd - 0.02) < 1e-12, `the daily ledger, got ${ledger.total_usd}`);
  assert.equal(ledger.session_count, 2, 'one entry per gate call');
});

test('a gate that cost NOTHING writes nothing to either ledger', async (t) => {
  // A free local judge, or a cost read that failed, must not create a
  // daily_cost.json entry that says a call was made and charged.
  const graph = tempWorkflow('lecture.json', oneGate);
  t.after(() => fs.rmSync(graph.dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(graph.dir, 'MEMORY'), { recursive: true });

  const state = await runGraphWorkflow(graph.dir, mockLoopService(), {
    projectRoot: graph.dir,
    entry: { commands: [] },
    pollMs: 1,
    commandPollMs: 5,
    evaluateGate: async () => ({
      verdict: 'pass', reasoning: 'ok', criteriaResults: [], feedback: '', cost: 0,
    }),
  });

  assert.equal(state.status, 'complete');
  assert.equal(state.cost?.total ?? 0, 0);
  assert.ok(
    !fs.existsSync(path.join(graph.dir, 'MEMORY', 'daily_cost.json')),
    'a zero-cost gate does not touch the daily ledger',
  );
});

test('gate spend can trip the BUDGET BRAKE, which branch-only accounting never could', async (t) => {
  // The consequence of banking into `state.cost`, stated as a behaviour rather
  // than as a number in a file: a workflow whose gates are its expensive part
  // now halts on its ceiling. `checkBudget` reads `state.cost.total`, so before
  // this the four lecture gates could spend without limit under a budget that
  // looked enforced.
  const graph = tempWorkflow('lecture.json', (w) => ({ ...oneGate(w), budget: 0.05 }));
  t.after(() => fs.rmSync(graph.dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(graph.dir, 'MEMORY'), { recursive: true });

  const state = await runGraphWorkflow(graph.dir, mockLoopService(), {
    projectRoot: graph.dir,
    entry: { commands: [] },
    pollMs: 1,
    commandPollMs: 5,
    evaluateGate: async () => ({
      verdict: 'pass', reasoning: 'ok', criteriaResults: [], feedback: '', cost: 0.2,
    }),
  });

  assert.equal(state.status, 'halted');
  assert.equal(state.haltReason, 'budget_exceeded');
  assert.match(logOf(graph.dir), /Budget exceeded/);
});
