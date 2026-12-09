#!/usr/bin/env node
/**
 * Copy each automation task's remembered state into its automation folder.
 *
 *   node scripts/migrate-automation-state.js --data-root=<dir> [--execute]
 *
 * Without `--execute` it prints the plan and exits. With it, COPIES (never moves)
 * `automation-state.json`, `automation-writes/` and `automation-notifies/` from
 * `TASKS/.../<task>_output/` into `AUTOMATIONS/<name>/state/<slot>/`, and refuses
 * to overwrite anything. Logic and rationale: `core/automation-state-migration.js`.
 *
 * `--data-root` is REQUIRED (no default): this is never run against the live
 * root by accident.
 */

import fs from 'fs';

import { exitOnHelp } from './core/cli-help.js';
import { executeStateMigration, planStateMigration, renderStateMigration } from './core/automation-state-migration.js';

const USAGE = 'usage: node scripts/migrate-automation-state.js --data-root=<dir> [--execute]';
exitOnHelp(USAGE);

const rootFlag = process.argv.find((a) => a.startsWith('--data-root='));
const execute = process.argv.includes('--execute');

if (!rootFlag) {
  console.error(USAGE);
  process.exit(2);
}
const dataRoot = rootFlag.slice('--data-root='.length);
if (!fs.existsSync(dataRoot)) {
  console.error(`data root "${dataRoot}" does not exist`);
  process.exit(2);
}

try {
  const plan = planStateMigration(dataRoot);
  console.log(renderStateMigration(plan));
  if (!execute) {
    console.log('\ndry run: nothing copied. Re-run with --execute to copy.');
  } else {
    console.log(`\ncopied ${executeStateMigration(plan)} file(s).`);
  }
} catch (err) {
  console.error(`migration failed: ${err.message}`);
  process.exit(1);
}
