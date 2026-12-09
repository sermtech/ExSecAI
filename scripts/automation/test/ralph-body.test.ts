/**
 * A workflow branch as a step body, against a fake `loopService`.
 *
 * The fake is shaped exactly like the host's own
 * (`test/workflow-orchestrator.test.js#createMockLoopService`): five methods,
 * `createLoop` returning `{ id, ...opts, status: 'idle' }`. It is rebuilt here
 * rather than imported because `AGENTS.md` forbids importing from `scripts/`.
 *
 * The backoff test matters more than it looks. The host's own test for it
 * (`test/workflow-orchestrator.test.js:530-556`) asserts only `restarts === 1`
 * and never reads `restartAfter`, so the base, the factor and the jitter are
 * pinned by nothing over there. If this engine is to behave identically, the
 * pin has to live somewhere, and this is somewhere.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_BRANCH_RESTARTS,
  RESTART_BASE_MS,
  ralphBody,
  restartDelayMs,
  type LoopConfig,
  type LoopService,
  type RalphResult,
} from '../src/host/ralph-body.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { compileWorkflow, type HostBranch, type HostWorkflow } from '../src/host/compile-workflow.ts';
import { execute, type Bodies } from '../src/run/execute.ts';
import type { Ctx } from '../src/graph/contracts.ts';

const BRANCH: HostBranch = {
  id: 'branch-1a',
  name: 'Biblical Commentary',
  agent: 'pi',
  agentPersona: 'agents/biblical-scholar.md',
  maxIterations: 15,
  timeout: 1800000,
};

const DIR = 'E:/wf/lecture';
// PLATFORM FORM, not a hardcoded slash string. `ralphBody` builds a branch
// directory with `node:path` so it lands in the registry the same way the host's
// `startBranch` writes it; hardcoding `/` here is what let a Windows-only reuse
// failure sit undetected -- the fixture agreed with the bug by construction.
const BRANCH_DIR = join(DIR, 'branches', 'branch-1a');

function ctx(signal: AbortSignal = new AbortController().signal): Ctx {
  return {
    runId: 'run-1',
    event: { id: 'evt-1', at: '2026-09-09T00:00:00.000Z', payload: null },
    inputs: {},
    key: (stepId: string) => `a|evt-1|${stepId}`,
    config: {},
    signal,
    upstream: {},
    loop: null,
  };
}

interface Fake extends LoopService {
  readonly calls: string[];
  /** The status `getLoop` reports, one per call, then the last repeats. */
  statuses: string[];
}

function fakeLoopService(statuses: string[], seed: LoopConfig[] = []): Fake {
  const loops = [...seed];
  let nextId = 1;
  const calls: string[] = [];
  let polls = 0;

  return {
    calls,
    statuses,
    createLoop(options) {
      calls.push('createLoop');
      // VALIDATES LIKE THE REAL SERVICE, and that is the point of this block.
      // The permissive version of this fake accepted any options at all and
      // handed back a loop -- so it certified a body that never passed the spec
      // content, and every `_create*Loop` refuses without it
      // (`ralph-loop-service.js:522, 614`: "name, directory, and prdContent are
      // required"). A live run found it in 0.0 seconds; 160 green tests did not.
      // A fake more permissive than the thing it stands in for certifies nothing.
      const required = ['name', 'directory'];
      const mode = (options['mode'] as string) || 'prd';
      const contentField = mode === 'goal' ? 'goalContent'
        : mode === 'evolve' ? 'evolveContent'
          : 'prdContent';
      for (const field of [...required, contentField]) {
        if (!options[field]) {
          throw new Error(`name, directory, and ${contentField} are required`);
        }
      }
      const loop: LoopConfig = {
        id: `loop-${nextId++}`,
        status: 'idle',
        directory: options['directory'] as string,
      };
      loops.push(loop);
      return loop;
    },
    startLoop(id) {
      calls.push(`startLoop:${id}`);
      return { ok: true };
    },
    stopLoop(id) {
      calls.push(`stopLoop:${id}`);
      return { ok: true };
    },
    updateLoop(id) {
      calls.push(`updateLoop:${id}`);
      return { ok: true };
    },
    getLoop(id) {
      calls.push('getLoop');
      const status = statuses[Math.min(polls, statuses.length - 1)] ?? 'complete';
      polls += 1;
      return { id, status, directory: BRANCH_DIR, cost: { total: 0.25 } };
    },
    listLoops() {
      calls.push('listLoops');
      return loops;
    },
  };
}

/** No real waiting: record what WOULD have been waited and continue. */
function recordingSleep(waits: number[]) {
  return async (ms: number, signal: AbortSignal) => {
    if (signal.aborted) throw signal.reason;
    waits.push(ms);
  };
}

test('a branch with no loop yet is created, started, and polled to completion', async () => {
  const fake = fakeLoopService(['running', 'running', 'complete']);
  const waits: number[] = [];
  const body = ralphBody(BRANCH, {
    loopService: fake,
    workflowDir: DIR,
    sleep: recordingSleep(waits),
  });

  const result = (await body(ctx())) as RalphResult;

  assert.equal(result.loopId, 'loop-1');
  assert.equal(result.directory, BRANCH_DIR);
  assert.equal(result.restarts, 0);
  assert.equal(result.cost, 0.25, 'cost is reported upward');
  assert.deepEqual(fake.calls.slice(0, 3), ['listLoops', 'createLoop', 'startLoop:loop-1']);
  assert.deepEqual(waits, [5000, 5000], 'polled at the host default, twice');
});

test('an existing loop for the same directory is reused, and NOT touched while running', async () => {
  // `startBranch:157-160`: updateLoop throws 409 mid-run, so a running branch
  // keeps its old config until it stops.
  const running = fakeLoopService(['complete'], [{ id: 'loop-9', status: 'running', directory: BRANCH_DIR }]);
  await ralphBody(BRANCH, { loopService: running, workflowDir: DIR, sleep: recordingSleep([]) })(ctx());
  assert.ok(!running.calls.some((c) => c.startsWith('updateLoop')), 'a running loop is left alone');
  assert.ok(!running.calls.some((c) => c === 'createLoop'), 'and not duplicated');

  // Not running: identity is re-applied first, then it is started.
  const idle = fakeLoopService(['complete'], [{ id: 'loop-9', status: 'idle', directory: BRANCH_DIR }]);
  await ralphBody(BRANCH, { loopService: idle, workflowDir: DIR, sleep: recordingSleep([]) })(ctx());
  assert.deepEqual(idle.calls.slice(0, 3), ['listLoops', 'updateLoop:loop-9', 'startLoop:loop-9']);
});

test('a loop the HOST registered is reused, separators and all', async () => {
  // FOUND BY RUNNING THE OWNER'S REAL `test` WORKFLOW (stage 6 criterion 1). The
  // host writes `loop.directory` with `path.join`, which on Windows is
  // `...\branches\branch-1a`. `ralph-body.ts` built its own with a hand-rolled
  // `join` that emits `/`, and compared the two with `===` -- so on Windows the
  // reuse lookup could NEVER match a loop the host had registered. Every branch
  // that had run before fell through to `createLoop` and died on
  // "Directory already has a Ralph loop (ralph-loop.json exists)".
  //
  // The existing reuse test above could not see it: its fixture directory is
  // `E:/wf/lecture`, written in the engine's own dialect, so both sides agreed by
  // construction. A fixture that speaks only your own dialect cannot catch a
  // dialect mismatch.
  //
  // The comment on that `join` argued the opposite -- that normalising "could
  // stop a reused loop matching". On Windows the forward-slash join is what
  // guaranteed it never matched.
  const hostDir = 'E:\\wf\\lecture';
  const hostBranchDir = 'E:\\wf\\lecture\\branches\\branch-1a';

  const fake = fakeLoopService(['complete'], [{ id: 'loop-host', status: 'idle', directory: hostBranchDir }]);
  await ralphBody(BRANCH, { loopService: fake, workflowDir: hostDir, sleep: recordingSleep([]) })(ctx());

  assert.ok(!fake.calls.includes('createLoop'), 'the host\'s loop was reused, not duplicated');
  assert.deepEqual(fake.calls.slice(0, 3), ['listLoops', 'updateLoop:loop-host', 'startLoop:loop-host']);
});

test('a dead loop is restarted on the host backoff, then fails permanently', async () => {
  for (const dead of ['failed', 'idle']) {
    const fake = fakeLoopService([dead]);
    const waits: number[] = [];
    const body = ralphBody(BRANCH, {
      loopService: fake,
      workflowDir: DIR,
      sleep: recordingSleep(waits),
      random: () => 0, // no jitter, so the schedule is exact
    });

    await assert.rejects(
      () => body(ctx()),
      new RegExp(`failed permanently after ${MAX_BRANCH_RESTARTS} restart attempts`),
      `a loop reporting "${dead}" is dead`,
    );

    // 5000 * 2^0, 2^1, 2^2 -- three restarts, then it gives up.
    assert.deepEqual(waits, [5000, 10000, 20000], `backoff schedule for "${dead}"`);
    const starts = fake.calls.filter((c) => c === 'startLoop:loop-1').length;
    assert.equal(starts, 1 + MAX_BRANCH_RESTARTS, 'one launch plus three restarts');
  }
});

test('the backoff formula is the host formula, jitter included', () => {
  // `workflow-orchestrator.js#awaitBranches:199-201`. Pinned here because the host's own test
  // never reads the value it is named for.
  assert.equal(restartDelayMs(0, () => 0), RESTART_BASE_MS);
  assert.equal(restartDelayMs(1, () => 0), 10000);
  assert.equal(restartDelayMs(2, () => 0), 20000);

  // Jitter is up to 50% ON TOP, never a reduction.
  assert.equal(restartDelayMs(0, () => 1), 7500);
  assert.equal(restartDelayMs(2, () => 1), 30000);
  for (const r of [0, 1, 2]) {
    const base = RESTART_BASE_MS * 2 ** r;
    const value = restartDelayMs(r, () => 0.37);
    assert.ok(value >= base && value <= base * 1.5, `restart ${r} within [base, 1.5x base]`);
  }

  // There is no cap. The host has no `Math.min` and neither does this.
  assert.equal(restartDelayMs(10, () => 0), RESTART_BASE_MS * 1024);
});

test('a vanished loop record fails the branch at once, with no restart', async () => {
  // `awaitBranches:382-386` -- there is nothing left to restart.
  const fake = fakeLoopService(['running']);
  const waits: number[] = [];
  const throwing: LoopService = {
    ...fake,
    getLoop() {
      throw new Error('404 loop not found');
    },
  };

  await assert.rejects(
    () => ralphBody(BRANCH, { loopService: throwing, workflowDir: DIR, sleep: recordingSleep(waits) })(ctx()),
    /loop not found/,
  );
  assert.deepEqual(waits, [], 'no backoff was spent on a loop that does not exist');
});

test('stopping the run stops the external loop instead of abandoning it', async () => {
  const fake = fakeLoopService(['running']);
  const controller = new AbortController();
  const reason = new Error('operator stopped it');

  const body = ralphBody(BRANCH, {
    loopService: fake,
    workflowDir: DIR,
    // Abort DURING the poll wait, which is where a real branch spends its hours.
    sleep: async (_ms, signal) => {
      controller.abort(reason);
      if (signal.aborted) throw signal.reason;
    },
  });

  await assert.rejects(() => body(ctx(controller.signal)), /operator stopped it/);
  assert.ok(
    fake.calls.includes('stopLoop:loop-1'),
    'the Ralph process is stopped, not left running with nothing to collect',
  );
});

test('END TO END: the lecture workflow runs on real Ralph bodies', async () => {
  // The whole fold in one test. A real `workflow.json` is compiled to a graph,
  // every branch gets the body that drives its Ralph loop, and the executor runs
  // it -- no orchestrator involved. What the host's `runWorkflow` would have
  // done to `loopService`, this does.
  const source = JSON.parse(
    readFileSync(join(import.meta.dirname, '..', '.references', 'workflows-export', 'lecture.json'), 'utf8'),
  ) as HostWorkflow;
  const graph = compileWorkflow(source);

  const created: string[] = [];
  const started: string[] = [];
  let nextId = 1;
  const loops = new Map<string, LoopConfig>();
  const service: LoopService = {
    createLoop(options) {
      const directory = options['directory'] as string;
      const loop: LoopConfig = { id: `loop-${nextId++}`, status: 'complete', directory };
      loops.set(loop.id, loop);
      created.push(directory);
      return loop;
    },
    startLoop(id) {
      started.push(loops.get(id)!.directory!);
      return { ok: true };
    },
    stopLoop: () => ({ ok: true }),
    updateLoop: () => ({ ok: true }),
    getLoop: (id) => loops.get(id)!,
    listLoops: () => [...loops.values()],
  };

  const bodies: Bodies = {};
  const gateInputs: Record<string, unknown[]> = {};
  for (const phase of source.phases) {
    for (const branch of phase.branches) {
      bodies[branch.id] = ralphBody(branch, {
        loopService: service,
        workflowDir: 'E:/wf/lecture',
        sleep: async () => {},
      });
    }
    if (phase.gate) {
      const gateId = phase.gate.id;
      bodies[gateId] = async (c) => {
        gateInputs[gateId] = Object.values(c.inputs);
        return { verdict: 'pass' };
      };
    }
  }

  const result = await execute(
    { id: graph.id, label: graph.label, decls: [], graph },
    bodies,
    ctx().event,
    'run-lecture',
    {},
  );

  const branches = source.phases.flatMap((p) => p.branches.map((b) => b.id));
  assert.equal(branches.length, 12);
  assert.equal(created.length, 12, 'one Ralph loop per branch, none duplicated');
  assert.deepEqual(started, created, 'each was started exactly once, in creation order');
  assert.deepEqual(
    created.map((d) => d.split(/[\\/]/).pop()),
    branches,
    'the directories are the branch directories, in dependency order',
  );

  // Every gate received its own branches' RalphResults, not a placeholder.
  for (const phase of source.phases) {
    if (!phase.gate) continue;
    const seen = gateInputs[phase.gate.id] as RalphResult[];
    assert.equal(seen.length, phase.branches.length);
    assert.deepEqual(
      // EITHER SEPARATOR: `ralphBody` builds branch directories with `node:path`,
      // so this is `\` on Windows and `/` elsewhere.
      seen.map((r) => r.directory.split(/[\\/]/).pop()),
      phase.branches.map((b) => b.id),
      `${phase.gate.id} saw its own branches, in order`,
    );
  }

  for (const phase of source.phases) {
    assert.equal(result.outcomes[phase.id], 'ok', `${phase.id} ok`);
  }
});

test('an already-aborted run never starts the loop at all', async () => {
  const controller = new AbortController();
  controller.abort(new Error('stopped before we began'));
  const fake = fakeLoopService(['running']);

  await assert.rejects(
    () => ralphBody(BRANCH, { loopService: fake, workflowDir: DIR })(ctx(controller.signal)),
    /stopped before we began/,
  );
  assert.deepEqual(fake.calls, [], 'nothing was created, started or polled');
});
