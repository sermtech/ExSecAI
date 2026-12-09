#!/usr/bin/env node
/**
 * Preview an automation: run it with reads REAL and writes CAPTURED, then render
 * what actually happened.
 *
 *   node --import tsx/esm scripts/preview-automation.js <name> [--account=<email>] [--llm] [--agents] [--pins]
 *
 * `--pins` applies the node outputs PINNED for previews (`supervisor/automation-pins.js`):
 * each pinned node's body is not called and the pinned value is its output.
 *
 * `--agents` RUNS agent steps for real, which COSTS MONEY (a whole session per
 * step) and, at the `full` tier, can change real files -- preview cannot capture
 * what an agent did. Off by default: every agent step is captured. A session's
 * working folder is `<preview record dir>/work` unless the step names a cwd.
 *
 * `--llm` OPTS INTO SPENDING MONEY, and it exists because the default is
 * dishonest in one specific way. Every `caps.llm` call is captured by default,
 * for the reason an agent session is: a preview should be free. But a captured
 * `llm.choose` still has to return one of the choices, so it returns the first --
 * which means a branch downstream of a model call went whichever way that sent
 * it, and the run shape printed at the top is not the shape a live run produces.
 * With the flag the calls are real, the cost is banked, and the render says so.
 *
 * The tsx loader is required: an automation is a `.ts` module, and so is the
 * graph engine underneath it.
 *
 * A CLI, AND THE DASHBOARD'S ENGINE FOR IT (2026-09-26). The node view's "Run up
 * to here" and the toolbar's "Preview" spawn THIS script in the background
 * (`AutomationService#startPreview`) with `--run-id` and `--until`, so the
 * terminal and the page run the same preview, not two versions of it.
 *
 * WHAT IT DOES NOT DO, said plainly because a dry run that overstates itself is
 * worse than none: a captured write returns a synthetic result, so any body
 * downstream of a write is running against a value it will never see live.
 * Preview shows the shape and the reads. It does not prove a write path works.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { resolveAutomationPreviewsDir } from './core/automation-paths.js';
import { resolveDataRoot } from './core/data-root.js';
import { exitOnHelp } from './core/cli-help.js';
import { loadEnv } from './core/env-loader.js';
import { createWorkspaceContext } from './dashboard/server/lib/workspace-context.js';
import { eventId } from './supervisor/automation-event.js';
import { createAgentRunner } from './supervisor/automation-agent.js';
import { createLlmRunner } from './supervisor/automation-llm.js';
import { loadAutomation } from './supervisor/automation-module.js';
import { createNodeEnv, dataRootRelative } from './supervisor/automation-node-env.js';
import { applyPins, assertPinsApply, markPinnedOutputs, readPins } from './supervisor/automation-pins.js';
import { createPreviewCapabilities, renderPreview, writePreviewJournal } from './supervisor/automation-preview.js';
import { execute } from './automation/src/run/execute.ts';
import { createController } from './automation/src/run/controller.ts';
import { declaredActions } from './automation/src/graph/define.ts';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const rest = argv.slice(2).filter((a) => !a.startsWith('--'));
  const flag = (name) => {
    const hit = argv.find((a) => a.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3) : null;
  };
  return {
    // OPT IN TO SPENDING MONEY. Without it every `caps.llm` call is captured, and
    // a captured `choose` takes `choices[0]` -- so the run shape a free preview
    // renders is not the branch a live run would take. That is the trade the flag
    // exists to let the operator make deliberately rather than by default.
    llm: argv.includes('--llm'),
    // OPT IN TO SPENDING MONEY ON WHOLE AGENT SESSIONS. Without it every agent step
    // is captured and returns an empty answer, so anything downstream ran against
    // nothing; with it the sessions run for real (and a `full` one can act).
    agents: argv.includes('--agents'),
    name: rest[0] ?? null,
    account: flag('account'),
    eventId: flag('event'),
    // A REAL CURSOR, NAMED EXPLICITLY. This CLI knows the automation, not the
    // task that runs it, and `automation-state.json` lives under the TASK's
    // output dir -- so there is nothing to guess from. With no `--state` the
    // read answers `{}` and the render says so, which is honest; guessing a path
    // would show a first-run preview of an automation that is on its hundredth.
    stateFile: flag('state'),
    // AN EVENT-DRIVEN AUTOMATION CANNOT BE PREVIEWED WITHOUT ONE. `awaited-reply`
    // and `failure-triage` both refuse a null payload by design -- they would
    // otherwise report a reply or a failure that did not happen -- so without this
    // flag a preview of either only ever shows them stopping at their first node.
    // Point it at a real `_output/_input/event.json`.
    payloadFile: flag('payload'),
    // "RUN UP TO HERE" -- n8n's Execute step. Only this node and everything it
    // depends on run; every other node is SKIPPED through the run controller and
    // recorded as skipped. The dashboard's node view starts previews this way.
    until: flag('until'),
    // The record's directory name, so a caller that started the run (the
    // dashboard) knows where it will land before it finishes.
    runId: flag('run-id'),
    // PINNED OUTPUTS (`AUTOMATIONS/.previews/<name>/pins.json`): a pinned node's body is
    // not run and its successors read the pinned value. Opt-in HERE so a terminal preview
    // never changes meaning because of a file it did not name; the dashboard passes it.
    pins: argv.includes('--pins'),
  };
}

const USAGE = 'usage: node --import tsx/esm scripts/preview-automation.js <name> [--account=<email>] '
  + '[--event=<id>] [--payload=<path to event.json>] [--state=<path to automation-state.json>] '
  + '[--llm] [--agents] [--pins] [--until=<node>] [--run-id=preview-<id>]';
exitOnHelp(USAGE);

const { name, account, eventId: eventFlag, stateFile, payloadFile, llm: realLlm, agents: realAgents, until, runId: runIdFlag, pins: usePins } = parseArgs(process.argv);

if (!name) {
  console.error(USAGE);
  process.exit(2);
}
// It names a directory under AUTOMATIONS/.previews/, so it gets an allow-list.
if (runIdFlag !== null && !/^preview-[A-Za-z0-9._-]+$/.test(runIdFlag)) {
  console.error(`--run-id "${runIdFlag}" is not a usable preview run id: it must be "preview-" plus letters, digits, ".", "_" or "-".`);
  process.exit(2);
}

const dataRoot = resolveDataRoot({ codeRoot: CODE_ROOT });
// The data root's .env holds the `EXSECAI_CRED_<NAME>` secrets an `http` node's GET reads for real, and the
// supervisor loads it at boot; a standalone preview must too, or a GET with auth would stop on a missing variable.
loadEnv(dataRoot);

const runId = runIdFlag ?? `preview-${Date.now()}`;
// RECORDED, BUT NOT AMONG THE LIVE RUNS. A task's `_output/runs/` is the durable
// account of runs that happened, and a preview there would read as one -- with
// drafts "created" that were only captured. `AUTOMATIONS/.previews/<name>/` is
// where the canvas's node view finds it, labelled as a preview, so the input and
// output of every node can be read after the fact.
const recordDir = path.join(resolveAutomationPreviewsDir(dataRoot, name), runId);

// BUILT ONLY WHEN ASKED FOR, so a preview without the flag has nothing that
// could call a model even if a step body tried.
//
// `memoryDir` is not optional: a real call spends real money, and
// `automation-task.js#bankCost` records what happens when that argument goes
// missing -- every run's cost silently dropped into a log-only catch. The
// DataContext is the sanctioned place that path is defined, not a `path.join`
// here.
const llmImpl = realLlm
  ? createLlmRunner({
    dataRoot,
    memoryDir: createWorkspaceContext(dataRoot).memoryDir,
    log: (message) => console.error(message),
  })
  : null;

// BUILT ONLY WHEN ASKED FOR (`--agents`), so a preview without the flag has nothing
// that could start a session. The default cwd is this preview's own `work/` folder,
// never a task's output dir, and cost is banked through the same daily ledger.
const workDir = path.join(recordDir, 'work');
const agentImpl = realAgents
  ? createAgentRunner({
    runDir: workDir,
    memoryDir: createWorkspaceContext(dataRoot).memoryDir,
    log: (message) => console.error(message),
  })
  : null;
if (agentImpl) fs.mkdirSync(workDir, { recursive: true });

// A PREVIEW EVENT ID, marked as one. `Ctx.key` is built from it, so every key a
// preview would write is namespaced away from the live ones -- a preview can
// never consume the idempotency key a real run needs. The sink captures rather
// than writes anyway; this is the second lock on the same door.
const payload = payloadFile ? JSON.parse(fs.readFileSync(payloadFile, 'utf8')) : null;

const event = payload
  // THE SAME IDENTITY THE LIVE RUN WOULD DERIVE, from `automation-event.js`, so a
  // preview of an email automation keys on the real message ids. Still prefixed
  // `preview:`, which is what keeps it out of the live key space.
  ? {
    id: `preview:${eventId(payload, name)}`,
    at: typeof payload.firedAt === 'string' ? payload.firedAt : new Date().toISOString(),
    payload,
  }
  : {
    id: eventFlag ? `preview:${eventFlag}` : `preview:${name}@${new Date().toISOString()}`,
    at: new Date().toISOString(),
    payload: null,
  };

let journal;
const makeCaps = (definition) => {
  const built = createPreviewCapabilities({
    codeRoot: CODE_ROOT,
    account,
    declared: declaredActions(definition),
    automationId: definition.id,
    stateFile,
    // THE SAME ROOT THE LIVE RUN WOULD READ. A file read is real in preview, so
    // pointing it anywhere else would show a confident preview of the wrong file.
    dataRoot,
    // NULL UNLESS `--llm`, which is what makes every model call captured by
    // default.
    llmImpl,
    // NULL UNLESS `--agents`, which is what makes every agent step captured by default.
    agentImpl,
  });
  journal = built.journal;
  return built.caps;
};

let workflow;
// EMPTY for the module form, populated for the split form -- and the preview
// must pass it, or a split automation previews as a chain of pass-throughs that
// reads exactly like a working one.
let bodies;
try {
  // The `onRunSuccess` callbacks a typed node registers are COLLECTED AND NEVER
  // RUN: a preview must not advance a cursor, and running them would make the
  // next real run skip the very items this one only looked at.
  const { nodeEnv } = createNodeEnv({ runDir: dataRootRelative(dataRoot, resolveAutomationPreviewsDir(dataRoot, name)) });
  ({ workflow, bodies } = await loadAutomation({ dataRoot, codeRoot: CODE_ROOT, name, makeCaps, nodeEnv }));
} catch (err) {
  console.error(`\ncannot preview "${name}":\n  ${err.message}\n`);
  process.exit(1);
}

// A pin naming a node that is gone (or cannot carry one) stops the preview by name,
// before any read is performed.
if (usePins) {
  try {
    const pins = readPins(dataRoot, name);
    assertPinsApply(pins, workflow.graph.nodes);
    bodies = applyPins(bodies, pins, journal);
  } catch (err) {
    console.error(`cannot preview "${name}" with pins:
  ${err.message}
`);
    process.exit(1);
  }
}

// Refused BEFORE anything runs: a target that does not exist would otherwise
// skip every node and record a run in which nothing happened.
let controller;
if (until !== null) {
  if (!workflow.graph.nodes.some((n) => n.id === until)) {
    console.error(`cannot preview "${name}" up to "${until}": no node "${until}" in its graph.`);
    process.exit(2);
  }
  const keep = upstreamOf(workflow.graph, until);
  controller = createController();
  for (const node of workflow.graph.nodes) {
    if (!keep.has(node.id)) controller.skip(node.id);
  }
}

const started = Date.now();
fs.mkdirSync(recordDir, { recursive: true });
let run;
let failure = null;
try {
  run = await execute(workflow, bodies, event, runId, { recordDir, ...(controller ? { controller } : {}) });
} catch (err) {
  failure = err;
}
const ms = Date.now() - started;
// The executor is finished with node-outputs.json, so the pin marks can be written
// without being overwritten (see `markPinnedOutputs`). Also for a run that failed.
if (journal) await markPinnedOutputs(recordDir, runId, journal);
// Written for a stopped run too: what it was about to send is most of why one reads it.
if (journal) writePreviewJournal(recordDir, runId, journal);

if (failure) {
  // A preview that stops is a RESULT, not a crash -- it is the automation
  // failing where it would have failed live, which is most of what a dry run is
  // for. Print what got done before printing why it stopped.
  console.log(`\n${name} STOPPED during preview after ${(ms / 1000).toFixed(1)}s\n`);
  console.log(`  ${failure.message}\n`);
  // EVERY JOURNAL ARRAY IS ENUMERATED BY HAND HERE, which is why adding one
  // means editing this block too: a new array left out is silently omitted from
  // the only report a stopped run ever produces.
  const capturedLlm = journal.llmCalls.filter((l) => !l.real);
  const captured = journal.writes.length + journal.captured.length
    + journal.notifies.length + journal.stateWrites.length + journal.fileWrites.length
    + capturedLlm.length + journal.agents.length + journal.tableWrites.length + journal.publishes.length
    + journal.httpWrites.length;
  const performed = journal.reads.length + journal.fileReads.length;
  console.log(`  reads performed: ${performed}   writes captured: ${captured}`);
  if (journal.llmCalls.length > 0) {
    const real = journal.llmCalls.length - capturedLlm.length;
    console.log(`  model calls: ${journal.llmCalls.length} (${real} real, ${capturedLlm.length} captured)`);
  }
  for (const a of journal.agentRuns) {
    console.log(`    ran AGENT  ${a.harness} (${a.access}) ${a.turns} turn(s), $${a.costUsd.toFixed(4)}${a.access === 'full' ? '  [FULL ACCESS: preview cannot capture what it did]' : ''}`);
  }
  for (const a of journal.agents) console.log(`    would RUN AGENT  ${a.harness} (${a.access})`);
  for (const r of journal.reads) console.log(`    read  ${r.command} (${r.ms}ms)`);
  for (const r of journal.fileReads) console.log(`    file ${r.kind}  ${r.path}`);
  for (const w of journal.fileWrites) console.log(`    would WRITE FILE  ${w.path} (${w.bytes} bytes)`);
  for (const w of journal.tableWrites) console.log(`    would ${w.op.toUpperCase()} TABLE  ${w.table}`);
  for (const p of journal.publishes) console.log(`    would PUBLISH  ${p.path} as "${p.name}"`);
  for (const w of journal.httpWrites) console.log(`    would call  http ${w.method} ${w.host}`);
  for (const c of journal.captured) console.log(`    would call  ${c.command}`);
  for (const w of journal.writes) console.log(`    would write ${w.key}`);
  for (const n of journal.notifies) console.log(`    would SEND  ${n.key}`);
  for (const s of journal.stateWrites) console.log(`    would set state  ${JSON.stringify(s)}`);
  for (const l of journal.llmCalls) {
    console.log(`    ${l.real ? 'asked MODEL' : 'would ASK MODEL'}  ${l.kind}  ${String(l.prompt).split('\n')[0]}`);
  }
  console.log(`\n  recorded for the canvas: ${recordDir}\n`);
  process.exit(1);
}

console.log('\n' + renderPreview({
  definition: { id: workflow.id, label: workflow.label },
  run,
  journal,
  event,
  // DECLARATION ORDER, from the graph the module just built -- the order the
  // reader is looking at in the source file.
  nodeOrder: workflow.graph.nodes.map((n) => n.id),
  ms,
}) + '\n');
console.log(`recorded for the canvas: ${recordDir}\n`);

/**
 * The target and every node it depends on: walk DATA edges (`main`, `error`)
 * backwards. Attachments and notes never execute, so they need no entry.
 */
function upstreamOf(graph, target) {
  const keep = new Set([target]);
  const queue = [target];
  while (queue.length > 0) {
    const id = queue.shift();
    for (const e of graph.edges) {
      if (e.to === id && (e.kind === 'main' || e.kind === 'error') && !keep.has(e.from)) {
        keep.add(e.from);
        queue.push(e.from);
      }
    }
  }
  return keep;
}
