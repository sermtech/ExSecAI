/**
 * A workflow GATE as a step body.
 *
 * The third piece of the fold, after `compile-workflow.ts` (a phase is a
 * subgraph) and `ralph-body.ts` (a branch is a step). A gate is a `step` fed by
 * every branch in its phase, whose body runs the mechanical precondition, then
 * the judge, then -- on a rejection -- the remediation write, and finally THROWS
 * so the enclosing subgraph's retry budget catches it.
 *
 * Until this module existed that mapping was written inline in
 * `test/automation-equivalence.test.js`, three separate times, so the equivalence
 * twins were measuring the test rather than the engine.
 *
 * Nothing here imports from `scripts/`. The contract below is DERIVED by reading
 * the host and cited line by line, per the one-way rule in `AGENTS.md`, so a
 * divergence shows up as a stale citation rather than as silent drift. What
 * actually catches drift is `test/automation-equivalence.test.js`, which runs the
 * same rejection through both engines and compares the written files BYTE FOR
 * BYTE -- which is why the block layouts below are reproduced exactly rather than
 * paraphrased.
 *
 * Host functions read, at the commit checked out on 2026-09-09:
 *
 *   workflow-orchestrator.js#executePhase:412-520  the two layers and their order
 *   workflow-orchestrator.js:229-230               the evaluator retry constants
 *   gate-evaluator.js#handleGateFailure:495-581    when to halt, what to write
 *   gate-evaluator.js#appendGateStory              the prd/gan channel
 *   gate-evaluator.js#appendGateRemediation        the goal/evolve channel
 *   gate-evaluator.js#gateRemediationChannel       which file, per mode
 *   gate-evaluator.js#runVerifyCommand:94-152      the verifier's result shape
 *
 * ---------------------------------------------------------------------------
 * THE THREE OUTCOMES ARE THREE DIFFERENT KINDS OF EVENT, AND THAT IS THE POINT
 * ---------------------------------------------------------------------------
 *
 *   pass       -> return. The subgraph completes.
 *   REJECTION  -> `GateRejection`. The gate assessed the work and refused it, so
 *                 the work is redone: the executor wraps this as a `NodeFailure`
 *                 on a TERMINAL node, which is precisely what `runSubgraph`
 *                 spends a retry on.
 *   OUTAGE     -> `RunControlError`, via `controller.abort()`. The evaluator
 *                 could not be run or read, so NO verdict exists. Inventing one
 *                 in either direction is what `executePhase:622-628` exists to
 *                 refuse, and a control error is never a node failure -- it must
 *                 not spend a retry and must not be routed down an error edge.
 *
 * Collapsing the last two would make an outage look like bad work and burn the
 * budget on a machine that was never asked a question.
 *
 * ---------------------------------------------------------------------------
 * THE ATTEMPT COUNTER LIVES IN THE FACTORY, NOT IN THE RETURNED FUNCTION
 * ---------------------------------------------------------------------------
 *
 * A subgraph retry re-runs the nested graph and calls THIS SAME BODY again, so
 * the counter has to survive across calls to number `gate-feedback-<n>.md` and
 * `US-GATE-<n>` the way the host's `phaseState.gate.retries` does. `ralph-body.ts`
 * keeps its `restarts` counter INSIDE the returned function, because a branch
 * restart belongs to one call; copying that shape here would reset to 1 on every
 * attempt and overwrite attempt 1's feedback file.
 *
 * The consequence, stated because it is a real constraint on callers: ONE BODY
 * INSTANCE BELONGS TO ONE RUN. Reusing a `gateBody(...)` across runs continues
 * the previous run's numbering.
 */

import type { Ctx, StepBody } from '../graph/contracts.ts';
import type { HostBranch, HostGate } from './compile-workflow.ts';
import { abortableSleep } from './ralph-body.ts';
import { branchSpecFileName, resolveBranchMode } from './branch-mode.ts';
import type { RunController } from '../run/controller.ts';

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** `workflow-orchestrator.js#GATE_EVALUATOR_MAX_ATTEMPTS:229`. Three tries at the evaluator, then give up. */
export const GATE_EVALUATOR_MAX_ATTEMPTS = 3;
/** `workflow-orchestrator.js#GATE_EVALUATOR_RETRY_MS:230`. */
export const GATE_EVALUATOR_RETRY_MS = 5000;
/**
 * `workflow-orchestrator.js#executePhase:477` stamps this on `state.haltReason`. The same word
 * on both engines, so a folded run record reads the same either way.
 */
export const EVALUATOR_HALT_REASON = 'gate_evaluator_failed';

export { BRANCH_MODES, resolveBranchMode, type BranchMode } from './branch-mode.ts';

/** One criterion's assessment, as the evaluator reports it. */
export interface CriterionResult {
  readonly criterion: string;
  readonly met: boolean;
  readonly evidence?: string;
}

/**
 * What the judge returns.
 *
 * `error` is the load-bearing field: set, it means the evaluator could not be run
 * or read, so `verdict` carries no information. `gate-evaluator.js` sets
 * `verdict: 'fail'` beside it on its spawn-error path, which is exactly why the
 * error must be checked FIRST.
 */
export interface GateVerdict {
  readonly verdict: 'pass' | 'fail';
  readonly reasoning: string;
  readonly criteriaResults: readonly CriterionResult[];
  readonly feedback: string;
  readonly error?: string;
}

/** `runVerifyCommand`'s result shape (`gate-evaluator.js:137-150`). */
export interface VerifyResult {
  readonly exitCode: number;
  readonly outputTail: string;
}

/** What a passing gate emits to its downstream nodes and to the run record. */
export interface GatePass {
  readonly verdict: 'pass';
  /**
   * `gate_passed` means a judge accepted the work. `verify_passed` means an exit
   * code alone did, with NO model involved -- weaker evidence, named differently
   * on purpose (`workflow-orchestrator.js#executePhase:507`).
   */
  readonly stoppedBy: 'gate_passed' | 'verify_passed';
  readonly attempt: number;
}

/**
 * The gate assessed the work and refused it.
 *
 * A plain `Error` would do, but the type carries the attempt number and lets a
 * caller (and the tests) tell a rejection apart from an outage without matching
 * on a message.
 */
export class GateRejection extends Error {
  readonly gateId: string;
  readonly attempt: number;
  readonly criteriaResults: readonly CriterionResult[];

  constructor(gateId: string, attempt: number, reasoning: string, criteriaResults: readonly CriterionResult[]) {
    super(`gate "${gateId}" rejected the work on attempt ${attempt}: ${reasoning}`);
    this.name = 'GateRejection';
    this.gateId = gateId;
    this.attempt = attempt;
    this.criteriaResults = criteriaResults;
  }
}

export interface GateBodyOptions {
  /** The workflow directory. A branch's own directory is `<dir>/branches/<id>`. */
  readonly workflowDir: string;
  /** The phase's branches, for the remediation channel and its filename. */
  readonly branches: readonly HostBranch[];
  /**
   * Required, not optional. "Halt the run without a verdict" is a control-plane
   * operation, and a run with no control plane cannot express it -- so a gated
   * graph must be given one rather than silently degrading an outage into a
   * rejection that spends the budget.
   */
  readonly controller: RunController;
  /** The judge. Injected because spawning belongs to the host, not to this subtree. */
  readonly evaluate: (gate: HostGate, attempt: number) => Promise<GateVerdict>;
  /** Required only when the gate carries `verify.cmd`; injected for the same reason. */
  readonly runVerify?: (cmd: string, cwd: string) => Promise<VerifyResult>;
  /** Where a non-fatal problem is reported. Never silent -- see `onWarn` below. */
  readonly onWarn?: (message: string) => void;
  /** Test seams, not policy. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly evaluatorRetryMs?: number;
}

export function gateBody(gate: HostGate, options: GateBodyOptions): StepBody {
  const {
    workflowDir,
    branches,
    controller,
    evaluate,
    runVerify,
    // A dropped warning is how the host's own "PROMPT.md was ignored" class of
    // problem stayed invisible; console is a sink, never a no-op.
    onWarn = (message: string) => console.warn(message),
    sleep = abortableSleep,
    evaluatorRetryMs = GATE_EVALUATOR_RETRY_MS,
  } = options;

  if (!controller) {
    throw new Error(
      `gate "${gate.id}" needs a controller: an evaluator outage halts the RUN, ` +
        'and a run with no control plane cannot express that without spending a gate retry it did not earn',
    );
  }
  const verifyCmd = gate.verify?.cmd;
  if (verifyCmd && !runVerify) {
    throw new Error(
      `gate "${gate.id}" declares verify.cmd ${JSON.stringify(verifyCmd)} but no runVerify was supplied. ` +
        'Skipping the precondition would turn a gate refutable by an exit code into a model call.',
    );
  }

  const branchById = new Map(branches.map((branch) => [branch.id, branch]));
  const maxRetries = gate.maxRetries || 0;

  // See the header: this counter must OUTLIVE one call, because a subgraph retry
  // calls the same body again.
  let attempt = 0;

  return async (ctx: Ctx): Promise<GatePass> => {
    attempt += 1;

    // Layer (a): the mechanical verifier runs FIRST and short-circuits, so a
    // phase refutable by an exit code never pays for a model call
    // (`workflow-orchestrator.js#executePhase:428-460`).
    let result: GateVerdict | null = null;
    let verifyOnlyPass = false;
    if (verifyCmd) {
      const verdict = await runVerify!(verifyCmd, workflowDir);
      if (verdict.exitCode !== 0) {
        result = {
          verdict: 'fail',
          reasoning: `Verification command failed (exit ${verdict.exitCode}): ${verifyCmd}`,
          criteriaResults: [{
            criterion: `Verification command must pass: ${verifyCmd}`,
            met: false,
            evidence: verdict.outputTail || '(no output)',
          }],
          feedback: verdict.outputTail || `The command exited ${verdict.exitCode} with no output.`,
        };
      } else if ((gate.criteria ?? []).length === 0) {
        // Nothing left to judge -- a model call here would buy nothing.
        verifyOnlyPass = true;
        result = {
          verdict: 'pass',
          reasoning: `Verification command passed: ${verifyCmd}`,
          criteriaResults: [],
          feedback: '',
        };
      }
      // Otherwise fall through: cmd is a PRECONDITION, and the criteria the
      // author could not mechanise still need the judge.
    }

    // Layer (b): the judge, retried on an OUTAGE and only on an outage.
    if (result === null) {
      for (let tries = 1; ; tries++) {
        const answer = await evaluate(gate, attempt);
        if (!answer.error) {
          result = answer;
          break;
        }

        onWarn(
          `Gate ${gate.id} evaluator did not produce a verdict (${answer.error}), ` +
            `attempt ${tries}/${GATE_EVALUATOR_MAX_ATTEMPTS}: ${answer.reasoning}`,
        );

        if (tries >= GATE_EVALUATOR_MAX_ATTEMPTS) {
          // No verdict was ever obtained, so nothing is written and no budget is
          // spent. `abort` rather than `throw` because this stops the RUN, and
          // it is the same mapping DECISIONS.md fixes for steering HALT.
          controller.abort(EVALUATOR_HALT_REASON);
          throw controller.signal.reason;
        }

        // A stop during the wait rejects with the operator's reason, which is
        // the truer account of why the run ended than the evaluator's outage.
        await sleep(evaluatorRetryMs, ctx.signal);
      }
    }

    if (result.verdict === 'pass') {
      return { verdict: 'pass', stoppedBy: verifyOnlyPass ? 'verify_passed' : 'gate_passed', attempt };
    }

    // A REJECTION. `handleGateFailure:503` halts BEFORE writing anything when the
    // gate halts by policy or the budget is gone -- so the final rejection writes
    // no remediation. That is not an omission: an unchecked story nothing will
    // ever address would sit in the PRD and poison the next manual run.
    const budgetLeft = gate.actionOnFail !== 'halt' && attempt - 1 < maxRetries;
    if (budgetLeft) {
      writeRemediation(gate, result, attempt, ctx, branchById, workflowDir, onWarn);
    }

    throw new GateRejection(gate.id, attempt, result.reasoning, result.criteriaResults);
  };
}

/**
 * Write the durable artifact and the LIVE channel, for each branch that reached
 * this gate.
 *
 * WHICH BRANCHES: `ctx.inputs` is keyed by the nodes whose edges fired into this
 * one, so a branch the operator skipped is simply absent from it. That reproduces
 * `handleGateFailure:518-526` -- which resets the branches that are neither
 * complete nor skipped, falling back to ALL the complete ones when that set is
 * empty -- without a second copy of the filter, because the executor's edge state
 * has already computed the same answer.
 */
function writeRemediation(
  gate: HostGate,
  result: GateVerdict,
  attempt: number,
  ctx: Ctx,
  branchById: ReadonlyMap<string, HostBranch>,
  workflowDir: string,
  onWarn: (message: string) => void,
): void {
  for (const branchId of Object.keys(ctx.inputs)) {
    const branch = branchById.get(branchId);
    if (!branch) continue; // not a branch of this phase; nothing to remediate

    const branchDir = path.resolve(workflowDir, 'branches', branch.id);
    if (!existsSync(branchDir)) mkdirSync(branchDir, { recursive: true });

    // The durable artifact. No agent prompt reads it by this name -- it is the
    // record, and the channel below is what makes the retry do work. WRITTEN, not
    // appended, matching `handleGateFailure:551`: one file per attempt, so there
    // is nothing to accumulate into.
    writeFileSync(
      path.join(branchDir, `gate-feedback-${attempt}.md`),
      `# Gate Feedback (Attempt ${attempt})\n\n` +
        `**Verdict**: ${result.verdict}\n` +
        `**Reasoning**: ${result.reasoning}\n\n` +
        `## Failed Criteria\n${notMet(result)
          .map((c) => `- ${c.criterion}: ${c.evidence || 'No evidence'}`)
          .join('\n')}\n\n` +
        `## Feedback\n${result.feedback}\n`,
      'utf8',
    );

    const channel = remediationChannel(branch);
    if (channel.kind === 'story') {
      appendGateStory(branchDir, branchSpecFileName(branch), gate, result, attempt, onWarn);
    } else {
      appendGateRemediation(path.join(branchDir, channel.file), gate, result, attempt);
    }
  }
}

/**
 * Which file a gate's remediation must land in for the branch restart to do work.
 *
 * `gate-evaluator.js#gateRemediationChannel`, verified there against the engines
 * rather than assumed. A SINGLE channel would be dead for three of the four
 * modes: ralph exits "All stories already complete! Nothing to do." unless an
 * unchecked story appears; goal-loop reads `steering.md` and blanks it each
 * iteration; evolve-loop has no steering read at all and re-reads
 * `guardrails.md` every iteration.
 */
export function remediationChannel(branch: HostBranch): { kind: 'story' } | { kind: 'append'; file: string } {
  const mode = resolveBranchMode(branch);
  if (mode === 'prd' || mode === 'gan') return { kind: 'story' };
  if (mode === 'goal') return { kind: 'append', file: 'steering.md' };
  return { kind: 'append', file: 'guardrails.md' };
}

/**
 * Append an UNCHECKED remediation story to a branch's PRD.
 *
 * This is the whole point of the gate-retry repair: resetting a branch restarts
 * ralph, but ralph exits immediately when every checkbox is ticked, so before
 * this existed a gate retry re-scored identical bytes and burned every attempt.
 *
 * A MISSING PRD IS WARNED ABOUT, NOT INVENTED. The host returns null and logs;
 * writing a stub would send an agent off after a spec nobody wrote.
 */
function appendGateStory(
  branchDir: string,
  prdFileName: string,
  gate: HostGate,
  result: GateVerdict,
  attempt: number,
  onWarn: (message: string) => void,
): void {
  const prdPath = path.join(branchDir, prdFileName);
  if (!existsSync(prdPath)) {
    onWarn(`[WARN] Cannot schedule gate remediation: ${prdPath} does not exist`);
    return;
  }

  const existing = readFileSync(prdPath, 'utf8');
  const eol = existing.includes('\r\n') ? '\r\n' : '\n';

  const failed = notMet(result).map((c) => oneLine(c.criterion)).filter(Boolean);
  // ralph refuses a PRD whose story has no checkboxes ("can never be detected as
  // complete"), so an empty criteriaResults MUST still produce one actionable box.
  const boxes = failed.length > 0 ? failed : ['Address the gate feedback below'];

  const block = [
    '',
    `### US-GATE-${attempt}: Address gate feedback (attempt ${attempt}) [Priority: 1]`,
    ...boxes.map((c) => `- [ ] ${c}`),
    '',
    `Gate \`${gate.id}\` returned verdict \`${result.verdict}\` on attempt ${attempt}.`,
    '',
    'Gate reasoning:',
    ...quoteBlock(result.reasoning),
    '',
    'Feedback:',
    ...quoteBlock(result.feedback || '(none supplied)'),
    '',
  ].join(eol);

  appendFileSync(prdPath, (existing.endsWith('\n') ? '' : eol) + block, 'utf8');
}

/**
 * The non-PRD analogue, for `goal` and `evolve`. Same two invariants: the model's
 * prose is blockquoted so a `### US-...` line in it cannot forge a heading, and
 * nothing is overwritten -- a human-seeded steering note or guardrail survives.
 *
 * The block is deliberately imperative: both loops hand this text to the agent as
 * running instructions, not as a report.
 */
function appendGateRemediation(target: string, gate: HostGate, result: GateVerdict, attempt: number): void {
  const existing = existsSync(target) ? readFileSync(target, 'utf8') : '';
  const eol = existing.includes('\r\n') ? '\r\n' : '\n';
  const failed = notMet(result).map((c) => oneLine(c.criterion)).filter(Boolean);

  const block = [
    '',
    `## Gate feedback (attempt ${attempt})`,
    '',
    `Gate \`${gate.id}\` reviewed the work and returned verdict \`${result.verdict}\`.`,
    'The work is not accepted yet. Address the following before anything else,',
    'then continue.',
    '',
    ...(failed.length > 0
      ? ['Criteria that were not met:', ...failed.map((c) => `- ${c}`)]
      : ['No individual criterion was reported; treat the feedback below as the requirement.']),
    '',
    'Gate reasoning:',
    ...quoteBlock(result.reasoning),
    '',
    'Feedback:',
    ...quoteBlock(result.feedback || '(none supplied)'),
    '',
  ].join(eol);

  appendFileSync(target, (!existing || existing.endsWith('\n') ? '' : eol) + block, 'utf8');
}

function notMet(result: GateVerdict): CriterionResult[] {
  return (result.criteriaResults ?? []).filter((c) => !c.met);
}

/** Collapse text to a single safe line for use inside a markdown checkbox. */
function oneLine(text: string): string {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .replace(/^[-*]\s*\[[ xX]\]\s*/, '') // criterion already written as a checkbox
    .trim();
}

/**
 * Blockquote a free-text block so a heading inside model output cannot forge a
 * story boundary -- both PRD parsers split on a line starting '### '.
 */
function quoteBlock(text: string): string[] {
  const body = String(text ?? '').trim();
  if (!body) return [];
  return body.split(/\r?\n/).map((line) => `> ${line}`);
}
