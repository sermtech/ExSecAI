/**
 * `Type: automation` -- a Task whose body is a GRAPH instead of a prose prompt.
 *
 * `INTEGRATION-PLAN.md` section 1 states the frame the whole project rests on in
 * one sentence, and this is the file where it becomes true. Stage 7.
 *
 * ---------------------------------------------------------------------------
 * IT RUNS INSTEAD OF THE SESSION, NOT ALONGSIDE IT
 * ---------------------------------------------------------------------------
 *
 * The obvious implementation -- swap the graph in where `promptWithTimeout` is
 * called and let the rest of `processTask` proceed -- is a trap, and naming it is
 * why this file exists. Everything AFTER that call reaches back into `session`:
 * `session.getSessionStats()` for cost (`supervisor.js:977`), `runReflection(session, ...)`
 * for self-evolution (`:1084`), the evaluation subagent (`:1138`), the
 * deliverable scrape, `disposeAgentSession(session)` (`:1281`). Each sits in a
 * log-only `try/catch`. A graph task threaded through that tail would look GREEN
 * while five consumers failed silently -- and the one that matters is cost, which
 * would never reach `updateDailyCost` and so never reach the budget gate.
 *
 * So this takes an EARLY RETURN, exactly as the heartbeat short-circuit does
 * (`supervisor.js:649-666`): it writes `result.json`, stamps the status, and
 * returns before a session is ever created. That is the existing precedent for
 * "run a task without an agent", and a graph run is not an agent session
 * pretending to be simpler -- it is a different kind of thing.
 *
 * ---------------------------------------------------------------------------
 * ONE ENGINE, AND NOW ONE ADAPTER
 * ---------------------------------------------------------------------------
 *
 * This does NOT contain an executor. It resolves the graph and hands it to
 * `runGraphWorkflow`, the same adapter the dashboard uses for `/workflows`. A
 * `Type: automation` task pointing at a `WORKFLOWS/<name>/` directory IS "run
 * that workflow on the graph engine", so a second execution path here would be a
 * second copy of the durability, control-plane and projection rules -- which is
 * precisely what the fold exists to prevent.
 *
 * The consequence worth stating: an automation task inherits the run record, the
 * command queue, steering, the budget halt and the `workflow-state.json`
 * projection for free, and the dashboard can already display it.
 *
 * ---------------------------------------------------------------------------
 * THREE KINDS OF AUTOMATION, DISPATCHED ON WHAT EXISTS
 * ---------------------------------------------------------------------------
 *
 *   WORKFLOWS/<name>/workflow.json   a compiled host workflow -> `runGraphWorkflow`.
 *   AUTOMATIONS/<name>.ts            a hand-authored MODULE   -> `execute` directly.
 *   AUTOMATIONS/<name>/graph.json    a SPLIT automation       -> `execute` directly.
 *      + bodies.ts
 *
 * The last two are one dispatch as far as this file is concerned: `loadAutomation`
 * tells them apart and both come back as a graph plus a bodies map, which is what
 * `execute` has always taken. Only the WORKFLOWS collision is decided here.
 *
 * Nothing, or MORE THAN ONE, is refused by name listing every path that exists.
 * Refusing rather than ordering: a precedence rule would mean the file a person
 * just wrote is silently not the one that ran.
 */

import fs from 'fs';
import path from 'path';

import { execute } from '../automation/src/run/execute.ts';
import { updateDailyCost } from '../core/cost-tracking.js';
import { parseTaskField } from '../core/parse-task.js';
import {
  automationRunFolderName,
  automationSlot,
  resolveAutomationRunWorkDir,
  resolveAutomationRunsDir,
  resolveAutomationSlotDir,
} from '../core/automation-paths.js';
import { NOTIFIES_DIR, createAutomationCapabilities } from './automation-capabilities.js';
import { createNotify } from './automation-notify.js';
import { approvedPlanOf, planHash } from './automation-plan-hash.js';
import { appendIndexLine, readPreviousOutputs, settledNodeCount, writeRunJson } from './automation-run-folder.js';
import { buildTriggerEvent } from './automation-event.js';
import { createNodeEnv, dataRootRelative, runSuccessCallbacks } from './automation-node-env.js';
import { assertAutomationName, loadAutomation, resolveAutomationForms } from './automation-module.js';
import { declaredActions } from '../automation/src/graph/define.ts';
import { writeTaskResult } from './task-output.js';

/**
 * Where a `Automation: <name>` value resolves to, under the DATA root.
 *
 * The name is WHITELISTED (`assertAutomationName`), not merely joined: it is a
 * path segment taken from a task file, and a bare `path.join` let `../..` walk
 * out of the data root until 2026-09-09.
 */
export function resolveAutomationDir(dataRoot, name) {
  return path.join(dataRoot, 'WORKFLOWS', assertAutomationName(name));
}

/**
 * Run one `Type: automation` task.
 *
 * `runWorkflow` is injected so a test can drive this without a real graph, and
 * `loopService` so it can run without spawning Ralph. Production supplies
 * neither and gets the real ones.
 *
 * @param {object} args
 * @param {object} args.task
 * @param {string} args.outputDir - THIS run's dir (dated, for a scheduled task)
 * @param {string} [args.eventDir] - the task's STABLE flat output dir, where the
 *   trigger daemon wrote `_input/event.json` and where at-most-once writes live.
 *   Defaults to `outputDir`, which is correct for an unscheduled task because the
 *   two are the same directory.
 * @param {string} args.dataRoot
 * @param {string} args.projectRoot - CODE_ROOT
 * @returns {Promise<{status: string, costUsd: number, dir: string}>}
 */
export async function runAutomationTask({
  task,
  outputDir,
  eventDir,
  dataRoot,
  projectRoot,
  log,
  trace,
  loopService,
  runWorkflow,
  // Injected so a test can hand the run a pre-seeded callback list and watch
  // whether it is run; production gets the real one.
  makeNodeEnv = createNodeEnv,
  // Test seam for the ONE notification a refused plan sends (see `refusePlan`).
  sendImpl,
  now = () => new Date().toISOString(),
}) {
  const startedAt = Date.now();

  // FAIL FAST AND BY NAME. An automation task with no graph is not a task that
  // does nothing -- it is a misconfiguration, and the alternative (running an
  // empty graph and reporting success) is the silent-green failure this whole
  // file is arranged to avoid.
  const name = task.automation;
  if (!name) {
    throw new Error(
      `Task "${task.name}" is Type: automation but has no "Automation:" field naming a ` +
      'workflow directory under WORKFLOWS/ or a module under AUTOMATIONS/.',
    );
  }

  const dir = resolveAutomationDir(dataRoot, name);
  const definition = path.join(dir, 'workflow.json');
  const forms = resolveAutomationForms(dataRoot, name);
  const hasWorkflow = fs.existsSync(definition);

  // EVERY path that exists is named, not just the first two found. A message
  // that stops at two would send a reader to delete one file and hit the same
  // refusal again.
  const found = [
    ...(hasWorkflow ? [definition] : []),
    ...(forms.hasModule ? [forms.modulePath] : []),
    ...(forms.hasSplit ? [forms.graphFile] : []),
  ];
  if (found.length > 1) {
    throw new Error(
      `Task "${task.name}" names automation "${name}", but ${found.length} definitions exist: ` +
      `${found.join(', ')}. Refusing rather than picking one: a precedence rule would mean the ` +
      'file you just edited is silently not the one that ran. Delete or rename all but one.',
    );
  }
  if (found.length === 0) {
    throw new Error(
      `Task "${task.name}" names automation "${name}", but none of ${definition}, ` +
      `${forms.modulePath} or ${forms.graphFile} exists.`,
    );
  }

  if (!hasWorkflow) {
    return runModuleAutomation({
      task, name, modulePath: forms.hasSplit ? forms.graphFile : forms.modulePath, outputDir,
      eventDir: eventDir ?? outputDir,
      dataRoot, projectRoot, log, trace, startedAt, now, makeNodeEnv, sendImpl,
    });
  }

  trace?.logEvent?.('automation_start', { automation: name, dir });
  log(`[${task.name}] Running automation "${name}" on the graph engine`);

  const run = runWorkflow ?? (await import('./workflow-graph-runner.js')).runGraphWorkflow;
  const service = loopService ?? await defaultLoopService(dataRoot);

  const state = await run(dir, service, {
    projectRoot,
    // The control plane is REAL here, not stubbed: nothing external posts to this
    // queue during a task run today, but steering.md and the budget halt both
    // work through the same runner, so an automation task can already be stopped
    // by a file on disk.
    entry: { commands: [] },
  });

  // COST COMES FROM THE RUN, NOT FROM A SESSION. `state.cost.total` is banked by
  // the runner from each Ralph loop's own reported delta, which is the only
  // number that exists on this path -- `getSessionStats()` has nothing to say
  // about a graph.
  const costUsd = state.cost?.total ?? 0;
  await bankCost(costUsd, task, dataRoot, log);

  const ok = state.status === 'complete';
  const completedAt = now();
  const failedPhases = Object.entries(state.phases ?? {})
    .filter(([, ps]) => ps.status === 'failed' || ps.status === 'upstream_failed')
    .map(([id, ps]) => `${id} (${ps.stoppedBy ?? ps.status})`);

  writeTaskResult(outputDir, {
    task: task.name,
    status: ok ? 'Completed' : 'Failed',
    completedAt,
    durationMs: Date.now() - startedAt,
    metadata: {
      automation: name,
      workflowStatus: state.status,
      ...(state.haltReason ? { haltReason: state.haltReason } : {}),
      ...(state.stoppedBy ? { stoppedBy: state.stoppedBy } : {}),
      // The graph engine's own durable account, named so a reader knows where to
      // look rather than having to know this directory layout.
      runRecord: path.join(dir, 'run-record.json'),
    },
    summary: summarise(state),
    metrics: { phases: Object.keys(state.phases ?? {}).length },
    deliverables: [],
    cost: { usd: costUsd, tokens: 0 },
    ...(ok ? {} : { failureReason: failureReason(state, failedPhases) }),
  }, log);

  trace?.logEvent?.('automation_end', { automation: name, status: state.status, costUsd });
  log(`[${task.name}] Automation "${name}" ${state.status} (cost $${costUsd.toFixed(4)})`);

  return { status: ok ? 'Completed' : 'Failed', costUsd, dir };
}

/**
 * Run a HAND-AUTHORED automation, in either form.
 *
 * The graph engine is called DIRECTLY rather than through `runGraphWorkflow`,
 * which is not a second execution path: that adapter's whole job is to translate
 * a host `workflow.json` -- phases, branches, Ralph loops, `workflow-state.json`
 * -- into a graph. A hand-authored automation IS already a graph, so there is
 * nothing to translate, and routing through the adapter would mean inventing a
 * `workflow.json` for it. The durable parts that matter here are the executor's
 * own: `recordDir` gives it the same `run-record.json` a workflow run gets.
 *
 * `modulePath` is whichever file `loadAutomation` chose -- `<name>.ts` or
 * `<name>/graph.json` -- and it is reported as-is, so `result.json` names the
 * file that actually ran rather than a form it might have been in.
 *
 * ---------------------------------------------------------------------------
 * WHERE THINGS LAND (docs/plans/2026-09-28-visual-automation-builder-phase2-spec.md)
 * ---------------------------------------------------------------------------
 *
 * Everything the automation produces or remembers lives in
 * `AUTOMATIONS/<name>/`: its cursor and ledgers in `state/<slot>/`, and each run
 * in `runs/<stamp>_<runId>/` with its record, `run.json` and a `work/` folder that
 * is the agent's cwd and the file nodes' run folder. The task's own `_output/`
 * keeps only `task.log`, `trace.jsonl` and `result.json`, and the trigger
 * daemon's `_input/event.json` (read here through `eventDir`).
 *
 * ---------------------------------------------------------------------------
 * PLAN-HASH ARMING
 * ---------------------------------------------------------------------------
 *
 * Before anything loads or runs, the automation's plan hash is compared with the
 * task's `Approved Plan:`. Absent or different REFUSES the run -- no run folder,
 * no node -- and says so through `result.json` and one notification.
 *
 * COST IS 0 AND SAYS SO. There is no session and no Ralph loop on this path, so
 * nothing spends model tokens -- the bodies spawn CLIs. `updateDailyCost` is still
 * called, so the budget ledger sees one entry per automation run rather than a
 * gap it cannot distinguish from "never ran".
 */
async function runModuleAutomation({
  task, name, modulePath, outputDir, eventDir, dataRoot, projectRoot, log, trace, startedAt, now, makeNodeEnv, sendImpl,
}) {
  const costUsd = 0;
  // ONE SLOT PER ARMING TASK, so two tasks pointing at one automation keep
  // separate cursors. Refuses a task name that is not a safe path segment.
  const slot = automationSlot(task.name);
  const slotDir = resolveAutomationSlotDir(dataRoot, name, slot);

  const current = planHash({ dataRoot, name });
  const approved = approvedPlanOf(task.content);
  if (approved !== current) {
    return refusePlan({
      task, name, modulePath, outputDir, dataRoot, slotDir, current, approved, log, trace, startedAt, now, sendImpl,
    });
  }

  // The automation name, not the task's, so the id is a legal path segment: it is
  // whitelisted by `assertAutomationName`, while a task name carries `.md` and may
  // carry a project prefix.
  const runId = `${name}-${Date.now()}`;
  // Read BEFORE the graph runs: the identity of the event that fired this task.
  // Not `loadTriggerPayload`, which returns a prompt string.
  const event = buildTriggerEvent({
    eventDir,
    taskName: task.name,
    taskContent: task.content ?? '',
    runId,
  });

  // ONE RECORD DIRECTORY PER RUN, because `run-record.json` belongs to ONE runId:
  // `loadOrCreateRunRecord` refuses to open a record written by a different run,
  // by design. Writing it straight into a shared directory meant the SECOND fire of
  // a scheduled task on the same day died with "holds run X, but run Y was
  // requested" before reaching a single node. Found on the real fire path; two
  // in-process tests had passed over it, because "the second run wrote nothing
  // new" is what at-most-once looks like AND what a run that never started looks like.
  const folderName = automationRunFolderName(runId, new Date(startedAt));
  const recordDir = path.join(resolveAutomationRunsDir(dataRoot, name), folderName);
  const workDir = resolveAutomationRunWorkDir(recordDir);
  const runRecord = path.join(recordDir, 'run-record.json');

  // BUILT FROM THE DEFINITION, because `uses` is only knowable once the module
  // has loaded and the wrapper refuses any command outside it.
  const makeCaps = (definition) => createAutomationCapabilities({
    codeRoot: projectRoot,
    // THE BOUND ON THE `file` CAPABILITY, and deliberately the DATA root rather
    // than CODE_ROOT: an automation that could write into the repo could edit the
    // engine that runs it. Reaching a real code repository is what an agent step's
    // `cwd` is for.
    dataRoot,
    // `path.join(dataRoot, 'CONFIG')` for the same reason `bankCost` resolves
    // MEMORY that way: this module resolves the data dirs it needs, as
    // `supervisor.js:52-55` does, because the supervisor never builds a DataContext.
    configDir: path.join(dataRoot, 'CONFIG'),
    // The STATE SLOT, so at-most-once and the cursor hold across days rather than
    // resetting with each run folder, and stay apart from another task's.
    stableDir: slotDir,
    // THIS run's `work/` folder, ABSOLUTE, which is an agent step's default
    // working directory -- a session that declares no cwd lands where the run's
    // other files do, never beside `run-record.json`.
    runDir: workDir,
    memoryDir: path.join(dataRoot, 'MEMORY'),
    account: parseTaskField(task.content ?? '', 'Automation Account') || null,
    declared: declaredActions(definition),
    automationId: definition.id,
    // THE CAPABILITIES HAD NO VOICE UNTIL NOW. `createAutomationCapabilities`
    // has always taken a `log`, and this call site never passed one, so it fell
    // to its `() => {}` default -- which means the one message the agent and llm
    // runners emit, "cost not recorded", went nowhere. That is the same shape as
    // the defect `bankCost` below records: a log-only catch whose log is not
    // read is indistinguishable from a call that worked.
    log: (message) => log(`[${task.name}] ${message}`),
  });

  // `bodies` is EMPTY for the module form (its bodies ride inside `workflow.decls`)
  // and populated for the split form. `execute` has always taken the two
  // separately, which is exactly why the split form needed no engine change.
  //
  // `callbacks` collects what typed nodes want done ONLY IF THE RUN SUCCEEDS
  // (a `new-only` cursor advance). They run below, after `execute` returned; a
  // run that throws leaves every cursor where it was, so the same items are
  // offered again.
  //
  // `runDir` is the same `work/` folder, data-root-relative, so `{{ run.folder }}`
  // and a file node's run paths land in `work/`.
  const { nodeEnv, callbacks } = makeNodeEnv({
    runDir: dataRootRelative(dataRoot, workDir),
    previous: readPreviousOutputs({ dataRoot, name, slot }),
  });
  fs.mkdirSync(slotDir, { recursive: true });
  const { workflow, bodies } = await loadAutomation({
    dataRoot, codeRoot: projectRoot, name, makeCaps, nodeEnv,
  });

  trace?.logEvent?.('automation_start', { automation: name, module: modulePath, event: event.id });
  log(`[${task.name}] Running automation module "${name}" on event ${event.id}`);

  const common = {
    task: task.name,
    metrics: {},
    deliverables: [],
    cost: { usd: costUsd, tokens: 0 },
  };
  const startedIso = new Date(startedAt).toISOString();
  /** `run.json` + the INDEX line: the two records a finished run leaves in its folder. */
  const recordRun = (status, routedFailures, nodes) => {
    writeRunJson(recordDir, {
      runId, task: task.name, slot, event: { id: event.id, at: event.at },
      status, startedAt: startedIso, endedAt: now(), routedFailures,
    });
    appendIndexLine({ dataRoot, name, task: task.name, status, startedAt, nodes, folderName });
  };

  let run;
  try {
    fs.mkdirSync(workDir, { recursive: true });
    run = await execute(workflow, bodies, event, runId, { recordDir });
    // AFTER `execute` returned without throwing and BEFORE the task is called
    // complete. A callback that fails fails the task loudly: a cursor that did
    // not advance means the next run repeats this run's work.
    await runSuccessCallbacks(callbacks);
  } catch (err) {
    // The executor ABORTS on a node failure with no error edge, so there is no
    // RunResult to summarise. `result.json` still lands -- a task that produced
    // no result file is indistinguishable from one that never started.
    log(`[${task.name}] Automation module "${name}" FAILED: ${err.message}`);
    trace?.logEvent?.('automation_end', { automation: name, status: 'failed', costUsd });
    recordRun('failed', {}, settledNodeCount(recordDir));
    writeTaskResult(outputDir, {
      ...common,
      status: 'Failed',
      completedAt: now(),
      durationMs: Date.now() - startedAt,
      metadata: { automation: name, module: modulePath, event: event.id, runRecord, runFolder: recordDir },
      summary: [],
      failureReason: err.message,
    }, log);
    await bankCost(costUsd, task, dataRoot, log);
    return { status: 'Failed', costUsd, dir: modulePath };
  }

  await bankCost(costUsd, task, dataRoot, log);

  // A node whose failure was ROUTED down an error edge is a degraded success, and
  // the run record holds it -- but `result.json` must not read as unqualified
  // green when a capability died, so the routed failures are named in the summary.
  const routed = Object.entries(run.routedFailures ?? {});
  recordRun('ok', Object.fromEntries(routed), Object.keys(run.outcomes).length);
  writeTaskResult(outputDir, {
    ...common,
    status: 'Completed',
    completedAt: now(),
    durationMs: Date.now() - startedAt,
    metadata: {
      automation: name,
      module: modulePath,
      event: event.id,
      runRecord,
      runFolder: recordDir,
      ...(routed.length > 0 ? { routedFailures: Object.fromEntries(routed) } : {}),
    },
    summary: Object.entries(run.outcomes).map(([id, outcome]) => `${id}: ${outcome}`),
    metrics: { nodes: Object.keys(run.outcomes).length, routedFailures: routed.length },
  }, log);

  trace?.logEvent?.('automation_end', { automation: name, status: 'complete', costUsd });
  log(`[${task.name}] Automation module "${name}" complete (${Object.keys(run.outcomes).length} node(s))`);
  return { status: 'Completed', costUsd, dir: modulePath };
}

/**
 * Refuse a run whose plan is not the approved one: `Status: Failed`, a reason
 * naming both hashes, and ONE notification so a changed automation cannot fail
 * silently at 04:00.
 *
 * The notification is keyed on the (approved, current) pair through `createNotify`,
 * so a five-minute email poll against an unapproved automation says it once, not
 * every five minutes; approving or editing again is a new pair and speaks again.
 * Whether the message actually went is RECORDED in `result.json` -- a disabled
 * Telegram channel must be visible there, not a log line nobody reads.
 */
async function refusePlan({
  task, name, modulePath, outputDir, dataRoot, slotDir, current, approved, log, trace, startedAt, now, sendImpl,
}) {
  const reason =
    `Plan not approved: task "${task.name}" carries Approved Plan ${approved ?? '(none)'}, but automation ` +
    `"${name}" now hashes to ${current}. Refusing to run -- re-approve the plan: ` +
    `node --import tsx/esm scripts/plan-automation.js ${name} --approve=${task.name}`;
  log(`[${task.name}] ${reason}`);
  trace?.logEvent?.('automation_end', { automation: name, status: 'plan_not_approved' });

  let notified;
  try {
    notified = await createNotify({
      configDir: path.join(dataRoot, 'CONFIG'),
      notifiesDir: path.join(slotDir, NOTIFIES_DIR),
      sendImpl,
    })(`plan-refused|${approved ?? 'none'}|${current}`, `ExSecAI: ${reason}`);
  } catch (err) {
    notified = { sent: false, reason: `notify failed: ${err.message}` };
  }

  writeTaskResult(outputDir, {
    task: task.name,
    status: 'Failed',
    completedAt: now(),
    durationMs: Date.now() - startedAt,
    metadata: { automation: name, module: modulePath, planRefused: { approved, current }, notified },
    summary: [],
    metrics: {},
    deliverables: [],
    cost: { usd: 0, tokens: 0 },
    failureReason: reason,
  }, log);
  return { status: 'Failed', costUsd: 0, dir: modulePath };
}

/**
 * Bank an automation run's spend against the daily ledger the budget gate reads.
 *
 * THE `memoryDir` ARGUMENT IS THE WHOLE POINT. This call was
 * `updateDailyCost(costUsd)` -- one argument to a two-argument function -- from
 * the day the file was written until 2026-09-09, so `getDailyCost(undefined)`
 * hit `path.join(undefined, ...)`, threw a TypeError, and the catch below logged
 * "cost not recorded" into the task log where nobody was reading. Every
 * automation run's cost was silently dropped, which is exactly the failure this
 * file's header says the early return exists to prevent. A log-only catch around
 * a wrong call is indistinguishable from a working one.
 *
 * `path.join(dataRoot, 'MEMORY')` here matches `defaultLoopService`'s
 * `path.join(dataRoot, 'CONFIG')` below: this module resolves the two data dirs
 * it needs, as `supervisor.js:52-55` does.
 */
async function bankCost(costUsd, task, dataRoot, log) {
  try {
    await updateDailyCost(costUsd, path.join(dataRoot, 'MEMORY'));
  } catch (err) {
    log(`[${task.name}] [Warning] cost not recorded: ${err.message}`);
  }
}

/** One line per phase, so `result.json` says what happened without a second file. */
function summarise(state) {
  return Object.entries(state.phases ?? {})
    .map(([id, ps]) => `${id}: ${ps.status}${ps.stoppedBy ? ` (${ps.stoppedBy})` : ''}`);
}

function failureReason(state, failedPhases) {
  if (state.haltReason === 'budget_exceeded') return 'Automation halted: budget exceeded';
  if (state.haltReason === 'user_stopped') return 'Automation stopped by an operator';
  if (state.haltReason === 'steering_halt') return 'Automation halted by a steering directive';
  if (failedPhases.length > 0) return `Automation failed at ${failedPhases.join(', ')}`;
  return `Automation ended ${state.status}${state.haltReason ? `: ${state.haltReason}` : ''}`;
}

/**
 * The Ralph loop service, constructed SUPERVISOR-SIDE.
 *
 * There is none in this process: `RalphLoopService` is instantiated only in
 * `workflow-service.js`, inside the dashboard. A graph whose steps drive Ralph
 * loops therefore needs its own here, over the same CONFIG directory, so the two
 * processes see the same loops on disk even though they do not share a registry.
 *
 * Imported lazily for the same reason the graph runner is: it pulls in a large
 * dependency tree that a prose task has no use for.
 */
async function defaultLoopService(dataRoot) {
  const { RalphLoopService } = await import('../dashboard/server/lib/ralph-loop-service.js');
  return new RalphLoopService(path.join(dataRoot, 'CONFIG'), dataRoot);
}
