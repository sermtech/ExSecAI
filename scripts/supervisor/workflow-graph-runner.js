/**
 * Run a host workflow on the GRAPH engine, as a drop-in for `runWorkflow`.
 *
 * `INTEGRATION-PLAN.md` stage 5. This is the adapter that makes the folded
 * engine REACHABLE: until it existed, `scripts/automation/` had 160 tests, 12
 * equivalence twins and zero production callers -- which is this codebase's
 * most-repeated defect, a fully-built capability behind a missing control.
 *
 * IT LIVES HERE, HOST-SIDE, AND THAT IS THE WHOLE POINT OF THE ONE-WAY RULE.
 * `scripts/automation/AGENTS.md` forbids that subtree from importing `scripts/`,
 * so anything that must see BOTH -- the equivalence gate, and this -- belongs on
 * this side of the line.
 *
 * ---------------------------------------------------------------------------
 * THE SIGNATURE IS `runWorkflow`'s, DELIBERATELY
 * ---------------------------------------------------------------------------
 *
 * `runGraphWorkflow(dir, loopService, opts)` takes the same arguments, honours
 * the same `opts.entry.commands` queue, writes the same `workflow-state.json`
 * and returns the same state object. Three things fall out of that, and each was
 * a design goal rather than a happy accident:
 *
 *   1. `WorkflowService.startWorkflow` branches on ONE line, choosing a function.
 *   2. Every control-plane caller is untouched. `stopWorkflow`, `pauseBranch`,
 *      `playBranch` and `skipBranch` keep pushing commands onto `entry.commands`
 *      exactly as they do today; this drains that queue into the graph
 *      controller.
 *   3. The dashboard, the REST API and every other reader are untouched, because
 *      `workflow-state.json` keeps being written.
 *
 * ON THAT THIRD POINT, STATED PLAINLY SO IT IS NOT MISTAKEN FOR A SECOND SOURCE
 * OF TRUTH: the run record (`run-record.json`) is what this engine actually
 * decides on, and `workflow-state.json` is a PROJECTION of it for the existing
 * readers. One writer, one authority, one derived view. The projection assigns
 * statuses directly rather than pushing them through `workflow-fsm.js`, because
 * the record has already validated every move through its own table -- which was
 * ported from that very file -- and validating twice would reject legal moves
 * the host has no word for (`blocked -> pending`).
 *
 * ---------------------------------------------------------------------------
 * THE CONTROL PLANE, AND THE ONE DIVERGENCE THAT REMAINS
 * ---------------------------------------------------------------------------
 *
 * `stop_workflow`, `stop_branch`, `skip_branch`, `play_branch` and steering's
 * `HALT` and `SKIP_PHASE` all map. Two of them needed vocabulary the controller
 * did not have, and both were REFUSED with a 501 until it did -- which was the
 * right holding position: a wrong control reads as safety.
 *
 *   - `stop_branch` needed `interrupt(nodeId)`, a PER-NODE signal. `signal` was
 *     run-wide, so a body could be told "the run is over" and never "just you,
 *     stop". An interrupted body stops its own external loop and throws, so the
 *     branch fails -- which is exactly what `workflow-commands.js:102` records.
 *   - `SKIP_PHASE` needed `skip(nodeId, {propagate: true})`. The host's skip
 *     marks a phase complete and CARRIES ON; this engine's default kills the
 *     successors. Folding them would have stranded every later phase.
 *
 * TWO MORE ARE REFUSED WITH 501 as of 2026-09-09, and both were previously
 * ANSWERED `{ok: true}` while doing nothing at all -- found by the stage 6
 * criterion-2 audit, which went looking for missing tests and found missing
 * behaviour:
 *
 *   - `play_branch` on a branch that is NOT PAUSED. `controller.resume` is a
 *     no-op on a node that was never held, but the host's play also RESTARTS a
 *     failed or complete branch. This engine cannot: the node has already
 *     settled in the record, and re-entering it is a subgraph retry, not a
 *     control command.
 *   - `skip_branch` on a branch that has already STARTED. The controller is
 *     consulted inside `settle()`, which a running branch is past, so the skip
 *     was accepted and the branch ran to completion anyway -- reporting
 *     `complete` with its coding agent still going. A paused branch is still
 *     skippable, which is the host's `paused -> skipped`.
 *
 * A refusal an operator can see beats a success that did nothing; that is the
 * same holding position the two commands above were kept in.
 *
 * **`pause_branch` still does not interrupt a RUNNING branch**, and that one is
 * deliberate rather than pending. The host expresses it by calling `stopLoop`,
 * and `docs/plans/workflow-architecture-refactor.md:94-103` records the cost:
 * the stopped loop reported `idle`, `awaitBranches` read idle as a crash and
 * auto-restarted the branch with backoff, and the pause was silently lost. Pause
 * here gates a node before it runs. An operator who wants a running branch to
 * stop has `stop_branch`, which says what it means.
 *
 * ---------------------------------------------------------------------------
 * WHY COMMANDS ARE DRAINED ON A TIMER
 * ---------------------------------------------------------------------------
 *
 * The legacy engine drains the queue inside `awaitBranches`, on its branch poll.
 * That is not available here and, more importantly, would not be enough: a PAUSED
 * graph node is blocked inside `controller.settle()` and polls nothing at all, so
 * a queue drained only by a running branch could never deliver the `play_branch`
 * that would release it. Commands arrive from outside the run, so they are
 * drained independently of it.
 */

import fs from 'fs';
import path from 'path';

import { readAdvancedSettings } from '../core/file-ops.js';
import { updateDailyCost } from '../core/cost-tracking.js';
import { loadWorkflow, loadOrCreateState } from './workflow-state.js';
import { now, appendLog, saveState, recordEvent, findBranch, WorkflowError } from './workflow-utils.js';
import { transition, BRANCH_TRANSITIONS } from './workflow-fsm.js';
import { evaluateGate, runVerifyCommand, resolveGateModel } from './gate-evaluator.js';
import { checkSteering } from './workflow-steering.js';

import { compileWorkflow } from '../automation/src/host/compile-workflow.ts';
import { ralphBody } from '../automation/src/host/ralph-body.ts';
import { gateBody, GateRejection } from '../automation/src/host/gate-body.ts';
import { execute } from '../automation/src/run/execute.ts';
import { createController, RunControlError } from '../automation/src/run/controller.ts';
import { nodeKey, rearmRunRecord, runRecordPath } from '../automation/src/run/run-record.ts';

/**
 * `run-record.ts#NodeStatus` -> the host's branch vocabulary.
 *
 * Nearly 1:1 because `NODE_TRANSITIONS` was ported FROM `BRANCH_TRANSITIONS`.
 * The two renames are the whole difference: `ok` is the host's `complete`, and
 * `blocked` is the host's `upstream_failed` widened -- this executor also reaches
 * it through an untaken branch port, which the host has no data ports to produce.
 */
const BRANCH_STATUS = Object.freeze({
  pending: 'pending',
  running: 'running',
  paused: 'paused',
  ok: 'complete',
  failed: 'failed',
  skipped: 'skipped',
  blocked: 'upstream_failed',
});

/** How often the command queue is drained and the projection refreshed. */
const DEFAULT_COMMAND_POLL_MS = 250;

export async function runGraphWorkflow(dir, loopService, opts = {}) {
  const { entry, projectRoot, onNotify } = opts;
  const logPath = path.join(dir, 'workflow.log');

  const workflow = loadWorkflow(dir);
  const state = loadOrCreateState(dir, workflow);

  /**
   * THE EFFECTIVE BUDGET, RESOLVED ONCE AND SAID OUT LOUD.
   *
   * `workflow-generator.js:100-101` writes `budget: null` with
   * `budgetAction: 'halt'` into every workflow it creates, and `checkBudget`
   * returns early unless `budget > 0`. So every generated workflow has shipped a
   * halt configured against no threshold -- a control that exists and is wrong,
   * which reads as safety and teaches the reader to stop checking the guarantees
   * that do hold. Measured 2026-09-11: all four of the owner's real workflows
   * (lecture 11 branches, B 13, C 17, D 11) had
   * `budget: null`.
   *
   * The fix is NOT a number this file invents -- a threshold picked here could
   * halt a real lecture run half way through. It is that the answer is now
   * IMPOSSIBLE TO MISS: a per-run ceiling falls back to `workflow_budget_usd`,
   * and the log says which value is in force and where it came from, including
   * when the answer is "none at all".
   */
  const settingBudget = projectRoot ? readAdvancedSettings(projectRoot).workflow_budget_usd : 0;
  const budgetUsd = workflow.budget > 0 ? workflow.budget
    : (settingBudget > 0 ? settingBudget : null);
  appendLog(logPath, budgetUsd
    ? `Budget: $${budgetUsd.toFixed(2)} per run (${workflow.budget > 0 ? 'workflow.json' : 'workflow_budget_usd setting'})`
    // A STATEMENT OF FACT, NOT A NAG. The owner ruled on 2026-09-11 that he wants
    // no ceiling, so this line is the NORMAL case here. It used to end with "Set
    // `budget` in workflow.json, or `workflow_budget_usd` in Settings" -- an
    // instruction to do something he has already decided against, printed on
    // every run of every workflow, which is how a line stops being read at all.
    // The fact still gets said, because the original defect was that nothing said
    // it; where a ceiling comes from is documented, not shouted.
    : 'Budget: none -- no spend ceiling is set, so this run will not halt on cost');
  // A RESUMED run takes the ceiling resolved NOW, not the one stored when it
  // first started: raising the setting after a halt is exactly how an operator
  // says "let it finish", and honouring the stale value would ignore them.
  if (state.cost) state.cost.budget = budgetUsd;

  if (state.status === 'complete') {
    appendLog(logPath, 'Workflow already complete');
    // Even on the path that does nothing. `WorkflowService.startWorkflow`
    // registers the entry and only removes it in a `.finally`, so a command
    // posted in that window would sit in a queue nobody will ever read again --
    // an HTTP request that hangs rather than one that is refused.
    settleRemaining(entry);
    return state;
  }

  // WHICH PHASES WERE ALREADY DONE WHEN THIS RUN STARTED. Captured HERE, before
  // anything mutates `state`, because the set has to mean "finished in a previous
  // session" and not "finished a moment ago in this one" -- read later it would
  // grow as the run progressed and start skipping work it had just done.
  const resumedComplete = new Set(
    workflow.phases.filter((p) => state.phases?.[p.id]?.status === 'complete').map((p) => p.id),
  );

  state.status = 'running';
  state.startedAt = state.startedAt || now();
  saveState(dir, state);
  appendLog(logPath, `====== Workflow started on the graph engine: ${workflow.name} ======`);

  const graph = compileWorkflow(workflow);
  const controller = createController();

  // A run id names THIS run; the record in this directory may belong to the
  // previous one. Declare the new run explicitly before `execute` opens the
  // record, or it refuses the identity change and the workflow -- which the
  // operator just pressed start on -- launches nothing.
  const runId = `wf-${workflow.id}-${Date.now()}`;
  rearmRunRecord(dir, runId, graph);

  // A branch's address in the run and in the control plane. Built with the
  // executor's own `nodeKey`, never a hand-written `${phase}/${branch}` -- one
  // join rule, imported, so a skip cannot land on a different node than the
  // record believes it landed on.
  const phaseIds = new Set(workflow.phases.map((p) => p.id));
  const keyOfBranch = new Map();
  const phaseOfBranch = new Map();
  for (const phase of workflow.phases) {
    for (const branch of phase.branches) {
      keyOfBranch.set(branch.id, nodeKey(phase.id, branch.id));
      phaseOfBranch.set(branch.id, phase.id);
    }
  }

  const drain = () => drainCommands(entry, controller, keyOfBranch, logPath, state);

  // THE COMMAND QUEUE IS DRAINED AT THREE PLACES, AND EACH ONE ANSWERS A CASE
  // THE OTHER TWO CANNOT:
  //
  //   1. before every `loopService` call (here) -- this reproduces the legacy
  //      engine's granularity exactly. `awaitBranches` drains at the top of each
  //      branch poll, so a stop lands at a point the run must pass through
  //      rather than whenever a timer happens to fire.
  //   2. on a timer (below) -- because a PAUSED node blocks inside
  //      `controller.settle()` and touches `loopService` never, so a queue
  //      drained only by (1) could not deliver the play that would release it.
  //   3. once the run has ended (below) -- because every command carries a
  //      `resolve`/`reject` that a caller is awaiting. `WorkflowService.stopWorkflow`
  //      returns that promise straight to an HTTP handler, so a command left in
  //      the queue is a request that never answers.
  /**
   * Persist WHICH Ralph loop a branch is driving, immediately.
   *
   * THE LOOP ID IS THE ONLY HANDLE ANYONE HAS ON AN EXTERNAL PROCESS, and it
   * lived nowhere but a closure inside `ralphBody`. Four host paths read
   * `bs.ralphLoopId` and every one of them was dead on a graph run:
   * `workflow-lifecycle.js` marks a branch failed at boot and stops its loop,
   * `workflow-service.js#stopWorkflow`'s not-running path stops it, delete stops
   * it, and the client links to it. Without this, a dashboard restart leaves a
   * live coding agent running with nothing able to collect it -- and the rail
   * records that restarts happen routinely.
   *
   * It is written to `workflow-state.json` rather than to the run record because
   * the record models EXECUTION -- statuses, timestamps, attempts -- and a Ralph
   * loop id is host-side data it deliberately does not model (`run-record.ts`
   * drops `ralphLoopId` and `pid` from `createBranchState` on purpose). So the
   * state file is a projection of the record PLUS the host-side fields the record
   * does not carry, and this is one of them.
   *
   * Saved on the spot rather than on the next pump tick: the window between
   * creating a loop and recording its id is exactly the window in which a crash
   * orphans it.
   */
  const noteLoop = (loopId, directory) => {
    if (!loopId || !directory) return;
    const branchId = path.basename(directory);
    const phaseId = phaseOfBranch.get(branchId);
    const bs = phaseId ? state.phases[phaseId]?.branches[branchId] : null;
    if (!bs || bs.ralphLoopId === loopId) return;
    bs.ralphLoopId = loopId;
    if (!bs.startedAt) bs.startedAt = now();
    saveState(dir, state);
  };

  const pumpedLoopService = {
    createLoop: (o) => {
      drain();
      const loop = loopService.createLoop(o);
      noteLoop(loop?.id, o?.directory);
      return loop;
    },
    startLoop: (id) => { drain(); return loopService.startLoop(id); },
    stopLoop: (id) => { drain(); return loopService.stopLoop(id); },
    // The REUSE path: `ralph-body.ts` finds an existing loop by directory and
    // re-applies identity, whose patch carries the directory. That is how a
    // branch resumed onto an existing loop still records which one.
    updateLoop: (id, patch) => { drain(); noteLoop(id, patch?.directory); return loopService.updateLoop(id, patch); },
    // Cost is accumulated HERE because this is the host's own seam: it reads
    // `loop.cost.total` on each branch poll (`awaitBranches:349-359`) and banks
    // the DELTA, so a loop reporting a running total is not counted repeatedly.
    getLoop: (id) => { drain(); return bankCost(loopService.getLoop(id)); },
    listLoops: () => { drain(); return loopService.listLoops(); },
  };

  /** `awaitBranches:349-359`, verbatim in effect: bank the delta, never the total. */
  const bankCost = (loop) => {
    const total = loop?.cost?.total;
    if (typeof total !== 'number') return loop;
    const branchId = loop.directory ? path.basename(loop.directory) : null;
    const phaseId = branchId ? phaseOfBranch.get(branchId) : null;
    if (!phaseId) return loop;

    const bs = state.phases[phaseId]?.branches[branchId];
    if (!bs) return loop;
    const delta = total - (bs.cost || 0);
    if (delta <= 0) return loop;

    if (!state.cost) state.cost = { total: 0, byPhase: {}, budget: budgetUsd };
    state.cost.total += delta;
    state.cost.byPhase[phaseId] = (state.cost.byPhase[phaseId] || 0) + delta;
    bs.cost = total;
    return loop;
  };

  /**
   * BANK WHAT A GATE'S JUDGE COST, into both ledgers.
   *
   * A SIBLING OF `bankCost`, NOT A REUSE OF IT, and the difference is what each
   * one is defending against. A Ralph loop reports a RUNNING TOTAL that is polled
   * repeatedly, so `bankCost` must subtract what it already banked or it counts
   * the same dollar on every poll. A gate is not a loop: `evaluateGate` spawns
   * one process, reads one session, and reports that call's spend once. Folding
   * the two would mean giving a gate a `bs.cost` high-water mark it has no branch
   * to store on, and the second attempt of a retried gate -- which is a second
   * real model call -- would be banked as a delta of zero.
   *
   * `updateDailyCost` IS CALLED WITH `memoryDir`, and that is not a detail.
   * `automation-task.js:356-370` records the one-argument call that lived for the
   * whole life of that file: `getDailyCost(undefined)` threw inside a log-only
   * catch and every automation's cost vanished. It is AWAITED so the ledger is on
   * disk before the gate body carries on -- the write is a few synchronous
   * milliseconds behind a promise chain, and a fire-and-forget here would make
   * "did it land" unanswerable at exactly the moment someone is asking.
   *
   * A FAILING LEDGER WRITE DOES NOT FAIL THE GATE. The judge assessed the work;
   * losing the accounting is a different problem from losing the verdict. It is
   * logged at [WARN] with the amount, so the number is recoverable by hand.
   */
  const memoryDir = projectRoot ? path.join(projectRoot, 'MEMORY') : null;
  const bankGateCost = async (usd, phaseId) => {
    if (typeof usd !== 'number' || !Number.isFinite(usd) || usd <= 0) return;

    if (!state.cost) state.cost = { total: 0, byPhase: {}, budget: budgetUsd };
    state.cost.total += usd;
    state.cost.byPhase[phaseId] = (state.cost.byPhase[phaseId] || 0) + usd;
    saveState(dir, state);

    if (!memoryDir) {
      appendLog(logPath, `[WARN] gate spend $${usd.toFixed(6)} not recorded in the daily ledger: no data root was supplied`);
      return;
    }
    try {
      await updateDailyCost(usd, memoryDir);
    } catch (err) {
      appendLog(logPath, `[WARN] gate spend $${usd.toFixed(6)} not recorded in the daily ledger: ${err.message}`);
    }
  };

  const bodies = {};
  for (const phase of workflow.phases) {
    /**
     * A PHASE THAT ALREADY FINISHED IS NOT RUN AGAIN.
     *
     * The host's resume is one `continue`: `runWorkflow:693-697` logs "Skipping
     * completed phase" and moves to the next. The graph engine had no equivalent
     * -- it recompiles the whole workflow and executes from the trigger -- so
     * resuming re-ran finished phases from scratch.
     *
     * FOUND BY RUNNING THE OWNER'S REAL `test` WORKFLOW (stage 6 criterion 1),
     * which had two complete phases and died in 0.0s on
     * "Directory already has a Ralph loop (ralph-loop.json exists)". Every
     * workflow the owner has ever stopped mid-run is in that state, so this was
     * not an edge case: it was the state a real workflow lives in between
     * sessions. The five live smokes never saw it because each created its
     * workflow fresh.
     *
     * A NO-OP BODY RATHER THAN `controller.skip`, deliberately. Skipping would
     * settle these nodes `skipped`, and the projection maps that straight onto
     * the phase -- so a phase that FINISHED would come back reported as skipped,
     * which is a different untruth: nobody skipped it. A body that returns
     * without touching `loopService` settles `ok`, and `ok` projects back to
     * `complete`, which is what it is. Its gate is left alone for the same
     * reason: re-judging passed work would spend a real model call and push a
     * second attempt into an audit trail that already has the real one.
     */
    if (resumedComplete.has(phase.id)) {
      appendLog(logPath, `Skipping completed phase: ${phase.id}`);
      for (const branch of phase.branches) bodies[branch.id] = async () => ({ resumed: phase.id });
      if (phase.gate) bodies[phase.gate.id] = async () => ({ resumed: phase.id });
      continue;
    }

    for (const branch of phase.branches) {
      bodies[branch.id] = ralphBody(branch, {
        loopService: pumpedLoopService,
        workflowDir: dir,
        // THE WORKFLOW'S MODEL OVERRIDES THE BRANCH'S, which is the host's own
        // precedence: `startPendingBranches` passes `{model: workflow?.model}`
        // and the launcher resolves `opts.model || branch.model`. Omitting it
        // here silently dropped a workflow-level model -- and `test.json`, one of
        // the seven live workflows, sets exactly that and no branch model.
        model: workflow.model ?? null,
        ...(opts.pollMs !== undefined ? { pollMs: opts.pollMs } : {}),
        // Test seam, like `pollMs`. The restart backoff is real wall clock
        // (5s, 10s, 20s -- `ralph-body.ts#restartDelayMs`), which a test about
        // status words has no reason to sit through.
        ...(opts.sleep ? { sleep: opts.sleep } : {}),
      });
    }
    if (!phase.gate) continue;

    const evalGate = opts.evaluateGate || evaluateGate;
    const runVerify = opts.runVerifyCommand || runVerifyCommand;
    const judge = gateBody(phase.gate, {
      workflowDir: dir,
      branches: phase.branches,
      controller,
      // The judge reads and MUTATES the phase state (`gate-evaluator.js:177`
      // sets `gate.status = 'evaluating'`), so it is handed the projection --
      // which is the same object the dashboard reads.
      // BANKED HERE, AROUND EVERY CALL, not around the gate's final verdict. A
      // gate with `actionOnFail: retry_branch` runs its judge once per attempt
      // and each attempt is a separate model call -- the owner's `lecture` has
      // four such gates -- so banking the outcome would under-report precisely
      // the runs that cost the most.
      evaluate: async () => {
        const verdict = await evalGate(dir, phase, state.phases[phase.id], {
          entry,
          // THE SAME RESOLUTION THE HOST USES, imported rather than re-derived.
          // This read `workflow.model || undefined`, which dropped the data root's
          // `default_model` fallback -- so six of the owner's seven workflows,
          // nineteen gates between them, would have had their verdicts decided by
          // a different model than the engine being retired used.
          model: resolveGateModel(workflow, projectRoot) || undefined,
          projectRoot,
        });
        await bankGateCost(verdict?.cost, phase.id);
        return verdict;
      },
      runVerify: (cmd, cwd) => runVerify(cmd, cwd, logPath, { projectRoot }),
      onWarn: (message) => appendLog(logPath, message),
      ...(opts.evaluatorRetryMs !== undefined ? { evaluatorRetryMs: opts.evaluatorRetryMs } : {}),
    });

    /**
     * Record the verdict in the host's own state, because nothing else can.
     *
     * The gate body is subtree code and must not write host state; the
     * projection derives from the run record, which stores statuses and knows
     * nothing about verdicts. So the ONE place that sees both is here, wrapping
     * the body. Without it the phase kept whatever `gate.status` it was last
     * given -- `evaluating`, which `PhaseNode.tsx:56` renders as
     * "evaluating..." -- so a finished phase showed as permanently judging, and
     * `gate.attempts` (the audit trail the detail panel lists) stayed empty.
     */
    bodies[phase.gate.id] = async (ctx) => {
      const ps = state.phases[phase.id];
      try {
        const result = await judge(ctx);
        ps.gate.status = 'passed';
        ps.gate.attempts.push({
          attemptedAt: now(), verdict: 'pass', reasoning: '', failedCriteria: [], feedbackFile: null,
        });
        // An exit-code verifier that passed with no criteria means NO model
        // looked at this work; `gate_passed` would overstate the evidence.
        ps.stoppedBy = result?.stoppedBy === 'verify_passed' ? 'verify_passed' : 'gate_passed';
        saveState(dir, state);
        return result;
      } catch (cause) {
        if (cause instanceof GateRejection) {
          ps.gate.attempts.push({
            attemptedAt: now(),
            verdict: 'fail',
            reasoning: cause.message,
            failedCriteria: cause.criteriaResults.filter((c) => !c.met).map((c) => c.criterion),
            feedbackFile: `branches/*/gate-feedback-${cause.attempt}.md`,
          });
          // Only the LAST rejection ends the phase; the retries in between are
          // recorded but the subgraph is about to try again.
          ps.gate.status = 'failed';
          ps.stoppedBy = 'gate_exhausted';
          saveState(dir, state);
        }
        throw cause;
      }
    };
  }

  /**
   * `steering.md`, read with the host's own reader and its own mtime guard.
   *
   * `executePhase:576` only acts on directives when the file has been touched
   * since `state.steeringProcessedAt`, which is what stops a HALT written once
   * from halting every subsequent run of the workflow -- a sticky HALT was a real
   * defect there (its comment says so). The same guard, for the same reason.
   *
   * SKIP_PHASE IS REFUSED, and that refusal is the interesting half. See the
   * note above `drainCommands`: the host's skip-a-phase means "do not run it and
   * CARRY ON", while this executor's `skip` means "it did not run, so nothing
   * downstream of it runs either". Mapping one onto the other would strand every
   * phase after the skipped one, silently, which is worse than not offering it.
   */
  const applySteering = () => {
    const steeringPath = path.join(dir, 'steering.md');
    if (!fs.existsSync(steeringPath)) return;
    const mtime = fs.statSync(steeringPath).mtimeMs;
    if (mtime <= (state.steeringProcessedAt || 0)) return;
    state.steeringProcessedAt = mtime;

    for (const directive of checkSteering(dir)) {
      if (directive.type === 'halt') {
        appendLog(logPath, 'HALT directive from steering.md');
        recordEvent(state, 'halted', { reason: 'steering_halt' });
        controller.abort('steering_halt');
        return;
      }
      if (directive.type === 'skip_phase') {
        if (!phaseIds.has(directive.phaseId)) {
          appendLog(logPath, `[WARN] SKIP_PHASE names no phase of this workflow: ${directive.phaseId}`);
          continue;
        }
        // `propagate` is the whole difference between the host's skip-a-phase
        // and this engine's skip-a-node. The host marks the phase complete and
        // CARRIES ON (`workflow-orchestrator.js#runWorkflow:704-709`), so the successors
        // must still run; the default here kills them.
        controller.skip(directive.phaseId, { propagate: true });
        appendLog(logPath, `Skipping phase ${directive.phaseId} per steering directive`);
      }
    }
  };

  /**
   * `executePhase:733-741`. Checked when a PHASE settles, not continuously --
   * the host lets a phase finish and only then refuses to start another, so
   * checking on every cost delta would halt sooner than the engine being twinned.
   *
   * IT MUST RUN INSIDE THE RUN, NOT ON THE PUMP. The first version checked it
   * during the timed projection and never fired: with a fast `loopService` the
   * whole run finished between two ticks, so the abort landed on a completed run
   * and the workflow reported `complete` while over budget. A brake that is only
   * applied after the vehicle has stopped is not a brake. `onSettle` is the
   * executor's synchronous settle callback, so aborting there lands before the
   * next wave is scheduled -- the same moment the host checks.
   */
  const checkBudget = () => {
    const budget = state.cost?.budget;
    if (!(budget > 0) || state.cost.total < budget) return;
    appendLog(logPath,
      `[WARN] Budget exceeded: $${state.cost.total.toFixed(2)} / $${budget.toFixed(2)}`);
    state.haltDetails = { total: state.cost.total, budget };
    recordEvent(state, 'halted', { reason: 'budget_exceeded' });
    controller.abort('budget_exceeded');
  };

  const reportedComplete = new Set();
  const refresh = () => {
    drain();
    applySteering();
    project(dir, workflow, state, controller, keyOfBranch, reportedComplete, opts, checkBudget);
  };

  // ONCE BEFORE THE RUN, because a command queued before it started must be
  // honoured: the legacy engine drains at the top of `awaitBranches`, before it
  // looks at a single branch. Without this a pause posted a millisecond early
  // would be applied a pump tick late, by which time the branch it named may
  // already have finished.
  refresh();

  const pump = setInterval(refresh, opts.commandPollMs ?? DEFAULT_COMMAND_POLL_MS);
  let failure = null;
  try {
    await execute(
      { id: graph.id, label: graph.label, decls: [], graph },
      bodies,
      { id: `workflow:${workflow.id}`, at: now(), payload: null },
      runId,
      {
        controller,
        recordDir: dir,
        // THE SCHEDULE IS THE WORKFLOW'S TO DECLARE, NOT THIS ENGINE'S TO ASSUME.
        // `execute` defaults to unbounded, and the host defaults to sequential
        // (`workflow-orchestrator.js#runWorkflow:682` takes `runPhasesConcurrently` only when
        // `parallelPhases` is set). Passing nothing therefore silently ran every
        // shipped workflow -- all of which are `parallelPhases: false` -- with
        // all its independent phases at once, on a machine sized for one. This
        // is the top-level scope only: each compiled phase carries its own
        // `maxParallelBranches` cap, which still overrides inside it
        // (`execute.ts:619`).
        concurrency: workflow.parallelPhases ? Number.POSITIVE_INFINITY : 1,
        // The one place this file addresses a node by BARE id rather than by
        // `nodeKey`, because `onSettle` is not handed the key. It is guarded to
        // the set of top-level phase ids, which in a compiled workflow cannot
        // collide with a nested id: `compile-workflow.ts` takes subgraph ids from
        // `phase.id` and nested ids from `branch.id` / `gate.id`, which are
        // disjoint namespaces in every one of the seven real workflows. When
        // `execute` learns to pass the key, delete this note and use it.
        onSettle: (id) => { if (phaseIds.has(id)) checkBudget(); },
      },
    );
  } catch (err) {
    failure = err;
  } finally {
    clearInterval(pump);
  }

  // One last projection, so the state file reflects the final settle even when
  // the run ended between two ticks of the pump.
  project(dir, workflow, state, controller, keyOfBranch, reportedComplete, opts, checkBudget);

  // NOTHING MAY BE LEFT UNSETTLED. A command that arrives as the run is ending
  // still carries a promise an HTTP handler is awaiting, so leaving it in the
  // queue is a request that hangs forever rather than a command that lost a
  // race. A stop on a finished run resolves, matching
  // `WorkflowService.stopWorkflow`'s "already halted -- nothing to stop, return
  // success silently"; everything else is refused with the reason.
  settleRemaining(entry);

  if (failure === null) {
    state.status = 'complete';
    state.stoppedBy = 'all_phases_complete';
    saveState(dir, state);
    appendLog(logPath, '====== Workflow complete ======');
    onNotify?.('complete', workflow.name, state);
    return state;
  }

  // `halted` is an operator stop or a deliberate halt; anything else is a fault.
  // The host draws the same line and collapsing them would lose whether a person
  // chose this.
  if (failure instanceof RunControlError) {
    state.status = 'halted';
    state.haltReason = failure.message;
    state.haltDetails = {};
    // `workflow-commands.js:36-40`: a stop transitions every RUNNING branch to
    // `failed` and clears its pid. The record cannot say this -- an abort is a
    // control error, deliberately NOT a node failure, so those nodes are left
    // `running` there and the projection would report a stopped workflow as
    // still working.
    for (const phase of workflow.phases) {
      for (const branch of phase.branches) {
        const bs = state.phases[phase.id]?.branches[branch.id];
        if (bs?.status === 'running') {
          bs.status = 'failed';
          bs.completedAt = now();
          bs.pid = null;
        }
      }
    }
  } else {
    // THE HOST'S TWO MODES DISAGREE WITH EACH OTHER, and this reproduces the
    // disagreement rather than picking a favourite. A failed phase leaves
    // `halted` on the sequential path (`workflow-orchestrator.js#runWorkflow:726-728`) and
    // `failed` on the concurrent one (`#runPhasesConcurrently:641-643`). Writing `halted` in both --
    // which this did -- diverges from the host on every `parallelPhases: true`
    // workflow, and the delete gate is equivalence, not tidiness. If the host
    // ever reconciles its own two words, this follows it.
    state.status = workflow.parallelPhases ? 'failed' : 'halted';
    state.haltReason = 'phase_failed';
    state.haltDetails = { message: failure.message };
  }
  // THE WORD FOLLOWS THE STATUS, in all three places a person can read it.
  // These were hardcoded `'halted'` while the line above had already reconciled
  // `state.status` to the host's two modes -- so a failed CONCURRENT phase wrote
  // `failed` to disk and then told the owner, through the channel notification
  // and the dashboard's event feed, that the run had been halted. That reads as
  // "somebody stopped it" for a run nobody touched.
  recordEvent(state, state.status, { reason: state.haltReason });
  saveState(dir, state);
  appendLog(logPath, `====== Workflow ${state.status} (${state.haltReason}): ${failure.message} ======`);
  opts.onHalt?.(state);
  onNotify?.(state.status, workflow.name, state);
  return state;
}

/**
 * Apply the queued control commands to the controller.
 *
 * The shape of the queue -- `{type, branchId, resolve, reject}` -- is
 * `workflow-commands.js#processCommands`'s, unchanged, because every caller in
 * `workflow-service.js` and `workflow-branch-control.js` already writes it.
 */
function drainCommands(entry, controller, keyOfBranch, logPath, state) {
  if (!entry || !entry.commands) return;

  /**
   * Refuse a command the branch's CURRENT state does not permit.
   *
   * `workflow-commands.js` runs every branch command through
   * `transition(BRANCH_TRANSITIONS, ...)` first, so pausing a `complete` branch
   * is rejected rather than quietly accepted. The controller has no such check
   * -- it is a control plane, not a state machine -- so without this a graph run
   * answered `{ok: true}` to commands the host refuses, and the caller believed
   * something had happened.
   *
   * The host's OWN table is imported rather than copied, so the two cannot
   * disagree about what is legal.
   */
  const assertLegal = (branchId, next) => {
    const found = findBranch(state, branchId);
    if (!found) throw new WorkflowError('Branch not found', 404);
    transition(BRANCH_TRANSITIONS, found.bs.status, next, 'branch');
    return found.bs;
  };

  while (entry.commands.length > 0) {
    const cmd = entry.commands.shift();
    const key = cmd.branchId ? keyOfBranch.get(cmd.branchId) : null;
    try {
      switch (cmd.type) {
        case 'stop_workflow': {
          // The evaluator may be a live child process; the host kills it here too.
          if (entry.gateChild) {
            try { entry.gateChild.kill('SIGTERM'); } catch { /* best effort */ }
            entry.gateChild = null;
          }
          controller.abort();  // DEFAULT_ABORT_REASON is the host's 'user_stopped'
          appendLog(logPath, 'Workflow halted by stop command');
          cmd.resolve({ ok: true });
          // A stop cannot be quietly undone by a control command that arrived
          // late: `workflow-commands.js:50-53` rejects the rest with 409.
          while (entry.commands.length > 0) {
            entry.commands.shift().reject(new WorkflowError('Workflow halted', 409));
          }
          return;
        }

        case 'pause_branch': {
          if (!key) { cmd.reject(new WorkflowError('Branch not found', 404)); break; }
          const bs = assertLegal(cmd.branchId, 'paused');
          // NOT `stopLoop`. See the header: stopping a running loop to express a
          // pause is the auto-restart incident this engine is immune to.
          controller.pause(key);
          bs.restartAfter = null;   // `workflow-commands.js:65`
          appendLog(logPath, `Branch ${cmd.branchId} paused by command`);
          cmd.resolve({ ok: true });
          break;
        }

        case 'play_branch': {
          if (!key) { cmd.reject(new WorkflowError('Branch not found', 404)); break; }
          const found = findBranch(state, cmd.branchId);
          if (!found) { cmd.reject(new WorkflowError('Branch not found', 404)); break; }
          // Short-circuits BEFORE the FSM, and carries the host's own message --
          // `workflow-commands.js:77-80`. A caller that sees a bare `{ok:true}`
          // cannot tell "resumed" from "was already running".
          if (found.bs.status === 'running') {
            cmd.resolve({ ok: true, message: 'Branch already running' });
            break;
          }
          const bs = assertLegal(cmd.branchId, 'running');
          // `resume` MEANS "release a held node" and nothing else. The host's
          // play also RESTARTS a failed or complete branch -- `startBranch` runs
          // again and the loop is brought back up -- and this engine cannot do
          // that mid-run: the node has already settled in the record, and
          // re-entering it is a subgraph retry, not a control command.
          //
          // Refused rather than accepted, because `controller.resume` on a node
          // that was never paused is a NO-OP: the caller was told `{ok: true}`
          // and nothing at all happened. That is this rail's most-repeated
          // defect, and a 501 an operator can see beats a success that did
          // nothing. Same holding position `stop_branch` and `SKIP_PHASE` were
          // held in until the controller could express them.
          if (!controller.isPaused(key)) {
            cmd.reject(new WorkflowError(
              `Branch ${cmd.branchId} is not paused, so there is nothing to resume. ` +
              'The graph engine cannot restart a branch that has already settled; ' +
              'reset the workflow to run it again.', 501));
            break;
          }
          controller.resume(key);
          // `workflow-commands.js:86-88`: a play clears the backoff AND the
          // restart budget, so a branch brought back by hand starts fresh.
          bs.restartAfter = null;
          bs.restarts = 0;
          appendLog(logPath, `Branch ${cmd.branchId} resumed by command`);
          cmd.resolve({ ok: true });
          break;
        }

        case 'skip_branch': {
          if (!key) { cmd.reject(new WorkflowError('Branch not found', 404)); break; }
          const target = assertLegal(cmd.branchId, 'skipped');
          // A SKIP ONLY MEANS ANYTHING BEFORE THE NODE RUNS. The controller is
          // consulted inside `settle()`, which a running branch is already past,
          // so skipping one was accepted and then did nothing: the branch ran to
          // completion, reported `complete`, and left its coding agent going
          // while the operator believed it had been skipped. The host does
          // honour it -- it marks the branch skipped and calls `stopLoop` -- so
          // this is a real gap, refused honestly rather than papered over.
          //
          // A PAUSED branch is still skippable and must stay so: `controller.skip`
          // releases its waiter, which is the host's `paused -> skipped`.
          if (target.status === 'running') {
            cmd.reject(new WorkflowError(
              `Branch ${cmd.branchId} has already started, so it cannot be skipped. ` +
              'Use stop_branch to stop it.', 501));
            break;
          }
          controller.skip(key);
          appendLog(logPath, `Branch ${cmd.branchId} skipped by command`);
          cmd.resolve({ ok: true });
          break;
        }

        case 'stop_branch': {
          if (!key) { cmd.reject(new WorkflowError('Branch not found', 404)); break; }
          assertLegal(cmd.branchId, 'failed');
          // Stops THIS node's work without stopping the run. The body sees its
          // own signal abort, stops its external loop, and throws -- so the
          // branch FAILS, which is what `workflow-commands.js:102` records. The
          // intent never has to be inferred from a side effect, which is why
          // this cannot reproduce the auto-restart incident.
          controller.interrupt(key);
          appendLog(logPath, `Branch ${cmd.branchId} stopped by command`);
          cmd.resolve({ ok: true });
          break;
        }

        default:
          cmd.reject(new Error(`Unknown command type: ${cmd.type}`));
      }
    } catch (err) {
      cmd.reject(err);
    }
  }
}

/**
 * Answer every command still queued when the run ends.
 *
 * A stop resolves: the run it asked to stop is over, which is what it wanted and
 * is how `WorkflowService.stopWorkflow` already treats an already-halted
 * workflow. Anything else is refused with 409, the same code
 * `workflow-commands.js:52` uses for a command that outlived its run.
 */
function settleRemaining(entry) {
  if (!entry || !entry.commands) return;
  while (entry.commands.length > 0) {
    const cmd = entry.commands.shift();
    if (cmd.type === 'stop_workflow') cmd.resolve({ ok: true });
    else cmd.reject(new WorkflowError('Workflow is no longer running', 409));
  }
}

/**
 * Project the run record onto `workflow-state.json`.
 *
 * Read from disk rather than held in memory because `execute` owns the record
 * and does not hand it back; the file is written with tmp-then-rename, so a
 * reader never sees a partial one. A malformed record is NOT swallowed -- it
 * would mean the durability substrate had failed, and a run that keeps going on
 * an unreadable record is worse than one that stops.
 */
function project(dir, workflow, state, controller, keyOfBranch, reportedComplete, opts, checkBudget) {
  const recordPath = runRecordPath(dir);
  if (!fs.existsSync(recordPath)) return;
  const record = JSON.parse(fs.readFileSync(recordPath, 'utf8'));

  let changed = false;
  const running = [];

  for (const phase of workflow.phases) {
    const ps = state.phases[phase.id];
    if (!ps) continue;

    for (const branch of phase.branches) {
      const rec = record.nodes[nodeKey(phase.id, branch.id)];
      const bs = ps.branches[branch.id];
      if (!rec || !bs) continue;
      // A PAUSED NODE IS INVISIBLE IN THE RECORD, and the controller is the
      // authority on that. The executor blocks in `controller.settle()` BEFORE
      // it writes `running`, so a held branch still reads `pending` on disk --
      // which would show an operator that their pause had done nothing. The
      // record owns what EXECUTED; the controller owns what was DECIDED.
      const next = controller.isPaused(keyOfBranch.get(branch.id)) && rec.status === 'pending'
        ? 'paused'
        : BRANCH_STATUS[rec.status];
      if (next && bs.status !== next) { bs.status = next; changed = true; }
      if (rec.startedAt && bs.startedAt !== rec.startedAt) { bs.startedAt = rec.startedAt; changed = true; }
      if (rec.completedAt && bs.completedAt !== rec.completedAt) { bs.completedAt = rec.completedAt; changed = true; }
    }

    const phaseRec = record.nodes[phase.id];
    if (!phaseRec) continue;

    // A phase all of whose branches an operator skipped is REPORTED as skipped,
    // not as complete. The executor settles the subgraph `ok` because nothing
    // failed, which is true of the machinery and misleading to a reader: the
    // host calls this `all_branches_skipped` and so does this.
    const branches = phase.branches.map((b) => ps.branches[b.id]?.status);
    const allSkipped = branches.length > 0 && branches.every((s) => s === 'skipped' || s === 'upstream_failed');

    const next = allSkipped && phaseRec.status === 'ok' ? 'skipped' : BRANCH_STATUS[phaseRec.status];
    if (next && ps.status !== next) {
      ps.status = next;
      changed = true;

      // A TERMINAL PHASE MUST NEVER LACK A REASON. "the branches exited" is far
      // weaker evidence than "a gate assessed the work", and recording both as
      // plain `complete` leaves them indistinguishable afterwards -- which is
      // what `workflow-stopped-by.test.js` pins for the legacy engine. The gate
      // outcomes (`gate_passed`, `verify_passed`, `gate_exhausted`) are written
      // by the gate wrapper, which is the only thing that sees a verdict; every
      // other reason is derivable here.
      if (allSkipped) ps.stoppedBy = 'all_branches_skipped';
      else if (next === 'failed') ps.stoppedBy = ps.stoppedBy ?? 'branch_failed';
      else if (next === 'complete' && !phase.gate) ps.stoppedBy = 'no_gate';
      if (next === 'complete' && !reportedComplete.has(phase.id)) {
        reportedComplete.add(phase.id);
        opts.onPhaseComplete?.(phase.id, state);
        // The host checks the budget at exactly this moment -- after a phase
        // completes, before another can start.
        checkBudget?.();
      }
    }
    if (phaseRec.status === 'running') running.push(phase.id);

    // The subgraph's attempt count IS the gate's retry count, one counted from
    // each end: the host records `retries` (how many times it sent the work
    // back) and this records `attempts` (how many times the scope ran). The
    // equivalence gate measures them agreeing at 1 and 2.
    if (ps.gate && typeof phaseRec.attempts === 'number') {
      const retries = Math.max(0, phaseRec.attempts - 1);
      if (ps.gate.retries !== retries) { ps.gate.retries = retries; changed = true; }
    }
  }

  // `currentPhase` is what the legacy engine sets and the dashboard reads;
  // `currentPhases` is its concurrent counterpart. This engine runs independent
  // phases wide, so both are written from the same list.
  const first = running[0] ?? null;
  if (state.currentPhase !== first) { state.currentPhase = first; changed = true; }
  if ((state.currentPhases ?? []).join(',') !== running.join(',')) {
    state.currentPhases = running;
    changed = true;
  }

  if (changed) saveState(dir, state);
}
