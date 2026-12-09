/**
 * LIVE smoke: one real workflow, on the graph engine, driving a REAL Ralph loop.
 *
 * MANUAL, and not part of `npm test`, for three reasons: it spends real model
 * tokens, it takes minutes rather than milliseconds, and it needs the zen bridge
 * up on localhost:8765. Every automated twin so far has used a fake
 * `loopService` and an injected verdict, so nothing had ever proved that
 * `runGraphWorkflow` can drive an actual coding agent to completion. This is the
 * acceptance criterion `INTEGRATION-PLAN.md` stage 5 asks for.
 *
 *   node --import tsx/esm test/manual/live-graph-workflow.mjs
 *
 * It writes ONLY into a fresh temp directory. It never touches D:\ExSecAI-Data.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { runGraphWorkflow } from '../../scripts/supervisor/workflow-graph-runner.js';
import { RalphLoopService } from '../../scripts/dashboard/server/lib/ralph-loop-service.js';

const MODEL = 'zen_bridge/big-pickle';
const SENTINEL = 'GRAPH ENGINE OK';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-graph-'));
const configDir = path.join(root, 'CONFIG');
const dir = path.join(root, 'WORKFLOWS', 'live-graph-smoke');
const branchDir = path.join(dir, 'branches', 'branch-1a');

fs.mkdirSync(path.join(configDir, 'ralph-loops'), { recursive: true });
fs.mkdirSync(branchDir, { recursive: true });

const workflow = {
  id: 'wf_live_graph_smoke',
  name: 'Live Graph Smoke',
  version: 2,
  engine: 'graph',            // <- the whole point
  model: MODEL,
  maxParallelBranches: 1,
  parallelPhases: false,
  phases: [{
    id: 'phase-1',
    name: 'Write the file',
    dependsOn: [],
    branches: [{
      id: 'branch-1a',
      name: 'Writer',
      agent: 'pi',
      agentPersona: null,
      prdFile: 'branches/branch-1a/prd.md',
      maxIterations: 3,
    }],
    // No gate. A gate spawns a SECOND real model call to judge the work; this
    // run is proving the branch path drives a real Ralph loop end to end, and
    // one variable at a time is the point of a smoke.
    gate: null,
  }],
};

fs.writeFileSync(path.join(dir, 'workflow.json'), JSON.stringify(workflow, null, 2), 'utf8');

// ONE story, ONE checkbox, and a deliverable a human can check by eye. Anything
// larger and a failure is ambiguous between "the engine is broken" and "the
// model did not finish the work".
fs.writeFileSync(path.join(branchDir, 'prd.md'), [
  '# PRD: Writer',
  '',
  '## Overview',
  'A single trivial deliverable, used to prove the workflow engine end to end.',
  '',
  '### US-1: Write the sentinel file [Priority: 1]',
  `- [ ] Create a file named \`output.md\` in this directory whose entire contents are exactly the line: ${SENTINEL}`,
  '',
  'Do not create any other file. Do not add commentary to output.md.',
  '',
].join('\n'), 'utf8');

console.log(`[live] root       ${root}`);
console.log(`[live] workflow   ${dir}`);
console.log(`[live] model      ${MODEL}`);
console.log('[live] starting -- this drives a real coding agent, expect minutes\n');

const started = Date.now();
const loopService = new RalphLoopService(configDir, root);

const state = await runGraphWorkflow(dir, loopService, {
  projectRoot: process.cwd(),
  entry: { commands: [] },
  onPhaseComplete: (id) => console.log(`[live] phase complete: ${id}`),
});

const secs = ((Date.now() - started) / 1000).toFixed(1);
console.log(`\n[live] finished in ${secs}s`);
console.log(`[live] workflow status : ${state.status}${state.haltReason ? ` (${state.haltReason})` : ''}`);
console.log(`[live] stoppedBy       : ${state.stoppedBy ?? '(none)'}`);

const ps = state.phases['phase-1'];
const bs = ps.branches['branch-1a'];
console.log(`[live] phase-1         : ${ps.status} / stoppedBy=${ps.stoppedBy ?? '(none)'}`);
console.log(`[live] branch-1a       : ${bs.status} / loop=${bs.ralphLoopId ?? '(none)'} / restarts=${bs.restarts ?? 0}`);
console.log(`[live] cost            : $${(state.cost?.total ?? 0).toFixed(4)}`);

const recordPath = path.join(dir, 'run-record.json');
if (fs.existsSync(recordPath)) {
  const record = JSON.parse(fs.readFileSync(recordPath, 'utf8'));
  console.log(`[live] run record      : ${record.status}, ${Object.keys(record.nodes).length} nodes`);
  for (const [key, node] of Object.entries(record.nodes)) {
    console.log(`[live]                   ${key} = ${node.status}`);
  }
} else {
  console.log('[live] run record      : MISSING');
}

const outputPath = path.join(branchDir, 'output.md');
const produced = fs.existsSync(outputPath) ? fs.readFileSync(outputPath, 'utf8') : null;
console.log(`\n[live] output.md       : ${produced === null ? 'MISSING' : JSON.stringify(produced)}`);

const wroteSentinel = produced !== null && produced.includes(SENTINEL);
const ok = state.status === 'complete' && bs.status === 'complete' && wroteSentinel;
console.log(`\n[live] RESULT: ${ok ? 'PASS' : 'FAIL'}  (status=${state.status}, branch=${bs.status}, sentinel=${wroteSentinel})`);
console.log(`[live] artifacts left at ${root}`);
process.exit(ok ? 0 : 1);
