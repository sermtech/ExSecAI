#!/usr/bin/env node
/**
 * Gate layer (a): did this branch actually produce a deliverable?
 *
 * Priced from a real run on 2026-08-06: branch-2a produced NOTHING across seven
 * real iterations and then twenty-four provider refusals, and nobody found out
 * for ~25 minutes per restart cycle, twice. An exit code answers that in
 * milliseconds, before the judge is paid for. It is a PRECONDITION, not a
 * replacement -- the gate's criteria still go to the model when this passes.
 *
 * Extension-agnostic ON PURPOSE. An earlier version counted only *.md and would
 * have falsely failed a CODE phase (a Three.js engine writes engine.js, not
 * markdown). The question this answers is "did the branch write substantive
 * work of ANY kind", so it sums the bytes of every file that is not the runner's
 * own bookkeeping, VCS, or installed dependencies.
 *
 * Invoked by `gate.verify.cmd`, which runs with cwd = the WORKFLOW dir and is
 * split on whitespace with shell:false. So: no globs, no shell operators, no
 * quoted arguments, and every path is relative to the workflow root.
 *
 *   node check-branch-output.js branches/branch-3a [branches/branch-4a ...] [--min-bytes N]
 *
 * Exit 0 = at least one branch-dir's deliverable bytes reach the threshold.
 * Exit 1 = a branch produced nothing a reader could use, and the message says
 * what WAS there, because "no output" and "only the runner's own files" are
 * different problems.
 */
import fs from 'fs';
import path from 'path';

// Directories that are never the deliverable: version control, installed
// dependencies, build output. Pruned so a branch that ran `npm install` does
// not pass on node_modules alone (and does not take minutes to walk).
const PRUNE_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.cache']);

// Files the runner writes for itself or that predate the agent. A branch that
// produced only these has produced nothing. trace.jsonl is the big one -- it can
// be hundreds of MB, so counting it would make every branch pass by construction.
const RUNNER_FILES = new Set([
  'prompt.md', 'prd.md', 'progress.md', 'guardrails.md', 'steering.md',
  'goal.md', 'evolve.md', 'readme.md',
  'trace.jsonl', 'ralph-loop.json', 'ralph-state.json',
  '.ralph-pi-runner.mjs', '.gitignore',
]);

function isRunnerFile(name) {
  const lower = name.toLowerCase();
  return RUNNER_FILES.has(lower) || lower.endsWith('.log');
}

/** Sum the bytes of every non-runner file under dir, and remember the biggest few. */
function scanDeliverables(dir) {
  let total = 0;
  const files = [];
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    for (const e of fs.readdirSync(cur, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (!PRUNE_DIRS.has(e.name)) stack.push(path.join(cur, e.name));
        continue;
      }
      if (!e.isFile()) continue;
      if (isRunnerFile(e.name)) continue;
      const full = path.join(cur, e.name);
      const size = fs.statSync(full).size;
      total += size;
      files.push({ rel: path.relative(dir, full), size });
    }
  }
  files.sort((a, b) => b.size - a.size);
  return { total, files };
}

const args = process.argv.slice(2);
const minIdx = args.indexOf('--min-bytes');
const minBytes = minIdx >= 0 ? Number(args[minIdx + 1]) : 500;
// Every positional argument is a branch dir. A phase may hold several branches
// and ALL of them must have produced something -- checking only the first would
// pass a phase that is half empty. The value token after --min-bytes is skipped
// only when the flag is actually present (minIdx >= 0); guarding on that avoids
// dropping the first positional when --min-bytes is absent (minIdx + 1 === 0).
const valueIdx = minIdx >= 0 ? minIdx + 1 : -1;
const branchDirs = args.filter((a, i) => !a.startsWith('--') && i !== valueIdx);

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

if (branchDirs.length === 0) fail('usage: check-branch-output.js <branch-dir>... [--min-bytes N]');
if (!Number.isFinite(minBytes) || minBytes < 0) fail(`--min-bytes must be a non-negative number, got ${args[minIdx + 1]}`);

const passed = [];
for (const branchDir of branchDirs) {
  if (!fs.existsSync(branchDir)) fail(`branch dir does not exist: ${branchDir}`);

  const { total, files } = scanDeliverables(branchDir);
  if (total < minBytes) {
    const present = files.length
      ? `Largest non-runner file: ${files[0].rel} (${files[0].size} b); total ${total} b, under ${minBytes}.`
      : 'The directory holds only runner bookkeeping (prd/progress/trace/logs) -- the agent wrote nothing.';
    fail(`No deliverable in ${branchDir}: ${present}`);
  }
  const top = files.slice(0, 3).map(f => `${f.rel} (${f.size} b)`).join(', ');
  passed.push(`${branchDir}: ${total} b [${top}]`);
}

console.log(`OK: ${passed.join(' | ')}`);
