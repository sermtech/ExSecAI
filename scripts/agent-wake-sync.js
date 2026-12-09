/**
 * agent-wake-sync -- make TASKS/AGENTS/agent-*.md match every valid agent pack's `wake_`
 * keys. Rules and the generator: scripts/core/agent-wake-sync.js, scripts/core/agent-wake.js;
 * format: docs/architecture/agent-pack.md.
 *
 * Output, one line per change or skipped pack:
 *   wrote|removed  AGENTS/<file>
 *   SKIPPED  <slug>  <where>: <message>
 *   KEPT  AGENTS/<file>  <reason>     (the Run now task of a deleted agent, still queued or running)
 * Exit 0 after a sync. With --check nothing is written: exit 0 when the tree matches, 1 on drift.
 * Exit 2 on a usage mistake.
 */
import path from 'path';
import { fileURLToPath } from 'url';
import { exitOnHelp } from './core/cli-help.js';
import { resolveDataRoot } from './core/data-root.js';
import { createWorkspaceContext } from './dashboard/server/lib/workspace-context.js';
import { syncAgentWakeTasks } from './core/agent-wake-sync.js';

const USAGE = `usage: node scripts/agent-wake-sync.js [--data-root=<dir>] [--check]
  Write, update and remove TASKS/AGENTS/agent-*.md so they match the wake_ keys of every
  valid agent pack under <DATA_ROOT>/AGENTS. A pack with errors is skipped and reported, and
  its generated tasks are left as they are until it is fixed (a broken pack does not run).
  A new task is born idle (Status: Completed, Last Run: now), never Pending: only its own
  schedule, mail or deadline gate fires it. The Run now task and output folder of a deleted
  agent are removed too, unless that run is queued or running (KEPT).
  Registers the AGENTS project in CONFIG/projects-config.json.
  --check  write nothing; exit 1 when any file would change.
  Exit 0: synced (or --check found no drift). Exit 1: --check found drift.
  Exit 2: usage mistake, including a --data-root that does not exist.`;

const args = process.argv.slice(2);
exitOnHelp(USAGE, args);

if (args.some((a) => a !== '--check' && !a.startsWith('--data-root='))) {
  process.stderr.write(`${USAGE}\n`);
  process.exit(2);
}
const check = args.includes('--check');

const codeRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let dataRoot;
try {
  dataRoot = resolveDataRoot({ codeRoot });
} catch (e) {
  process.stderr.write(`${/** @type {Error} */ (e).message}\n${USAGE}\n`);
  process.exit(2);
}
const ctx = createWorkspaceContext(dataRoot, { codeRoot });
const res = await syncAgentWakeTasks({
  dataRoot, agentsDir: ctx.agentsDir, tasksDir: ctx.tasksDir, configDir: ctx.configDir, memoryDir: ctx.memoryDir, check,
});

for (const f of res.written) process.stdout.write(`${check ? 'would write' : 'wrote'}  AGENTS/${f}\n`);
for (const f of res.removed) process.stdout.write(`${check ? 'would remove' : 'removed'}  AGENTS/${f}\n`);
if (res.projectAdded) process.stdout.write(`${check ? 'would register' : 'registered'}  AGENTS project in projects-config.json\n`);
for (const s of res.skipped) for (const e of s.errors) process.stdout.write(`SKIPPED  ${s.slug}  ${e}\n`);
for (const k of res.kept) process.stdout.write(`KEPT  AGENTS/${k.name}  ${k.reason}\n`);
process.stdout.write(`${res.written.length} written, ${res.removed.length} removed, ${res.unchanged.length} unchanged, ${res.skipped.length} packs skipped\n`);
process.exit(check && res.drift.length ? 1 : 0);
