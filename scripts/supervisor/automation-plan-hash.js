/**
 * The plan hash: what "the plan you approved" means, as one number.
 *
 * ---------------------------------------------------------------------------
 * WHY IT EXISTS
 * ---------------------------------------------------------------------------
 *
 * An automation is armed by a task under `TASKS/`, and the canvas, an editor or a
 * `git pull` can change the graph, the bodies or `uses` behind that task at any
 * moment. Without a fingerprint, the plan the owner approved and the thing that
 * runs at 04:00 are only the same by hope. The arming task carries
 * `Approved Plan: <hash>`; `automation-task.js` recomputes the hash before the
 * first node and REFUSES on absent or different.
 *
 * ---------------------------------------------------------------------------
 * WHAT IS HASHED, AND WHAT IS NOT
 * ---------------------------------------------------------------------------
 *
 * sha256 over the canonical JSON (sorted keys) of
 *
 *   graph    `graph.json` parsed and re-serialised, so whitespace, key order and a
 *            changed `$schema` path do not count as a change
 *   uses     the EFFECTIVE `uses` (declared + derived from typed nodes), sorted --
 *            the list the capability wrappers actually enforce
 *   bodies   sha256 of `bodies.ts` BYTES, or null
 *   module   sha256 of the module `.ts` BYTES, or null
 *
 * For the module form `graph` and `uses` are null: its wiring and its `uses` are
 * TypeScript inside the bytes, and recovering them means running `build()`,
 * which a hash computed before anything runs must not do.
 *
 * KNOWN LIMITS. Bytes, not meaning: a line-ending rewrite (git autocrlf) changes
 * the hash and forces a re-approve. A file that `bodies.ts` or a module IMPORTS is
 * not hashed. `layout.json`, rules, templates and data files are not hashed.
 *
 * This file imports TypeScript (the graph parser), so the dashboard must not
 * import it at boot -- see `core/automation-paths.js` for why; a child-process
 * call or a lazy import is the way in.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

import { parseGraphFile, serialiseGraphFile } from '../automation/src/graph/graph-file.ts';
import { resolveAutomationForms } from '../core/automation-paths.js';
import { atomicWrite } from '../core/file-ops.js';
import { parseTaskField, updateFieldInContent } from '../core/parse-task.js';
import { resolveTaskPath } from '../core/task-scanner.js';
import { DEFAULT_LLM_BACKEND } from './automation-llm.js';
import { canonical } from './automation-event.js';
import { effectiveUses } from './automation-module.js';

/** The task field that carries the approved hash. */
export const APPROVED_PLAN_FIELD = 'Approved Plan';

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

const bytesHash = (file) => (fs.existsSync(file) ? sha256(fs.readFileSync(file)) : null);

/**
 * The plan hash of `AUTOMATIONS/<name>`.
 *
 * @param {object} args
 * @param {string} args.dataRoot
 * @param {string} args.name
 * @param {string} [args.llmBackend] - what `caps.llm` runs on; part of the effective `uses`
 * @returns {string} 64 hex characters
 */
export function planHash({ dataRoot, name, llmBackend = DEFAULT_LLM_BACKEND }) {
  const forms = resolveAutomationForms(dataRoot, name);
  if (forms.hasModule && forms.hasSplit) {
    throw new Error(`automation "${name}" exists in BOTH forms (${forms.modulePath} and ${forms.graphFile}); there is no single plan to hash`);
  }
  if (!forms.hasModule && !forms.hasSplit) {
    throw new Error(`automation "${name}" has no definition: neither ${forms.modulePath} nor ${forms.graphFile} exists`);
  }

  if (forms.hasModule) {
    return sha256(canonical({ graph: null, uses: null, bodies: null, module: bytesHash(forms.modulePath) }));
  }

  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(forms.graphFile, 'utf8'));
  } catch (err) {
    throw new Error(`automation "${name}": ${forms.graphFile} is not readable JSON -- ${err.message}`);
  }
  const parsed = parseGraphFile(doc, forms.graphFile);
  const uses = [...(effectiveUses(parsed, llmBackend) ?? [])].sort();
  return sha256(canonical({
    graph: serialiseGraphFile(parsed),
    uses,
    bodies: bytesHash(forms.bodiesFile),
    module: null,
  }));
}

/** The hash a task content carries, or null when it has none (or an empty field). */
export function approvedPlanOf(taskContent) {
  return parseTaskField(taskContent ?? '', APPROVED_PLAN_FIELD) || null;
}

/**
 * Write `Approved Plan: <current hash>` into the arming task, through the same
 * field writer every other task-field stamp uses (`updateFieldInContent`).
 *
 * Refuses a task that is not `Type: automation` pointing at THIS automation: an
 * approval written into the wrong task would arm nothing and read as done.
 * Idempotent: an unchanged hash rewrites nothing.
 *
 * `expectHash`, when given, is the hash the caller SHOWED the owner: a different current
 * hash refuses (`err.code === 'PLAN_CHANGED'`), so nobody approves a plan he did not read.
 *
 * @returns {{ hash: string, taskPath: string, changed: boolean }}
 */
export function approvePlan({ dataRoot, name, taskName, llmBackend, expectHash }) {
  const hash = planHash({ dataRoot, name, llmBackend });
  if (expectHash !== undefined && expectHash !== hash) {
    throw Object.assign(
      new Error(`the plan of "${name}" changed since it was shown (was ${expectHash}, now ${hash}); read it again before approving`),
      { code: 'PLAN_CHANGED' },
    );
  }
  const taskPath = resolveTaskPath(path.join(dataRoot, 'TASKS'), taskName);
  if (!fs.existsSync(taskPath)) {
    throw new Error(`no task "${taskName}" (looked for ${taskPath})`);
  }
  const content = fs.readFileSync(taskPath, 'utf8');
  if (parseTaskField(content, 'Type') !== 'automation' || parseTaskField(content, 'Automation') !== name) {
    throw new Error(
      `task "${taskName}" is not "Type: automation" with "Automation: ${name}", so approving ` +
      `automation "${name}" for it would arm nothing`,
    );
  }
  const next = updateFieldInContent(content, APPROVED_PLAN_FIELD, hash);
  if (next === content) return { hash, taskPath, changed: false };
  atomicWrite(taskPath, next);
  return { hash, taskPath, changed: true };
}
