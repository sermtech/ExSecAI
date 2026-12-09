/**
 * LIVE smoke: a GATED workflow on the graph engine, with a real LLM judge.
 *
 * The companion to `live-graph-workflow.mjs`, which proved a branch can drive a
 * real Ralph loop but ran no gate. `gate-body.ts` had never met the real
 * `evaluateGate`, which spawns `pi` with the evaluator persona and parses a JSON
 * verdict out of its output -- so the whole judge / rejection / remediation /
 * retry path was untested against anything but an injected verdict.
 *
 *   node --import tsx/esm test/manual/live-graph-gate.mjs
 *
 * WHAT THIS ASSERTS, and what it deliberately does not. It asserts the ENGINE
 * handled the verdict correctly -- that a verdict was obtained at all, that the
 * gate reached a terminal status rather than being left mid-judgement, that the
 * phase recorded a reason, and that a REJECTION wrote the remediation that makes
 * a retry do work. It does NOT assert the judge said "pass": the judge sees only
 * a file listing and a progress tail (`gate-evaluator.js:183-203`), so its
 * verdict is a property of the model, not of this engine. A run that is rejected
 * and correctly retried is a PASS here.
 *
 * Writes ONLY into a fresh temp directory. Never touches D:\ExSecAI-Data.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { runGraphWorkflow } from '../../scripts/supervisor/workflow-graph-runner.js';
import { RalphLoopService } from '../../scripts/dashboard/server/lib/ralph-loop-service.js';

const MODEL = 'zen_bridge/big-pickle';
const SENTINEL = 'GRAPH ENGINE OK';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-gate-'));
const configDir = path.join(root, 'CONFIG');
const dir = path.join(root, 'WORKFLOWS', 'live-gate-smoke');
const branchDir = path.join(dir, 'branches', 'branch-1a');

fs.mkdirSync(path.join(configDir, 'ralph-loops'), { recursive: true });
fs.mkdirSync(branchDir, { recursive: true });
fs.mkdirSync(path.join(dir, 'agents'), { recursive: true });

// The judge's persona. Kept blunt: it can see a FILE LISTING and a progress
// tail, nothing else, so the criterion below is phrased against what it can
// actually observe rather than against file contents it never opens.
fs.writeFileSync(path.join(dir, 'agents', 'gate-1.md'), [
  'You are a strict quality gate evaluator for a single-branch phase.',
  'You can see each branch\'s file listing and the last 30 lines of its progress log.',
  'Judge ONLY the criteria you are given, using ONLY that evidence.',
].join('\n'), 'utf8');

const workflow = {
  id: 'wf_live_gate_smoke',
  name: 'Live Gate Smoke',
  version: 2,
  engine: 'graph',
  model: MODEL,
  maxParallelBranches: 1,
  parallelPhases: false,
  phases: [{
    id: 'phase-1',
    name: 'Write and judge',
    dependsOn: [],
    branches: [{
      id: 'branch-1a',
      name: 'Writer',
      agent: 'pi',
      agentPersona: null,
      prdFile: 'branches/branch-1a/prd.md',
      maxIterations: 3,
    }],
    gate: {
      id: 'gate-1',
      evaluator: 'agents/gate-1.md',
      criteria: ['The branch produced a file named output.md'],
      actionOnFail: 'retry_branch',
      // ONE retry. Each attempt costs a Ralph run plus a judge call, and an
      // unbounded budget on a live smoke is how a test bills someone.
      maxRetries: 1,
    },
  }],
};

fs.writeFileSync(path.join(dir, 'workflow.json'), JSON.stringify(workflow, null, 2), 'utf8');
fs.writeFileSync(path.join(branchDir, 'prd.md'), [
  '# PRD: Writer',
  '',
  '## Overview',
  'A single trivial deliverable, used to prove the gated path end to end.',
  '',
  '### US-1: Write the sentinel file [Priority: 1]',
  `- [ ] Create a file named \`output.md\` in this directory whose entire contents are exactly the line: ${SENTINEL}`,
  '',
].join('\n'), 'utf8');

console.log(`[gate] root     ${root}`);
console.log(`[gate] model    ${MODEL}`);
console.log('[gate] starting -- a real Ralph loop AND a real LLM judge, expect minutes\n');

const started = Date.now();
const state = await runGraphWorkflow(dir, new RalphLoopService(configDir, root), {
  projectRoot: process.cwd(),          // so safeSpawn can resolve the repo-local `pi`
  entry: { commands: [] },
  onPhaseComplete: (id) => console.log(`[gate] phase complete: ${id}`),
});

const secs = ((Date.now() - started) / 1000).toFixed(1);
const ps = state.phases['phase-1'];
const bs = ps.branches['branch-1a'];

console.log(`\n[gate] finished in ${secs}s`);
console.log(`[gate] workflow   : ${state.status}${state.haltReason ? ` (${state.haltReason})` : ''}`);
console.log(`[gate] phase-1    : ${ps.status} / stoppedBy=${ps.stoppedBy ?? '(none)'}`);
console.log(`[gate] branch-1a  : ${bs.status} / loop=${bs.ralphLoopId ?? '(none)'}`);
console.log(`[gate] gate       : status=${ps.gate.status} retries=${ps.gate.retries} attempts=${ps.gate.attempts.length}`);
for (const [i, a] of ps.gate.attempts.entries()) {
  console.log(`[gate]   attempt ${i + 1}: ${a.verdict}${a.failedCriteria?.length ? ` (failed: ${a.failedCriteria.join('; ')})` : ''}`);
}

const files = fs.readdirSync(branchDir).sort();
console.log(`[gate] branch dir : ${files.join(', ')}`);

// --- What the ENGINE had to get right ------------------------------------
const verdictObtained = ps.gate.attempts.length > 0;
const gateTerminal = ps.gate.status === 'passed' || ps.gate.status === 'failed';
const phaseHasReason = Boolean(ps.stoppedBy);
const workflowTerminal = state.status === 'complete' || state.status === 'halted';

// A rejection must have written the channel that makes a retry do work; ralph
// exits "nothing to do" otherwise and the gate re-scores identical bytes.
const wasRejected = ps.gate.attempts.some((a) => a.verdict === 'fail');
const prd = fs.readFileSync(path.join(branchDir, 'prd.md'), 'utf8');
const remediationOk = !wasRejected || (files.some((f) => f.startsWith('gate-feedback-')) && /### US-GATE-\d+:/.test(prd));

const checks = [
  ['a verdict was obtained', verdictObtained],
  ['the gate reached a terminal status, not left mid-judgement', gateTerminal],
  ['the phase recorded why it ended', phaseHasReason],
  ['the workflow reached a terminal status', workflowTerminal],
  [`remediation written for a rejection (rejected=${wasRejected})`, remediationOk],
];

console.log('');
for (const [label, ok] of checks) console.log(`[gate] ${ok ? 'PASS' : 'FAIL'}  ${label}`);

const ok = checks.every(([, c]) => c);
console.log(`\n[gate] RESULT: ${ok ? 'PASS' : 'FAIL'}`);
console.log(`[gate] artifacts left at ${root}`);
process.exit(ok ? 0 : 1);
