/**
 * Run a graph workflow, ANNOUNCE when it is genuinely mid-branch, then hang, so
 * a parent test can kill -9 this process and leave on disk exactly what a real
 * crash leaves.
 *
 * WHY A CHILD PROCESS AND NOT A SIMULATED ONE. Boot reconcile
 * (`workflow-lifecycle.js#reconcileWorkflows`) only fires on a
 * `workflow-state.json` that reads `running`, and a clean stop never leaves one
 * -- `runGraphWorkflow` writes `halted` on its way out. So every other test,
 * including the RESUME one, walks straight past the reconcile path. The only way
 * to produce a genuine zombie is for the writer to die without unwinding, and
 * hand-writing the files instead would be a fake more permissive than the real
 * thing: it would assert the shape I believe the engine leaves, not the shape it
 * leaves.
 *
 * WHY THE READINESS CHECK LIVES HERE AND NOT IN THE PARENT. It started in the
 * parent, polling both JSON files every 5ms, and that POLLING BROKE THE RUN:
 * `atomicWriteJson` finishes with `renameSync(tmp, file)`, and on Windows a
 * rename over a file another PROCESS has open fails with EPERM. The executor
 * surfaced that as a node failure and the workflow halted `phase_failed` before
 * the parent ever saw the shape it was waiting for. Reading from inside this
 * process cannot collide: `readFileSync` and `renameSync` are both synchronous,
 * so on one thread they can never interleave. The observer must not perturb the
 * thing it observes.
 *
 * The loop service never reports a terminal status, so `ralph-body.ts` polls
 * forever and the process stays mid-branch until the parent kills it.
 *
 * Usage: node --import <tsx/esm url> graph-workflow-crash-child.mjs <workflow-dir>
 * Prints exactly one line to stdout, `READY`, when the zombie shape exists.
 */

import fs from 'node:fs';
import path from 'node:path';

import { runGraphWorkflow } from '../../scripts/supervisor/workflow-graph-runner.js';

const dir = process.argv[2];
if (!dir) {
  throw new Error('usage: graph-workflow-crash-child.mjs <workflow-dir>');
}

let nextId = 1;
const loops = new Map();

const loopService = {
  createLoop(options) {
    const loop = { id: `loop-${nextId++}`, ...options, status: 'running' };
    loops.set(loop.id, loop);
    return loop;
  },
  startLoop: () => ({ ok: true }),
  stopLoop: () => ({ ok: true }),
  updateLoop: () => ({ ok: true }),
  getLoop: (id) => loops.get(id) ?? { id, status: 'running' },
  listLoops: () => [...loops.values()],
};

const stateFile = path.join(dir, 'workflow-state.json');
const recordFile = path.join(dir, 'run-record.json');

/**
 * The full crash shape, and ALL of it.
 *
 * The Ralph loop id is stamped the instant the loop is created, but the branch's
 * `running` arrives on the next projection tick -- so announcing on the loop id
 * alone lands a tick early, in the WEAKER shape where the branch still reads
 * `pending`. `reconcileBranchStatuses` only touches branches reading `running`,
 * so a kill there would leave the parent reconciling nothing.
 */
function ready() {
  if (!fs.existsSync(stateFile) || !fs.existsSync(recordFile)) return false;
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  const record = JSON.parse(fs.readFileSync(recordFile, 'utf8'));
  const bs = state.phases['phase-1'].branches['branch-1a'];
  return state.status === 'running'
    && bs.status === 'running'
    && !!bs.ralphLoopId
    && record.nodes['phase-1/branch-1a'].status === 'running';
}

// NOT awaited: the announcement has to happen while the run is still going.
const run = runGraphWorkflow(dir, loopService, {
  projectRoot: dir,
  entry: { commands: [] },
  pollMs: 25,
  commandPollMs: 25,
});

// A run that ENDS has failed this fixture's purpose -- say so on stderr rather
// than exiting silently, which reads to the parent as an unexplained timeout.
run.then(
  (state) => {
    console.error(`[child] run ended before the kill: status=${state?.status} ` +
      `halt=${state?.haltReason} details=${JSON.stringify(state?.haltDetails)}`);
    process.exit(1);
  },
  (err) => {
    console.error(`[child] run threw before the kill: ${err?.stack ?? err}`);
    process.exit(1);
  },
);

const watch = setInterval(() => {
  if (!ready()) return;
  clearInterval(watch);
  console.log('READY');
}, 25);
