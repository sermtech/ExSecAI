/**
 * The live control plane for one run: abort the whole run, skip a node, hold a
 * node paused.
 *
 * Stage 3 of INTEGRATION-PLAN.md grows the executor by four things; this is one
 * of them. The semantics are NOT invented -- they are read off the host control
 * plane the owner uses daily, which this engine folds together with (DECISIONS.md,
 * "The host's workflow engine and this graph become ONE engine"). AGENTS.md
 * permits reading host files and forbids importing from `scripts/`, so every rule
 * below cites the file and line it came from and nothing is imported.
 *
 * Host files read, at the commit checked out on 2026-09-08:
 *
 *   scripts/supervisor/workflow-fsm.js               BRANCH_TRANSITIONS
 *   scripts/supervisor/workflow-commands.js          processCommands, the queue
 *   scripts/dashboard/server/lib/workflow-branch-control.js  pause/play/stop/skip
 *   scripts/supervisor/workflow-orchestrator.js      awaitBranches
 *   scripts/supervisor/workflow-steering.js          checkSteering
 *   docs/plans/workflow-architecture-refactor.md     the auto-restart incident
 *
 * The mapping DECISIONS.md fixes:
 *
 *   steering HALT / stop_workflow  ->  abort()
 *   steering SKIP_PHASE / skip_branch -> skip(nodeId)
 *   pause_branch / play_branch     ->  pause(nodeId) / resume(nodeId)
 *
 * ---------------------------------------------------------------------------
 * THE BUG THIS SHAPE EXISTS TO MAKE IMPOSSIBLE
 * ---------------------------------------------------------------------------
 *
 * `docs/plans/workflow-architecture-refactor.md:94-103` records it exactly:
 * pausing a branch set `bs.status = 'paused'` AND called `loopService.stopLoop`,
 * which set the Ralph loop's own `config.status` to 'idle'; `awaitBranches` then
 * read that idle loop as a crash (`workflow-orchestrator.js#awaitBranches:190`,
 * `loop.status === 'failed' || loop.status === 'idle'`) and auto-restarted the
 * branch with backoff. The pause intent was silently lost. User symptom: "I
 * paused and restarted a node, but it won't progress."
 *
 * The class of bug is not "a missing check". It is that the intent lived in one
 * representation and the scheduling decision was taken from a DIFFERENT,
 * incidental one -- the side effect the pause happened to cause. Adding
 * `if (bs.status === 'paused') continue` before the health check (which is what
 * the host now does, `workflow-orchestrator.js#awaitBranches:161`) removes this instance and
 * leaves the class: any future reader of any other derived signal reintroduces it.
 *
 * Four structural properties here, each tested:
 *
 *   1. THE PAUSE IS THE WAIT, NOT A FLAG SOMEONE ELSE POLLS. A paused node is
 *      blocked inside `settle()` and is never handed back to a scheduler in a
 *      state that scheduler could interpret. There is no observable "idle" to
 *      misread, because a paused node never reaches a poll loop at all.
 *   2. ONE STORE. `#paused` is both the map `isPaused` reads and the queue
 *      `settle` blocks on. They cannot disagree: `isPaused(id)` is true exactly
 *      when a `settle(id)` would block. A second copy of a rule is how the two
 *      copies start disagreeing, so there is no second copy.
 *   3. ONLY EXPLICIT INTENT RELEASES A WAITER. A gate is settled by `resume`,
 *      `skip`, `interrupt` or `abort` and by nothing else. There is no restart,
 *      retry, reconcile or health-check path in this file, so no supervisor can
 *      "helpfully" resume a node it believes died. `interrupt` was MISSING from
 *      that list until 2026-09-09, and the omission was a hang rather than a
 *      documentation slip: pause-then-stop on one branch left its waiter pending
 *      until a run-wide abort released it. Every one of the four is a deliberate
 *      operator act, which is what "explicit intent" means -- and each rejects
 *      the waiter with its OWN reason, so the body learns which stop happened.
 *   4. AFTER ABORT, RE-ARMING IS REFUSED LOUDLY. `pause`, `resume` and `skip`
 *      throw once the run is aborted, mirroring the host's own remedy: a
 *      `stop_workflow` rejects every command still in the queue with 409
 *      (`workflow-commands.js:50-53`). A stop cannot be quietly undone by a
 *      control command that arrived late.
 *
 * ---------------------------------------------------------------------------
 * NO POLLING, NO TIMERS, NO LISTENERS
 * ---------------------------------------------------------------------------
 *
 * The host polls on a 5s interval (`awaitBranches`, `pollMs = 5000`). This does
 * not: a gate is a promise, released by the call that changes the intent. That
 * matters beyond tidiness -- DECISIONS.md carries "a paused Ralph node holds a
 * wave open for hours, so stop must reach the poll loop through `ctx.signal` or a
 * stop hangs" as a known-unverified risk. Here abort reaches every waiter in the
 * same synchronous call that aborts the signal.
 *
 * This file creates ZERO timers and registers ZERO `AbortSignal` listeners. It
 * needs no listener because `abort()` is the only path that can abort the signal,
 * so it releases the waiters itself. That is the no-leak property by
 * construction rather than by discipline, and `test/controller.test.ts` measures
 * it with `process.getActiveResourcesInfo()` rather than asserting it.
 *
 * A gate's promise is created LAZILY, inside `settle()`. `pause()` records intent
 * and allocates nothing. If it allocated a promise eagerly, pausing a node nobody
 * ever awaits and then aborting would reject an unawaited promise -- an
 * unhandled rejection that crashes the host process. Tested.
 */

import type { NodeId } from '../graph/schema.ts';

/**
 * Why a `settle()` refused to let a node proceed.
 *
 * `aborted` is the whole run; `skipped` is this node only. Both are control-plane
 * decisions rather than failures, so the executor branches on `reason` instead of
 * treating either as a node error.
 */
export type RunControlReason = 'aborted' | 'skipped' | 'interrupted';

export class RunControlError extends Error {
  readonly reason: RunControlReason;
  /** The node the decision applies to; null for a whole-run abort. */
  readonly nodeId: NodeId | null;

  constructor(reason: RunControlReason, message: string, nodeId: NodeId | null = null) {
    super(message);
    this.name = 'RunControlError';
    this.reason = reason;
    this.nodeId = nodeId;
  }
}

/**
 * `workflow-commands.js:45` stamps `state.haltReason = 'user_stopped'` for a stop
 * command. Same word, so a folded run record reads the same on both engines.
 */
export const DEFAULT_ABORT_REASON = 'user_stopped';

/**
 * `workflow-commands.js:102` transitions a stopped branch to `failed`. Same
 * outcome here, reached by the body failing rather than by a status assignment.
 */
export const DEFAULT_INTERRUPT_REASON = 'branch_stopped';

export interface SkipOptions {
  /** True means the host's SKIP_PHASE: do not run it, but let successors run. */
  readonly propagate?: boolean;
}

export interface RunController {
  /** Aborts the whole run. Aborted with a `RunControlError` as its `reason`. */
  readonly signal: AbortSignal;

  /**
   * Stops the run. Idempotent -- the FIRST reason wins and later calls do
   * nothing, matching the `AbortController` this exposes, whose `signal.reason`
   * is set once by the platform. This is the one place the host FSM is NOT
   * followed: `WORKFLOW_TRANSITIONS.halted` is `['idle']`
   * (`workflow-fsm.js:11`), so a second stop throws there and is reported to the
   * caller as a rejected command. Overriding the platform primitive to reproduce
   * that would mean a double-clicked stop button raises, and it would let a
   * second abort rewrite why the run stopped. The run stopped for the first
   * reason.
   */
  abort(reason?: string): void;

  /**
   * The node does not run; downstream treats it as skipped.
   *
   * Terminal and one-way: `BRANCH_TRANSITIONS.skipped` is `[]`
   * (`workflow-fsm.js:22`), so skipping twice throws rather than passing quietly.
   * Skipping a PAUSED node is legal (`paused: ['running','skipped','failed']`,
   * `workflow-fsm.js:19`) and releases its waiter -- `skip_branch` stops the loop
   * of a paused branch for exactly this reason
   * (`workflow-branch-control.js:114`, `workflow-commands.js:116`).
   */
  skip(nodeId: NodeId, options?: SkipOptions): void;
  isSkipped(nodeId: NodeId): boolean;
  /**
   * Whether a skipped node's successors should still run.
   *
   * FALSE by default, and that default is the one this engine already had: the
   * node did not run, so nothing that depended on it may either. TRUE is the
   * host's `SKIP_PHASE` directive, which marks the phase complete and CARRIES
   * ON. They are two different operations and folding them strands every later
   * phase, so the caller states which one it means.
   */
  skipPropagates(nodeId: NodeId): boolean;

  /**
   * Stop ONE node's work, without stopping the run.
   *
   * The missing primitive. `signal` is run-wide, so a body could be told "the
   * run is over" and never "just you, stop" -- which is why the host's
   * `stop_branch` had no expressible mapping and had to be refused. An
   * interrupted node's body sees its OWN signal abort; what it does about that
   * is the body's business, and that is the point: `ralph-body.ts` stops its
   * external loop first, so the intent never has to be inferred from a side
   * effect. That is the property that makes the auto-restart incident recorded
   * at the top of this file impossible here.
   *
   * An interrupt is a NODE FAILURE, not a control stop. `execute.ts` lets it
   * fall through to ordinary failure handling, so it becomes the host's
   * `branch_failed` -- an operator stopping one branch has broken that branch on
   * purpose, and the phase should react exactly as if it had died.
   */
  interrupt(nodeId: NodeId, reason?: string): void;

  /**
   * The signal a body receives: aborted when the RUN stops or when THIS NODE is
   * interrupted, whichever comes first.
   */
  signalFor(nodeId: NodeId): AbortSignal;

  /**
   * Holds the node before it runs. Throws if it is already paused
   * (`paused -> paused` is absent from `workflow-fsm.js:19`) or already skipped
   * (skipped is terminal).
   */
  pause(nodeId: NodeId): void;

  /**
   * Releases a paused node. A no-op on a node that is not paused, matching
   * `play_branch`, which short-circuits an already-running branch with
   * `{ ok: true, message: 'Branch already running' }` BEFORE reaching the FSM
   * (`workflow-commands.js:77-80`). Throws on a skipped node, because that call
   * does reach the FSM and `skipped -> running` is invalid.
   */
  resume(nodeId: NodeId): void;
  isPaused(nodeId: NodeId): boolean;

  /**
   * Resolves when the node may proceed. Rejects with a `RunControlError` if the
   * run is or becomes aborted, and if the node is or becomes skipped.
   *
   * Rejecting on `skipped` is a deliberate widening of "resolves when the node is
   * not paused". Two reasons. A paused node CAN be skipped -- the host FSM allows
   * it and the host's skip handler explicitly stops a paused branch -- so a
   * design where only abort releases the gate would hang forever on a real,
   * reachable command. And making `settle` the single gate removes the failure
   * this codebase repeats most: a caller that awaits `settle`, forgets the
   * separate `isSkipped` check, and runs a node the operator skipped. A control
   * that exists and is wrong reads as safety.
   */
  settle(nodeId: NodeId): Promise<void>;
}

interface Gate {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
  readonly reject: (err: RunControlError) => void;
}

class Controller implements RunController {
  readonly #ac = new AbortController();

  /**
   * Pause intent AND the waiters, in one structure -- property 2 above.
   * Key present  = paused. Value `null` = paused, nobody waiting yet (no promise
   * allocated). Value `Gate` = paused with at least one awaiter.
   */
  readonly #paused = new Map<NodeId, Gate | null>();

  readonly #skipped = new Set<NodeId>();

  /** Skipped ids whose successors should still run -- the host's SKIP_PHASE. */
  readonly #propagating = new Set<NodeId>();

  /** One abort controller per interrupted node. Allocated on first use. */
  readonly #interrupts = new Map<NodeId, AbortController>();

  get signal(): AbortSignal {
    return this.#ac.signal;
  }

  interrupt(nodeId: NodeId, reason?: string): void {
    this.#refuseWhenAborted('interrupt', nodeId);
    const ac = this.#nodeController(nodeId);
    if (ac.signal.aborted) return;   // idempotent, like abort()
    const error = new RunControlError('interrupted', reason ?? DEFAULT_INTERRUPT_REASON, nodeId);
    ac.abort(error);

    // A PAUSED NODE MUST BE RELEASED HERE TOO, for exactly the reason `skip`
    // gives two methods down: a waiter nothing releases wedges the run forever.
    // Firing the signal alone is not enough -- a paused node is blocked inside
    // `settle()` and has no body yet to receive that signal, so before this the
    // sequence pause-then-interrupt left the promise pending until a run-wide
    // `abort()` came along and rejected it with the ABORT's reason. Measured,
    // and reachable from the dashboard in two clicks.
    //
    // `paused -> failed` is a legal host transition (`workflow-fsm.js:19`) and
    // `workflow-commands.js` stop_branch does precisely this to a paused branch,
    // so the host has always been able to say it.
    const gate = this.#paused.get(nodeId);
    if (gate === undefined) return;
    this.#paused.delete(nodeId);
    gate?.reject(error);
  }

  signalFor(nodeId: NodeId): AbortSignal {
    // Once the run is over there is nothing to combine, and returning the run's
    // own signal keeps `signal.reason` the reason the RUN stopped.
    if (this.#ac.signal.aborted) return this.#ac.signal;
    const node = this.#nodeController(nodeId).signal;
    if (node.aborted) return node;
    // Whichever fires first wins, and its `reason` is carried through -- so a
    // body that rethrows `signal.reason` reports the right kind of stop.
    return AbortSignal.any([this.#ac.signal, node]);
  }

  #nodeController(nodeId: NodeId): AbortController {
    let ac = this.#interrupts.get(nodeId);
    if (!ac) {
      ac = new AbortController();
      this.#interrupts.set(nodeId, ac);
    }
    return ac;
  }

  abort(reason?: string): void {
    if (this.#ac.signal.aborted) return;

    const error = new RunControlError('aborted', reason ?? DEFAULT_ABORT_REASON);
    this.#ac.abort(error);

    // Release every waiter in the same call that aborts the signal. No listener,
    // no tick of delay, no poll interval to wait out.
    const gates = [...this.#paused.values()];
    this.#paused.clear();
    for (const gate of gates) gate?.reject(error);
  }

  skipPropagates(nodeId: NodeId): boolean {
    return this.#propagating.has(nodeId);
  }

  skip(nodeId: NodeId, options: SkipOptions = {}): void {
    this.#refuseWhenAborted('skip', nodeId);
    if (this.#skipped.has(nodeId)) {
      throw new Error(
        `node "${nodeId}" is already skipped; "skipped" is terminal ` +
          '(BRANCH_TRANSITIONS.skipped is [] in scripts/supervisor/workflow-fsm.js)',
      );
    }

    this.#skipped.add(nodeId);
    if (options.propagate) this.#propagating.add(nodeId);

    // paused -> skipped is a legal host transition, so a paused waiter must be
    // released here or a skip wedges the run forever.
    const gate = this.#paused.get(nodeId);
    if (gate === undefined) return;
    this.#paused.delete(nodeId);
    gate?.reject(this.#skipError(nodeId, 'was skipped while paused'));
  }

  isSkipped(nodeId: NodeId): boolean {
    return this.#skipped.has(nodeId);
  }

  pause(nodeId: NodeId): void {
    this.#refuseWhenAborted('pause', nodeId);
    if (this.#skipped.has(nodeId)) {
      throw new Error(
        `cannot pause node "${nodeId}": it is skipped, and "skipped" is terminal ` +
          '(scripts/supervisor/workflow-fsm.js)',
      );
    }
    if (this.#paused.has(nodeId)) {
      throw new Error(
        `node "${nodeId}" is already paused; paused -> paused is not a valid ` +
          'branch transition (scripts/supervisor/workflow-fsm.js)',
      );
    }
    // Intent only. The promise is allocated in settle(), by whoever waits.
    this.#paused.set(nodeId, null);
  }

  resume(nodeId: NodeId): void {
    this.#refuseWhenAborted('resume', nodeId);
    if (this.#skipped.has(nodeId)) {
      throw new Error(
        `cannot resume node "${nodeId}": it is skipped, and skipped -> running is ` +
          'not a valid branch transition (scripts/supervisor/workflow-fsm.js)',
      );
    }

    const gate = this.#paused.get(nodeId);
    if (gate === undefined) return; // not paused: idempotent, as play_branch is
    this.#paused.delete(nodeId);
    gate?.resolve();
  }

  isPaused(nodeId: NodeId): boolean {
    return this.#paused.has(nodeId);
  }

  settle(nodeId: NodeId): Promise<void> {
    if (this.#ac.signal.aborted) return Promise.reject(this.#ac.signal.reason);
    if (this.#skipped.has(nodeId)) {
      return Promise.reject(this.#skipError(nodeId, 'is skipped'));
    }

    const existing = this.#paused.get(nodeId);
    if (existing === undefined) return Promise.resolve();
    if (existing !== null) return existing.promise; // every waiter shares one gate

    const gate = newGate();
    this.#paused.set(nodeId, gate);
    return gate.promise;
  }

  #skipError(nodeId: NodeId, what: string): RunControlError {
    return new RunControlError('skipped', `node "${nodeId}" ${what}`, nodeId);
  }

  /**
   * Property 4. Once the run is aborted nothing may re-arm it, so a stop that
   * raced a pause or a play cannot silently resurrect the node.
   */
  #refuseWhenAborted(operation: string, nodeId: NodeId): void {
    if (!this.#ac.signal.aborted) return;
    const reason = this.#ac.signal.reason as RunControlError | undefined;
    throw new RunControlError(
      'aborted',
      `cannot ${operation} node "${nodeId}": the run was aborted (${reason?.message ?? 'unknown'})`,
      nodeId,
    );
  }
}

function newGate(): Gate {
  let resolve!: () => void;
  let reject!: (err: RunControlError) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export function createController(): RunController {
  return new Controller();
}
