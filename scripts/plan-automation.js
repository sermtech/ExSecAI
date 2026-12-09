#!/usr/bin/env node
/**
 * Show what an automation WILL do, before arming it. Runs no step body.
 *
 *   node --import tsx/esm scripts/plan-automation.js <name>
 *
 * The APPROVE station from
 * `docs/plans/2026-09-03-automation-authoring-walkthrough.md` section 2.4. Its
 * companion is `scripts/preview-automation.js`, and they answer different
 * questions on purpose:
 *
 *   plan     every path the automation COULD take, and every outward command it
 *            is permitted to make. Nothing runs.
 *   preview  the ONE path it took against today's real data, with reads
 *            performed and writes captured.
 *
 * You approve a plan; you sanity-check a preview.
 *
 * `--approve=<task name>` prints the plan and then writes `Approved Plan: <hash>`
 * into that arming task (`supervisor/automation-plan-hash.js#approvePlan`). A live
 * run refuses unless the task carries the automation's CURRENT hash, so editing
 * the graph or its bodies after this forces a re-approve.
 *
 * `--json` prints ONE JSON line instead of the human text -- `{ok, text, placeholders, hash, uses,
 * approved?}` or `{ok: false, error, code?}` -- which is how the dashboard's plan
 * panel reads it (`AutomationService#plan`, a child process for the same reason the
 * bodies check is one: planning imports the author's code). `--expect-hash=<hash>`
 * with `--approve` refuses when the plan's current hash is not the one the owner was
 * shown (`code: "PLAN_CHANGED"`).
 */

import path from 'path';
import { fileURLToPath } from 'url';

import { resolveDataRoot } from './core/data-root.js';
import { exitOnHelp } from './core/cli-help.js';
import { loadAutomation } from './supervisor/automation-module.js';
import { PLANNING_RUN_DIR, createNodeEnv } from './supervisor/automation-node-env.js';
import { buildPlan, planningCapabilities, renderPlan } from './supervisor/automation-plan.js';
import { approvePlan, planHash } from './supervisor/automation-plan-hash.js';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const USAGE = 'usage: node --import tsx/esm scripts/plan-automation.js <name> [--account=<email>] [--approve=<task name> [--expect-hash=<hash>]] [--json]';
exitOnHelp(USAGE);

const name = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? null;
const accountFlag = process.argv.find((a) => a.startsWith('--account='));
const approveFlag = process.argv.find((a) => a.startsWith('--approve='));
const expectFlag = process.argv.find((a) => a.startsWith('--expect-hash='));
const asJson = process.argv.includes('--json');

if (!name) {
  console.error(USAGE);
  process.exit(2);
}

const dataRoot = resolveDataRoot({ codeRoot: CODE_ROOT });

// An account is supplied because `build` may REFUSE without one -- morning-readiness
// does, deliberately, so a missing account stops the run before any node instead
// of degrading down an error edge. Planning has to get past that to see the graph.
const account = accountFlag ? accountFlag.slice('--account='.length) : 'planning@example.invalid';

try {
  const { workflow, definition, file } = await loadAutomation({
    dataRoot,
    codeRoot: CODE_ROOT,
    name,
    makeCaps: () => planningCapabilities({ account }),
    // No body runs while planning, so no callback is ever registered or run.
    nodeEnv: createNodeEnv({ runDir: PLANNING_RUN_DIR }).nodeEnv,
  });
  const plan = buildPlan({ definition, workflow, file });
  const text = renderPlan(plan);
  // The human text goes out BEFORE the approval is attempted, as it always has, so a
  // refused approval still leaves the plan on screen.
  if (!asJson) console.log('\n' + text + '\n');
  const taskName = approveFlag ? approveFlag.slice('--approve='.length) : null;
  const approved = taskName === null ? null : approvePlan({
    dataRoot, name, taskName,
    ...(expectFlag ? { expectHash: expectFlag.slice('--expect-hash='.length) } : {}),
  });
  if (asJson) {
    process.stdout.write(`${JSON.stringify({
      ok: true,
      text,
      placeholders: plan.placeholders,
      hash: planHash({ dataRoot, name }),
      uses: [...(definition.uses ?? [])].sort(),
      ...(approved ? { approved: { task: taskName, hash: approved.hash, changed: approved.changed } } : {}),
    })}\n`);
  } else {
    if (approved) {
      console.log(`${approved.changed ? 'approved' : 'already approved'}: ${taskName} now carries Approved Plan ${approved.hash}\n  (${approved.taskPath})\n`);
    }
  }
} catch (err) {
  if (asJson) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: err.message, ...(err.code ? { code: err.code } : {}) })}\n`);
  } else {
    console.error(`\ncannot plan "${name}":\n  ${err.message}\n`);
  }
  process.exit(1);
}
