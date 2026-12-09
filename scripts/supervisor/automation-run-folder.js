/**
 * The per-run bookkeeping of a `AUTOMATIONS/<name>/` folder: `run.json`, the
 * `runs/INDEX.md` line, and `previous` -- the last good run's outputs.
 *
 * Paths come from `core/automation-paths.js`; this file only reads and writes
 * what lives at them. Split from `automation-task.js` so that file stays the
 * dispatch and this one stays the record.
 */

import fs from 'fs';
import path from 'path';

import { atomicWrite } from '../core/file-ops.js';
import { localDateParts, resolveAutomationIndexFile, resolveAutomationRunsDir } from '../core/automation-paths.js';

export const RUN_JSON_FILE = 'run.json';
const NODE_OUTPUTS_FILE = 'node-outputs.json';

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`${file} is not readable JSON -- ${err.message}`);
  }
};

/**
 * How many nodes a run settled, from the executor's own `node-outputs.json`.
 * 0 when the run died before it wrote one.
 */
export function settledNodeCount(runDir) {
  const file = path.join(runDir, NODE_OUTPUTS_FILE);
  if (!fs.existsSync(file)) return 0;
  return Object.keys(readJson(file).nodes ?? {}).length;
}

/**
 * `run.json`: written on success AND failure, so a failed run is as findable as
 * a good one -- and so `previous` can tell them apart.
 *
 * @param {string} runDir
 * @param {{runId: string, task: string, slot: string, event: {id: string, at: string},
 *   status: 'ok'|'failed', startedAt: string, endedAt: string, routedFailures: object}} record
 */
export function writeRunJson(runDir, record) {
  atomicWrite(path.join(runDir, RUN_JSON_FILE), `${JSON.stringify(record, null, 2)}\n`);
}

/**
 * Append one line to `runs/INDEX.md`, newest last:
 * `- 2026-10-02 07:00 | Personal/priority-inbox.md | ok | 3 nodes | runs/<folder>/`
 */
export function appendIndexLine({ dataRoot, name, task, status, startedAt, nodes, folderName }) {
  const { day, time } = localDateParts(new Date(startedAt));
  const file = resolveAutomationIndexFile(dataRoot, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `- ${day} ${time} | ${task} | ${status} | ${nodes} nodes | runs/${folderName}/\n`, 'utf8');
}

/**
 * `NodeEnv.previous`: the node outputs of the newest run in THIS slot whose
 * `run.json` says `ok`. A failed run is skipped -- its outputs are the ones the
 * next run should not build on -- and so is every run of another slot.
 *
 * Returns undefined when there is none, so a `{{ previous.x }}` reference fails
 * by name instead of resolving against nothing.
 *
 * A present but unreadable `run.json`, or an `ok` run with no
 * `node-outputs.json`, THROWS: skipping it would quietly hand the next run an
 * older run's data as if it were the last.
 *
 * @returns {Record<string, unknown> | undefined} nodeId -> the node's output
 */
export function readPreviousOutputs({ dataRoot, name, slot }) {
  const runsDir = resolveAutomationRunsDir(dataRoot, name);
  if (!fs.existsSync(runsDir)) return undefined;

  let newest = null;
  for (const entry of fs.readdirSync(runsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(runsDir, entry.name);
    const file = path.join(dir, RUN_JSON_FILE);
    if (!fs.existsSync(file)) continue;
    const run = readJson(file);
    if (run.slot !== slot || run.status !== 'ok') continue;
    if (newest === null || String(run.startedAt) > String(newest.run.startedAt)) newest = { dir, run };
  }
  if (newest === null) return undefined;

  const outputsFile = path.join(newest.dir, NODE_OUTPUTS_FILE);
  if (!fs.existsSync(outputsFile)) {
    throw new Error(`the last ok run of slot "${slot}" (${newest.dir}) has no ${NODE_OUTPUTS_FILE}`);
  }
  const outputs = {};
  for (const [nodeId, entry] of Object.entries(readJson(outputsFile).nodes ?? {})) {
    if (entry && Object.hasOwn(entry, 'output')) outputs[nodeId] = entry.output;
  }
  return outputs;
}
