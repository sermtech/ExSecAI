/**
 * LIVE smoke: three SHAPES of workflow on the graph engine, driving real agents.
 *
 * MANUAL, never in `npm test`: it spends real model calls, takes minutes, and
 * needs the zen bridge up on localhost:8765.
 *
 *   node --import tsx/esm test/manual/live-graph-diverse.mjs [A|B|C]
 *
 * `live-graph-workflow.mjs` proves ONE linear gate-free branch. That leaves the
 * shapes below never once exercised against a real agent, and every one of them
 * is a code path an automated twin drives with a fake `loopService`:
 *
 *   A  PARALLEL FAN-IN. Two independent phases that must genuinely OVERLAP, then
 *      a third that must wait for both. Concurrency plus `dependsOn`, live.
 *   B  A MECHANICAL GATE. `verify.cmd` with NO criteria, which passes the phase
 *      on an exit code and never calls a judge -- so it must record
 *      `verify_passed`, not `gate_passed`. The stage 6 audit flagged that
 *      attribution as unasserted on the graph side.
 *   C  GOAL MODE. Every live run so far has been `prd` mode. A goal branch reads
 *      `goal.md` and is handed `goalContent`, a different field on a different
 *      RalphLoopService path.
 *
 * Each scenario is deliberately TINY -- one sentence of work per branch -- so a
 * failure is unambiguously the engine rather than the model running out of road.
 *
 * It writes ONLY into fresh temp directories. It never touches D:\ExSecAI-Data.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { runGraphWorkflow } from '../../scripts/supervisor/workflow-graph-runner.js';
import { RalphLoopService } from '../../scripts/dashboard/server/lib/ralph-loop-service.js';

const MODEL = 'zen_bridge/big-pickle';
const only = (process.argv[2] || '').toUpperCase();

function newRoot(tag) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `live-${tag}-`));
  fs.mkdirSync(path.join(root, 'CONFIG', 'ralph-loops'), { recursive: true });
  return root;
}

/** One story, one checkbox, one file. */
function prd(name, sentinel) {
  return [
    `# PRD: ${name}`,
    '',
    '## Overview',
    'A single trivial deliverable, proving the engine end to end.',
    '',
    '### US-1: Write the sentinel file [Priority: 1]',
    `- [ ] Create a file named \`output.md\` in this directory whose entire contents are exactly the line: ${sentinel}`,
    '',
    'Do not create any other file. Do not add commentary to output.md.',
    '',
  ].join('\n');
}

function writeWorkflow(root, folder, workflow, branchFiles) {
  const dir = path.join(root, 'WORKFLOWS', folder);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'workflow.json'), JSON.stringify(workflow, null, 2), 'utf8');
  for (const [branchId, files] of Object.entries(branchFiles)) {
    const bd = path.join(dir, 'branches', branchId);
    fs.mkdirSync(bd, { recursive: true });
    for (const [file, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(bd, file), content, 'utf8');
    }
  }
  return dir;
}

const branch = (id, name, extra = {}) => ({
  id, name, agent: 'pi', agentPersona: null,
  prdFile: `branches/${id}/prd.md`, maxIterations: 3, ...extra,
});

async function run(dir, root, opts = {}) {
  const started = Date.now();
  const loopService = new RalphLoopService(path.join(root, 'CONFIG'), root);
  const state = await runGraphWorkflow(dir, loopService, {
    projectRoot: process.cwd(),
    entry: { commands: [] },
    onPhaseComplete: (id) => console.log(`  [phase complete] ${id}`),
    ...opts,
  });
  return { state, secs: ((Date.now() - started) / 1000).toFixed(1), loopService };
}

const results = [];
function report(tag, title, ok, detail) {
  results.push({ tag, title, ok, detail });
  console.log(`\n[${tag}] RESULT: ${ok ? 'PASS' : 'FAIL'} -- ${detail}\n${'-'.repeat(72)}`);
}

// ---------------------------------------------------------------------------
// A. PARALLEL FAN-IN
// ---------------------------------------------------------------------------
if (!only || only === 'A') {
  console.log('\n=== A: parallel fan-in (two phases overlap, a third waits for both) ===');
  const root = newRoot('A');
  const dir = writeWorkflow(root, 'fan-in', {
    id: 'wf_live_fanin', name: 'Live Fan-in', version: 2,
    engine: 'graph', model: MODEL,
    maxParallelBranches: 1,
    parallelPhases: true,          // <- the point of this scenario
    phases: [
      { id: 'phase-1', name: 'Left', dependsOn: [], gate: null, branches: [branch('branch-1a', 'Left')] },
      { id: 'phase-2', name: 'Right', dependsOn: [], gate: null, branches: [branch('branch-2a', 'Right')] },
      { id: 'phase-3', name: 'Join', dependsOn: ['phase-1', 'phase-2'], gate: null, branches: [branch('branch-3a', 'Join')] },
    ],
  }, {
    'branch-1a': { 'prd.md': prd('Left', 'LEFT OK') },
    'branch-2a': { 'prd.md': prd('Right', 'RIGHT OK') },
    'branch-3a': { 'prd.md': prd('Join', 'JOIN OK') },
  });

  const { state, secs } = await run(dir, root);
  const p = state.phases;
  const at = (id) => ({ s: Date.parse(p[id].branches[Object.keys(p[id].branches)[0]].startedAt ?? 0),
                        e: Date.parse(p[id].branches[Object.keys(p[id].branches)[0]].completedAt ?? 0) });
  const l = at('phase-1'); const r = at('phase-2'); const j = at('phase-3');

  // Genuine overlap: neither independent branch finished before the other began.
  const overlapped = l.s < r.e && r.s < l.e;
  const joinedLast = j.s >= Math.min(l.e, r.e);
  const allComplete = ['phase-1', 'phase-2', 'phase-3'].every((id) => p[id].status === 'complete');

  console.log(`  finished in ${secs}s, status=${state.status}`);
  console.log(`  phase-1 ${new Date(l.s).toISOString()} -> ${new Date(l.e).toISOString()}`);
  console.log(`  phase-2 ${new Date(r.s).toISOString()} -> ${new Date(r.e).toISOString()}`);
  console.log(`  phase-3 ${new Date(j.s).toISOString()} -> ${new Date(j.e).toISOString()}`);
  report('A', 'parallel fan-in',
    state.status === 'complete' && allComplete && overlapped && joinedLast,
    `status=${state.status} allComplete=${allComplete} overlapped=${overlapped} joinedLast=${joinedLast} root=${root}`);
}

// ---------------------------------------------------------------------------
// B. MECHANICAL GATE -- verify.cmd, no criteria, no judge
// ---------------------------------------------------------------------------
if (!only || only === 'B') {
  console.log('\n=== B: a gate that passes on an EXIT CODE, with no judge ===');
  const root = newRoot('B');
  // The verifier is split on WHITESPACE and run with NO shell, so it must be
  // `node <abs-path>` with no quoting. It checks the branch really wrote the file.
  const verifyJs = path.join(root, 'verify.mjs');   // .mjs: no package.json here, so .js would be CommonJS
  const dir = writeWorkflow(root, 'mech-gate', {
    id: 'wf_live_mechgate', name: 'Live Mechanical Gate', version: 2,
    engine: 'graph', model: MODEL, maxParallelBranches: 1, parallelPhases: false,
    phases: [{
      id: 'phase-1', name: 'Write then verify', dependsOn: [],
      branches: [branch('branch-1a', 'Writer')],
      gate: {
        id: 'gate-1', evaluator: 'pi',
        criteria: [],                      // <- no judge is called at all
        actionOnFail: 'halt', maxRetries: 1,
        synthesis: { enabled: false, agent: null, outputFile: null },
        verify: { cmd: `node ${verifyJs}` },
      },
    }],
  }, { 'branch-1a': { 'prd.md': prd('Writer', 'MECH OK') } });

  fs.writeFileSync(verifyJs, [
    "import fs from 'node:fs';",
    `const f = ${JSON.stringify(path.join(dir, 'branches', 'branch-1a', 'output.md'))};`,
    "const ok = fs.existsSync(f) && fs.readFileSync(f, 'utf8').includes('MECH OK');",
    "console.log(ok ? 'verifier: found the sentinel' : 'verifier: sentinel MISSING');",
    'process.exit(ok ? 0 : 1);',
  ].join('\n'), 'utf8');

  const { state, secs } = await run(dir, root);
  const ps = state.phases['phase-1'];
  console.log(`  finished in ${secs}s, status=${state.status}`);
  console.log(`  phase-1 stoppedBy=${ps.stoppedBy} gate.status=${ps.gate?.status} attempts=${ps.gate?.attempts?.length}`);
  report('B', 'mechanical gate',
    state.status === 'complete' && ps.stoppedBy === 'verify_passed',
    `status=${state.status} stoppedBy=${ps.stoppedBy} (expected verify_passed) root=${root}`);
}

// ---------------------------------------------------------------------------
// C. GOAL MODE
// ---------------------------------------------------------------------------
if (!only || only === 'C') {
  console.log('\n=== C: a branch in GOAL mode (goal.md, goalContent) ===');
  const root = newRoot('C');
  const dir = writeWorkflow(root, 'goal-mode', {
    id: 'wf_live_goal', name: 'Live Goal Mode', version: 2,
    engine: 'graph', model: MODEL, maxParallelBranches: 1, parallelPhases: false,
    phases: [{
      id: 'phase-1', name: 'Reach the goal', dependsOn: [], gate: null,
      branches: [branch('branch-1a', 'Goal seeker', { mode: 'goal' })],
    }],
  }, {
    'branch-1a': {
      'goal.md': [
        '# Goal',
        '',
        '## Goal',
        'Create a file named `output.md` in this directory whose entire contents are',
        'exactly the line: GOAL OK',
        '',
        '## Success Criteria',
        '- [ ] `output.md` exists in this directory',
        '- [ ] its entire contents are the single line: GOAL OK',
        '',
      ].join('\n'),
    },
  });

  const { state, secs, loopService } = await run(dir, root);
  const bs = state.phases['phase-1'].branches['branch-1a'];
  const loop = bs.ralphLoopId ? loopService.getLoop(bs.ralphLoopId) : null;
  const out = path.join(dir, 'branches', 'branch-1a', 'output.md');
  const produced = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : null;

  console.log(`  finished in ${secs}s, status=${state.status}, branch=${bs.status}`);
  console.log(`  loop mode  : ${loop?.mode ?? '(unknown)'}  (must be goal, not prd)`);
  console.log(`  loop model : ${loop?.model ?? '(none)'}`);
  console.log(`  output.md  : ${produced === null ? 'MISSING' : JSON.stringify(produced.trim())}`);
  report('C', 'goal mode',
    state.status === 'complete' && loop?.mode === 'goal',
    `status=${state.status} loopMode=${loop?.mode} model=${loop?.model} root=${root}`);
}

// ---------------------------------------------------------------------------
// D. STOP -> RESTART -> RESUME, on real loops
//
// `INTEGRATION-PLAN.md` stage 6's FOURTH delete-gate criterion, and the only one
// still operationally open. The BOOT RECONCILE test proves the durability path
// against a mock `loopService`; this proves it against real Ralph loops, driven
// through `WorkflowService.startWorkflow` so the restart reset rules that make a
// resume legal are the real ones rather than something this file reimplements.
// ---------------------------------------------------------------------------
if (!only || only === 'D') {
  console.log('\n=== D: stop a real run, restart the service, resume it ===');
  const { WorkflowService } = await import('../../scripts/dashboard/server/lib/workflow-service.js');
  const root = newRoot('D');
  const dir = writeWorkflow(root, 'resume-me', {
    id: 'wf_live_resume', name: 'Live Resume', version: 2,
    engine: 'graph', model: MODEL, maxParallelBranches: 1, parallelPhases: false,
    phases: [
      { id: 'phase-1', name: 'First', dependsOn: [], gate: null, branches: [branch('branch-1a', 'First')] },
      { id: 'phase-2', name: 'Second', dependsOn: ['phase-1'], gate: null, branches: [branch('branch-2a', 'Second')] },
    ],
  }, {
    'branch-1a': { 'prd.md': prd('First', 'FIRST OK') },
    'branch-2a': { 'prd.md': prd('Second', 'SECOND OK') },
  });

  const readState = () => JSON.parse(fs.readFileSync(path.join(dir, 'workflow-state.json'), 'utf8'));

  // Run 1: stop it as soon as the first real loop exists, so there is genuinely
  // work left to resume.
  const svc1 = new WorkflowService(root, path.join(root, 'CONFIG'));
  const create = svc1.loopService.createLoop.bind(svc1.loopService);
  svc1.loopService.createLoop = (o) => {
    const loop = create(o);
    console.log(`  [run 1] loop created for ${path.basename(o.directory)} -- stopping the workflow`);
    setTimeout(() => { try { svc1.stopWorkflow('resume-me'); } catch { /* already gone */ } }, 1500);
    return loop;
  };
  svc1.startWorkflow('resume-me');
  await svc1._runningWorkflows.get('wf_live_resume').promise;
  const afterStop = readState();
  console.log(`  [run 1] status=${afterStop.status} haltReason=${afterStop.haltReason ?? '(none)'}`);
  const rec1 = JSON.parse(fs.readFileSync(path.join(dir, 'run-record.json'), 'utf8'));

  // Run 2: a brand-new service, which is what a dashboard restart is.
  const svc2 = new WorkflowService(root, path.join(root, 'CONFIG'));
  svc2.startWorkflow('resume-me');
  await svc2._runningWorkflows.get('wf_live_resume').promise;
  const done = readState();
  const rec2 = JSON.parse(fs.readFileSync(path.join(dir, 'run-record.json'), 'utf8'));

  const outs = ['branch-1a', 'branch-2a'].map((b) => {
    const f = path.join(dir, 'branches', b, 'output.md');
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : null;
  });
  console.log(`  [run 2] status=${done.status} stoppedBy=${done.stoppedBy ?? '(none)'}`);
  console.log(`  [run 2] runId ${rec1.runId} -> ${rec2.runId}`);
  console.log(`  [run 2] outputs: ${JSON.stringify(outs)}`);

  const resumedEvent = (rec2.events ?? []).some((e) => e.type === 'resumed' && e.previousRunId === rec1.runId);
  report('D', 'stop / restart / resume on real loops',
    afterStop.status === 'halted' && done.status === 'complete'
      && rec2.runId !== rec1.runId && resumedEvent && outs.every((o) => o !== null),
    `stopped=${afterStop.status} resumed=${done.status} newRunId=${rec2.runId !== rec1.runId} `
    + `resumedEvent=${resumedEvent} outputs=${outs.filter(Boolean).length}/2 root=${root}`);
}

// ---------------------------------------------------------------------------
console.log('\n======================= SUMMARY =======================');
for (const r of results) console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.tag}  ${r.title}  --  ${r.detail}`);
const allOk = results.length > 0 && results.every((r) => r.ok);
console.log(`\n${allOk ? 'ALL PASS' : 'SOME FAILED'}\n`);
process.exit(allOk ? 0 : 1);
