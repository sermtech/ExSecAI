/**
 * A workflow BRANCH as a step body.
 *
 * This is the second half of the fold's central claim: a branch is not a node
 * kind, it is a `step` whose body drives an external Ralph loop through the
 * `loopService` interface `runWorkflow(dir, loopService, opts)` already takes as
 * a parameter. Nothing here imports from `scripts/`; the contract below is read
 * from the host and cited, per the one-way rule in `AGENTS.md`.
 *
 * Derived from two functions, which between them are the whole behaviour:
 *
 *   - `workflow-branch-launcher.js#startBranch:129-205` -- reuse an existing loop
 *     for the same directory, and only re-apply identity when it is NOT running,
 *     because `updateLoop` throws 409 mid-run and killing a working iteration to
 *     change a model is worse than letting it finish.
 *   - `workflow-orchestrator.js#awaitBranches:179-210` -- the status mapping and
 *     the restart policy.
 *
 * THE RESTART CONSTANTS ARE HARDCODED, DELIBERATELY. `MAX_BRANCH_RESTARTS = 3`
 * is a function-local at `workflow-orchestrator.js#awaitBranches:144` and the
 * backoff at `#awaitBranches:199-201` is likewise unreachable from
 * `workflow.json`. A per-node policy
 * here would be strictly MORE expressive than the host, and the extra
 * expressiveness would be a silent divergence rather than a feature. They are
 * pinned by a test in this subtree because the host's own test never reads
 * `restartAfter` -- change the base, the factor or the jitter there and its
 * suite stays green.
 *
 * A BRANCH RESTART IS NOT A SUBGRAPH RETRY. This backoff belongs to a branch
 * dying and being brought back; the gate's retry budget fires immediately and is
 * owned by `run/execute.ts#runSubgraph`. Folding them into one policy would give
 * gate retries a delay the host does not have.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join as joinPath } from 'node:path';

import type { Ctx, StepBody } from '../graph/contracts.ts';
import type { HostBranch } from './compile-workflow.ts';
import { branchContentField, branchSpecFileName, resolveBranchMode, type BranchMode } from './branch-mode.ts';

/** What `RalphLoopService` returns. Only the fields the orchestrator reads. */
export interface LoopConfig {
  readonly id: string;
  /** `idle` after `stopLoop` or a vanished PID; `complete` on exit 0; `failed` otherwise. */
  readonly status: string;
  readonly directory?: string;
  readonly cost?: { readonly total?: number };
}

/**
 * The five methods `runWorkflow` ever calls, and no more. Narrower than the real
 * service on purpose: a body that can reach further than the orchestrator could
 * would be able to do things the fold has no evidence for.
 */
export interface LoopService {
  createLoop(options: Record<string, unknown>): LoopConfig;
  startLoop(id: string): unknown;
  stopLoop(id: string): unknown;
  updateLoop(id: string, patch: Record<string, unknown>): unknown;
  getLoop(id: string): LoopConfig;
  listLoops(): readonly LoopConfig[];
}

/** `workflow-orchestrator.js#awaitBranches:144`. Three restarts means four total launches. */
export const MAX_BRANCH_RESTARTS = 3;
/** `workflow-orchestrator.js#awaitBranches:199-201`: `5000 * 2^restarts`, plus up to 50% jitter, uncapped. */
export const RESTART_BASE_MS = 5000;
export const RESTART_JITTER = 0.5;
/** `awaitBranches`'s own `pollMs = 5000` default. */
export const DEFAULT_POLL_MS = 5000;

/** The delay before restart number `restarts` (0-based), as the host computes it. */
export function restartDelayMs(restarts: number, random: () => number = Math.random): number {
  const base = RESTART_BASE_MS * Math.pow(2, restarts);
  return base + random() * base * RESTART_JITTER;
}

export interface RalphBodyOptions {
  readonly loopService: LoopService;
  /** The workflow directory. A branch's own directory is `<dir>/branches/<id>`. */
  readonly workflowDir: string;
  readonly pollMs?: number;
  /**
   * The WORKFLOW-level model, which OVERRIDES the branch's own.
   *
   * Not a preference -- it is what the host does. `startPendingBranches` calls
   * `startBranch(..., { model: workflow?.model })` and
   * `workflow-branch-launcher.js#resolveBranchIdentity:110` resolves
   * `opts.model || branch.model || null`, in that order. Omitting it here meant a
   * workflow-level model was silently dropped on this engine and every branch
   * fell back to the loop's default -- live in the corpus, since `test.json` sets
   * one and no branch model at all.
   */
  readonly model?: string | null;
  /** Test seams, not policy. Real runs use the defaults. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly random?: () => number;
}

/** What a finished branch reports upward, for the gate to read as its input. */
export interface RalphResult {
  readonly loopId: string;
  readonly directory: string;
  readonly restarts: number;
  readonly cost: number;
}

/**
 * Sleep, rejecting with the run's stop reason if the run is stopped first.
 *
 * Exported because `gate-body.ts` waits between evaluator attempts and must obey
 * a stop the same way. Two copies of "how a wait honours an abort" is how one of
 * them ends up leaking a listener or swallowing the reason.
 */
export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function join(dir: string, ...parts: string[]): string {
  // `node:path`, so the directory this hands `createLoop` is in the SAME form the
  // host writes -- `startBranch` builds it with `path.join`, and the two end up in
  // one registry.
  //
  // This used to be a hand-rolled `[dir, ...parts].join('/')`, arguing that
  // normalising "could stop a reused loop matching". On Windows it is what
  // GUARANTEED no match: the host's `loop.directory` is `...\branches\branch-1a`
  // and this produced `.../branches/branch-1a`, compared with `===`. So the reuse
  // lookup below could never find a loop the host had registered, every branch
  // that had run before fell through to `createLoop`, and that threw
  // "Directory already has a Ralph loop". Found by running the owner's own
  // workflow; invisible to every test, because the fixtures were written in this
  // file's own dialect.
  return joinPath(dir, ...parts);
}

/**
 * Windows writes the same directory several ways. `ralph-loop-service.js`
 * settles it inside `_assertDirectoryNotRegistered` with exactly this rule --
 * separators folded to `/`, then lowercased -- so the comparison here is the one
 * the service itself would make rather than a second opinion about it.
 */
function sameDir(a: string | undefined, b: string): boolean {
  // A loop with no directory matches nothing: it cannot be THIS branch's.
  if (a === undefined) return false;
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return norm(a) === norm(b);
}

/**
 * Build the body for one branch.
 *
 * The returned body creates or reuses the branch's loop, starts it, and polls
 * until it reaches a terminal state -- restarting a dead one with the host's
 * backoff, up to the host's limit, and stopping cleanly when the run is stopped.
 */
export function ralphBody(branch: HostBranch, options: RalphBodyOptions): StepBody {
  const {
    loopService,
    workflowDir,
    pollMs = DEFAULT_POLL_MS,
    model: workflowModel,
    sleep = abortableSleep,
    random = Math.random,
  } = options;

  const branchDir = join(workflowDir, 'branches', branch.id);

  return async (ctx: Ctx): Promise<RalphResult> => {
    const signal = ctx.signal;
    // Before anything is created. A run already stopped must not leave a fresh
    // Ralph loop behind for nobody to collect.
    if (signal.aborted) throw signal.reason;

    // Reuse before creating, keyed by DIRECTORY -- `startBranch:143-144` finds an
    // existing loop the same way, so a branch that has run once keeps its loop
    // and its history rather than getting a second one.
    const existing = loopService.listLoops().find((loop) => sameDir(loop.directory, branchDir));
    let loopId: string;
    if (existing) {
      loopId = existing.id;
      // Only when it is NOT running: `updateLoop` throws 409 mid-run, and the
      // host would rather let a working iteration finish on stale config than
      // kill it (`startBranch:157-160`).
      if (existing.status !== 'running') {
        loopService.updateLoop(existing.id, identityOf(branch, branchDir, workflowModel));
        loopService.startLoop(existing.id);
      }
    } else {
      // THE SPEC CONTENT IS REQUIRED, and omitting it was a real defect that
      // only a live run could find: every `_create*Loop` refuses without it
      // (`ralph-loop-service.js:522, 614` -- "name, directory, and prdContent
      // are required"), while the fake `loopService` in every test accepted any
      // options at all and handed back a loop. A fake more permissive than the
      // thing it stands in for is a fake that certifies nothing.
      const mode = resolveBranchMode(branch);
      const created = loopService.createLoop({
        name: `[WF] ${branch.name}`,
        directory: branchDir,
        mode,
        [branchContentField(branch)]: readSpec(branchDir, branch, mode),
        ...identityOf(branch, branchDir, workflowModel),
      });
      loopId = created.id;
      loopService.startLoop(loopId);
    }

    /**
     * Wait, and stop the external loop if the run is stopped while waiting.
     *
     * Both waits go through here because a branch spends nearly all its life in
     * one of them -- hours, for a real Ralph loop. An abort that merely escaped
     * would leave the process running with nothing left to collect it, which is
     * the failure this body exists to prevent.
     */
    const waitOrStop = async (ms: number): Promise<void> => {
      try {
        await sleep(ms, signal);
      } catch (cause) {
        loopService.stopLoop(loopId);
        throw cause;
      }
    };

    let restarts = 0;
    let cost = 0;

    for (;;) {
      if (signal.aborted) {
        // Stop the external process before leaving. Without this a stopped run
        // abandons a live Ralph loop that nothing will ever collect.
        loopService.stopLoop(loopId);
        throw signal.reason;
      }

      let loop: LoopConfig;
      try {
        loop = loopService.getLoop(loopId);
      } catch (cause) {
        // The loop record is gone. `awaitBranches:382-386` fails the branch
        // outright here -- no restart, no backoff -- because there is nothing
        // left to restart.
        throw new Error(`branch "${branch.id}" loop not found (${loopId})`, { cause });
      }

      if (typeof loop.cost?.total === 'number') cost = loop.cost.total;

      if (loop.status === 'complete') {
        return { loopId, directory: branchDir, restarts, cost };
      }

      // `idle` is in here on purpose and it is a broad net: the host reaches it
      // from `stopLoop` AND from `reconcileRunningLoops` marking a vanished PID
      // idle after a server restart. Both mean "not running any more".
      if (loop.status === 'failed' || loop.status === 'idle') {
        if (restarts >= MAX_BRANCH_RESTARTS) {
          throw new Error(
            `branch "${branch.id}" failed permanently after ${MAX_BRANCH_RESTARTS} restart attempts`,
          );
        }
        await waitOrStop(restartDelayMs(restarts, random));
        restarts += 1;
        loopService.startLoop(loopId);
        continue;
      }

      await waitOrStop(pollMs);
    }
  };
}

/**
 * The branch's spec, read from its own directory.
 *
 * `startBranch:172-185` verbatim in effect, including the asymmetry that looks
 * inconsistent and is not:
 *
 *   - goal and evolve THROW when the spec is missing. `createLoop` validates
 *     their shape (goal needs `## Goal` AND `## Success Criteria`), and a stub
 *     that satisfied the validator would send an agent off after a goal nobody
 *     wrote. Failing here fails THIS BRANCH, which the enclosing subgraph
 *     reports, rather than inventing work.
 *   - prd and gan fall back to a stub, which is pre-existing behaviour: a PRD is
 *     a list of stories, and an empty one is an honest "nothing to do" rather
 *     than a fabricated instruction.
 */
function readSpec(branchDir: string, branch: HostBranch, mode: BranchMode): string {
  const file = branchSpecFileName(branch);
  const specPath = join(branchDir, file);
  if (existsSync(specPath)) return readFileSync(specPath, 'utf8');

  if (mode === 'goal' || mode === 'evolve') {
    throw new Error(
      `Branch ${branch.id} runs in ${mode} mode but ${file} is missing (expected at ${specPath}). ` +
        'Create it, or set the branch mode to prd.',
    );
  }
  return `# PRD: ${branch.name}\n\n## Overview\nAuto-generated branch PRD.\n`;
}

/**
 * The branch fields that are re-applied on every restart.
 *
 * `startBranch` re-applies identity before restarting because `workflow.json` is
 * the source of truth: until 2026-08-06 a restart reused the loop exactly as
 * first created, so every later edit -- model, persona, context dir, timeout,
 * iterations -- was silently discarded for any branch that had run once, and a
 * branch repointed at a working provider came back up on the dead one.
 */
function identityOf(
  branch: HostBranch,
  branchDir: string,
  workflowModel?: string | null,
): Record<string, unknown> {
  // `opts.model || branch.model`, the launcher's own precedence at
  // `workflow-branch-launcher.js:110`. The workflow's model wins; the key stays
  // ABSENT when neither is set, because `createLoop` reads an absent field as
  // "use the default" while a null would clear one.
  const model = workflowModel || branch.model;
  return {
    directory: branchDir,
    ...(model ? { model } : {}),
    ...(branch.agentPersona ? { personaPath: branch.agentPersona } : {}),
    ...(branch.contextDir ? { contextDir: branch.contextDir } : {}),
    ...(branch.maxIterations !== undefined ? { maxIterations: branch.maxIterations } : {}),
    ...(branch.timeout !== undefined ? { timeout: branch.timeout } : {}),
  };
}
