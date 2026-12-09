/**
 * LIVE: one of the OWNER'S OWN workflows, end to end, on the graph engine.
 *
 *   node --import tsx/esm test/manual/live-graph-real-workflow.mjs [<name>]
 *
 * MANUAL, never in `npm test`. This is stage 6's CRITERION 1 in its "owner's
 * workflows" reading -- the last thing standing between here and deleting
 * `workflow-orchestrator.js`.
 *
 * WHY THE EXISTING LIVE RUNS DO NOT SETTLE IT. Five workflows have completed on
 * the graph engine with real agents across five shapes, and none broke. But every
 * one of them was written FOR the smoke: one sentence of work per branch, mostly
 * no gate. Read as "the engine handles the shapes" that is met; read as "the
 * owner's workflows have moved over" it is not. This script runs a REAL one --
 * real PRDs with real acceptance criteria, real gates judged by a real model,
 * real deliverables.
 *
 * `test` is the default because it is the only one of the seven that pins its own
 * `model`, and that model is LOCAL (llama-swap on :8077), so a full run costs GPU
 * time rather than API spend. It is also the workflow whose top-level model was
 * being silently dropped by two separate defects fixed on 2026-09-09, which makes
 * it the one most worth watching.
 *
 * NEVER WRITES INTO `D:\ExSecAI-Data`. The workflow directory is COPIED OUT into
 * a fresh temp data root and everything happens there; the live copy is opened
 * read-only. `EXSECAI_DATA_DIR` is explicitly overridden for the same reason --
 * it is set to the live root in the owner's shell.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { runGraphWorkflow } from '../../scripts/supervisor/workflow-graph-runner.js';
import { RalphLoopService } from '../../scripts/dashboard/server/lib/ralph-loop-service.js';
import { ensureWorkspace } from '../../scripts/core/ensure-workspace.js';

const LIVE_ROOT = 'D:\\ExSecAI-Data';
const NAME = process.argv[2] ?? 'test';
const SOURCE = path.join(LIVE_ROOT, 'WORKFLOWS', NAME);

if (!fs.existsSync(path.join(SOURCE, 'workflow.json'))) {
  console.error(`no such workflow: ${SOURCE}`);
  process.exit(2);
}

/**
 * THE THROWAWAY ROOT GOES BESIDE THE REAL ONE, not in `%TEMP%`, and that is not
 * cosmetic.
 *
 * A gate spawns `pi` through `safeSpawn`, which resolves the npm shim by walking
 * up from `projectRoot` -- the DATA root -- for a `package.json`, and falls back
 * to `process.cwd()` when it finds none. Production works because
 * `D:\ExSecAI-Data` has no `package.json` above it, so the walk falls through to
 * the dashboard's cwd (CODE_ROOT, which has `node_modules`).
 *
 * Under `%TEMP%` the walk hits `C:\Users\user\package.json` five levels up,
 * stops there, finds no `pi`, and every gate dies `spawn pi ENOENT`. That is the
 * harness, not the engine -- but it cost a second wrong diagnosis, and it is
 * worth knowing that a stray `package.json` anywhere above a data root would do
 * the same thing to a real install.
 */
const TMP_PARENT = fs.existsSync('E:\\') ? 'E:\\_live-wf-tmp' : os.tmpdir();
fs.mkdirSync(TMP_PARENT, { recursive: true });
const root = fs.mkdtempSync(path.join(TMP_PARENT, 'live-real-wf-'));
ensureWorkspace(root);
const configDir = path.join(root, 'CONFIG');
const dir = path.join(root, 'WORKFLOWS', NAME);

// A faithful copy, backups and all -- this is the owner's directory as it stands,
// not a reconstruction of it.
fs.cpSync(SOURCE, dir, { recursive: true });

// The judge reads settings from the data root. Copying the real one keeps the
// gate resolving the way it does in production; `test` pins its own model, so
// this matters for every OTHER workflow this script can be pointed at.
const liveSettings = path.join(LIVE_ROOT, 'CONFIG', 'advanced-settings.json');
if (fs.existsSync(liveSettings)) {
  fs.copyFileSync(liveSettings, path.join(configDir, 'advanced-settings.json'));
}

/**
 * RELOCATE THE RALPH LOOP REGISTRY, or this harness accuses working code.
 *
 * A branch that has run before holds its own `ralph-loop.json`, and
 * `createLoop` refuses a directory that already has one. Both engines avoid that
 * the same way -- `listLoops().find(l => l.directory === branchDir)` and restart
 * the existing loop -- but `listLoops` reads `CONFIG/ralph-loops/<id>.json`
 * pointers, which live OUTSIDE the workflow directory and so are not copied with
 * it. With an empty registry both engines fall through to `createLoop` and both
 * die on "Directory already has a Ralph loop".
 *
 * That is the instrument, not the engine, and it cost one wrong diagnosis before
 * it was caught. The pointers are thin -- `{id, directory}` -- so rebuilding them
 * against the COPIED paths is a faithful relocation of the whole workflow rather
 * than a fixture edit.
 */
const loopsDir = path.join(configDir, 'ralph-loops');
fs.mkdirSync(loopsDir, { recursive: true });
let relocated = 0;
for (const branchDir of fs.existsSync(path.join(dir, 'branches')) ? fs.readdirSync(path.join(dir, 'branches')) : []) {
  const loopFile = path.join(dir, 'branches', branchDir, 'ralph-loop.json');
  if (!fs.existsSync(loopFile)) continue;
  const loop = JSON.parse(fs.readFileSync(loopFile, 'utf8'));
  const here = path.join(dir, 'branches', branchDir);
  // The loop's own config names its directory too; both copies must move.
  fs.writeFileSync(loopFile, JSON.stringify({ ...loop, directory: here }, null, 2), 'utf8');
  fs.writeFileSync(path.join(loopsDir, `${loop.id}.json`), JSON.stringify({ id: loop.id, directory: here }, null, 2), 'utf8');
  relocated++;
}

const workflowPath = path.join(dir, 'workflow.json');
const workflow = JSON.parse(fs.readFileSync(workflowPath, 'utf8'));
// THE WHOLE POINT. Written explicitly rather than assumed: `engine` is absent on
// all seven live workflows, and its absence IS the legacy engine.
workflow.engine = 'graph';
fs.writeFileSync(workflowPath, JSON.stringify(workflow, null, 2), 'utf8');

const statePath = path.join(dir, 'workflow-state.json');
const before = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : null;

console.log(`[real] source     ${SOURCE}`);
console.log(`[real] copy       ${dir}`);
console.log(`[real] workflow   ${workflow.name}`);
console.log(`[real] model      ${workflow.model ?? '(none -- settings default)'}`);
console.log(`[real] loops      ${relocated} existing Ralph loop(s) relocated into the copy`);
console.log(`[real] phases     ${workflow.phases.length}, branches ${workflow.phases.reduce((n, p) => n + p.branches.length, 0)}, gates ${workflow.phases.filter((p) => p.gate).length}`);
if (before) {
  console.log(`[real] RESUMING from status=${before.status}${before.haltReason ? ` (${before.haltReason})` : ''}`);
  for (const [pid, ps] of Object.entries(before.phases ?? {})) {
    const branches = Object.entries(ps.branches ?? {}).map(([b, s]) => `${b}=${s.status}`).join(' ');
    console.log(`[real]   ${pid}: ${ps.status}  ${branches}  gate=${ps.gate?.status ?? '-'}`);
  }
}
console.log('[real] starting -- real coding agents and real gates, expect a long run\n');

const started = Date.now();
const stamp = () => `${((Date.now() - started) / 1000).toFixed(1)}s`;
const loopService = new RalphLoopService(configDir, root);

// A heartbeat, because a silent hour is indistinguishable from a wedged run.
const tick = setInterval(() => {
  try {
    const s = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    const line = Object.entries(s.phases ?? {})
      .map(([pid, ps]) => `${pid}:${ps.status[0]}${ps.gate?.status ? `/g:${ps.gate.status[0]}` : ''}`)
      .join(' ');
    console.log(`[real] ${stamp()} ${s.status} | ${line} | $${(s.cost?.total ?? 0).toFixed(4)}`);
  } catch { /* state mid-write */ }
}, 60_000);
tick.unref?.();

let state;
let crashed = null;
try {
  state = await runGraphWorkflow(dir, loopService, {
    projectRoot: root,
    entry: { commands: [] },
    onPhaseComplete: (id) => console.log(`[real] ${stamp()} phase complete: ${id}`),
  });
} catch (err) {
  crashed = err;
} finally {
  clearInterval(tick);
}

console.log(`\n[real] finished in ${stamp()}`);
if (crashed) {
  console.log(`[real] THREW: ${crashed.message}`);
  state = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : null;
}

if (!state) {
  console.log('[real] RESULT: FAIL -- no state on disk');
  process.exit(1);
}

console.log(`[real] status     : ${state.status}${state.haltReason ? ` (${state.haltReason})` : ''}`);
console.log(`[real] stoppedBy  : ${state.stoppedBy ?? '(none)'}`);
console.log(`[real] cost       : $${(state.cost?.total ?? 0).toFixed(4)}`);
for (const [pid, ps] of Object.entries(state.phases ?? {})) {
  const branches = Object.entries(ps.branches ?? {})
    .map(([b, s]) => `${b}=${s.status}${s.restarts ? `(r${s.restarts})` : ''}`).join(' ');
  console.log(`[real]   ${pid}: ${ps.status}${ps.stoppedBy ? `/${ps.stoppedBy}` : ''}  ${branches}  gate=${ps.gate?.status ?? '-'} attempts=${ps.gate?.attempts?.length ?? 0}`);
}

const recordPath = path.join(dir, 'run-record.json');
if (fs.existsSync(recordPath)) {
  const record = JSON.parse(fs.readFileSync(recordPath, 'utf8'));
  const byStatus = {};
  for (const node of Object.values(record.nodes)) byStatus[node.status] = (byStatus[node.status] ?? 0) + 1;
  console.log(`[real] run record : ${record.status}, ${Object.keys(record.nodes).length} nodes ${JSON.stringify(byStatus)}`);
} else {
  console.log('[real] run record : MISSING');
}

const ok = state.status === 'complete';
console.log(`\n[real] RESULT: ${ok ? 'PASS' : 'FAIL'} -- ${NAME} ${ok ? 'completed' : `ended ${state.status}`} on the graph engine`);
console.log(`[real] artifacts left at ${root}`);
process.exit(ok ? 0 : 1);
