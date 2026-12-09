#!/usr/bin/env node
/**
 * Draft an automation's graph.json from a description, with one real model turn
 * (plus at most two quoted retries), validated exactly as a canvas save is.
 *
 *   node --import tsx/esm scripts/draft-automation.js <name> "<description>" [--model=<id>] [--write] [--json]
 *
 * The automation must already exist (create it blank first: `new-automation.js`
 * or `POST /api/automations`). The model reads the node catalog, the graph
 * schema, the automation's current graph and file list, and two shipped
 * templates; see `supervisor/automation-draft.js` for the prompt and the loop.
 *
 * WRITES NOTHING unless `--write`, and `--write` refuses unless the draft has no
 * problems. A written draft still runs nothing: the plan hash changed, so the
 * owner approves the new plan before any arming task fires it.
 *
 * `--json` prints its verdict as the LAST stdout line (the memory index and extensions
 * may log above it): `{document, problems, costUsd, valid, turns, effectiveUses, when, whenProblem, written}`, or
 * `{ok: false, error}` when no draft could be made. `document` is the RAW graph.json
 * document; the route compiles it into the canvas's flow-shaped `graph`. That is how
 * the dashboard's `POST /api/automations/:name/draft` reads it. Exit code: 0 valid,
 * 1 a draft with problems, 2 could not draft.
 *
 * Cost is banked through the host llm runner's normal path (`updateDailyCost`
 * into the data root's MEMORY/), and reported as `costUsd`.
 */

import path from 'path';
import { fileURLToPath } from 'url';

import { resolveDataRoot } from './core/data-root.js';
import { exitOnHelp } from './core/cli-help.js';
import { updateDailyCost } from './core/cost-tracking.js';
import { createWorkspaceContext } from './dashboard/server/lib/workspace-context.js';
import { createLlmRunner } from './supervisor/automation-llm.js';
import { draftAutomation, writeDraft } from './supervisor/automation-draft.js';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = 'usage: node --import tsx/esm scripts/draft-automation.js <name> "<description>" [--model=<id>] [--write] [--json]';
exitOnHelp(USAGE);

const args = process.argv.slice(2);
// Name and description are POSITIONAL BY INDEX, so a description that begins with "--" is still text.
const [name, description, ...flags] = args;
const flag = (prefix) => flags.find((a) => a.startsWith(prefix))?.slice(prefix.length);
const asJson = flags.includes('--json');
const write = flags.includes('--write');
const model = flag('--model=') ?? null;

function fail(message) {
  if (asJson) process.stdout.write(`${JSON.stringify({ ok: false, error: message })}\n`);
  else console.error(message);
  process.exit(2);
}

if (!name || description === undefined) fail(USAGE);
for (const f of flags) {
  if (f !== '--json' && f !== '--write' && !f.startsWith('--model=')) fail(`unknown option ${f}. ${USAGE}`);
}

try {
  const dataRoot = resolveDataRoot({ codeRoot: CODE_ROOT });
  const memoryDir = createWorkspaceContext(dataRoot).memoryDir;

  // One turn's cost, read from what the runner banks: `ask` returns text only,
  // and every bank is awaited before it returns.
  let turnCost = 0;
  const runner = createLlmRunner({
    dataRoot,
    memoryDir,
    bankCost: async (usd) => { turnCost += usd; await updateDailyCost(usd, memoryDir); },
    log: (m) => console.error(m),
  });
  const ask = async (prompt) => {
    turnCost = 0;
    const text = await runner.ask(prompt, model === null ? undefined : { model });
    return { text, costUsd: turnCost };
  };

  const draft = await draftAutomation({ dataRoot, codeRoot: CODE_ROOT, name, description, ask });

  let written = false;
  if (write) {
    if (!draft.valid) {
      console.error(`NOT written: the draft has ${draft.problems.length} problem(s).`);
    } else {
      writeDraft({ dataRoot, name, draft });
      written = true;
    }
  }

  if (asJson) {
    process.stdout.write(`${JSON.stringify({ ...draft, written })}\n`);
  } else {
    console.log(JSON.stringify(draft.document, null, 2));
    console.log(`\nvalid: ${draft.valid}   turns: ${draft.turns}   cost: $${draft.costUsd.toFixed(6)}   written: ${written}`);
    console.log(`may do: ${draft.effectiveUses === null ? '(not available)' : draft.effectiveUses.join(', ') || '(nothing)'}`);
    console.log(`suggested start: ${draft.when === null ? (draft.whenProblem ?? '(none)') : JSON.stringify(draft.when)}`);
    for (const p of draft.problems) console.log(`problem [${p.kind}]${p.line ? ` line ${p.line}` : ''}: ${p.message}`);
  }
  process.exit(draft.valid ? 0 : 1);
} catch (err) {
  fail(err.message);
}
