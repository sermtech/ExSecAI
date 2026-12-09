/**
 * The per-run environment `loadAutomation` needs to build typed nodes' bodies.
 *
 * ONE definition of "what a caller hands the loader" so the live run, the
 * preview, the plan, the body check and the dashboard cannot each invent their
 * own clock, zone or success hook.
 *
 * `onRunSuccess` is the important seam. A typed node that must remember
 * something (a `new-only` cursor) registers it there instead of writing it
 * mid-run, because a run that fails LATER must re-offer the same items. So the
 * callbacks are COLLECTED, and whoever owns the run decides their fate: the live
 * task runs them only after `execute` returned without throwing; a preview,
 * a plan and a body check never run them, which is what stops a preview from
 * advancing a cursor.
 */

import path from 'path';

import { DEFAULT_LLM_BACKEND } from './automation-llm.js';

/** The machine's IANA zone, the one every date in a template is printed in. */
export function systemTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** What a plan or graph view passes as `runDir`: no body runs there, so no folder exists. */
export const PLANNING_RUN_DIR = '(planning: no run folder)';

/**
 * `outputDir` as the data-root-relative, forward-slash path templates print for
 * `{{ run.folder }}`. Refuses a folder outside the data root: the `file`
 * capability is bounded to it, so a path outside would be unreadable anyway,
 * and saying so here names the cause.
 *
 * @param {string} dataRoot
 * @param {string} dir
 */
export function dataRootRelative(dataRoot, dir) {
  const rel = path.relative(dataRoot, dir).replace(/\\/g, '/');
  if (rel === '') return '.';
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`"${dir}" is outside the data root "${dataRoot}"; a run folder must live inside it`);
  }
  return rel;
}

/**
 * @param {object} args
 * @param {string} args.runDir - data-root-relative run folder
 * @param {string} [args.timeZone]
 * @param {() => Date} [args.now]
 * @param {Record<string, unknown>} [args.previous]
 * @returns {{ nodeEnv: object, callbacks: Array<() => Promise<void>> }}
 */
export function createNodeEnv({ runDir, timeZone = systemTimeZone(), now = () => new Date(), previous }) {
  const callbacks = [];
  return {
    callbacks,
    nodeEnv: {
      runDir,
      timeZone,
      now,
      ...(previous ? { previous } : {}),
      llmBackend: DEFAULT_LLM_BACKEND,
      onRunSuccess: (fn) => {
        if (typeof fn !== 'function') throw new Error('onRunSuccess needs a function');
        callbacks.push(fn);
      },
    },
  };
}

/**
 * `NodeEnv.updateState` for ONE run: a serialized read-modify-write of the
 * automation's state.
 *
 * `caps.state` is a whole-object read and a whole-object write, and the graph
 * executor runs ready nodes concurrently. Two nodes that each read, change and
 * write lose one update: the second write carries the first read's copy. Every
 * typed node that keeps a ledger or a seen set goes through this instead, and
 * the single promise chain here is what makes the second read see the first
 * write. One chain per run, because the loader builds one env per run.
 *
 * The mutator returns the state to write, or `undefined` for "no change"
 * (nothing is written). A throw from the mutator or the write rejects THAT
 * call and leaves the queue running for the next one.
 *
 * @param {{ read: () => Promise<object>, write: (value: object) => Promise<void> }} state
 */
export function makeUpdateState(state) {
  let tail = Promise.resolve();
  return (mutator) => {
    if (typeof mutator !== 'function') throw new Error('updateState needs a mutator function');
    const job = tail.then(async () => {
      const current = await state.read();
      const next = await mutator(current);
      if (next === undefined) return current;
      await state.write(next);
      return next;
    });
    tail = job.catch(() => {});
    return job;
  };
}

/**
 * Run the collected callbacks in registration order. The caller invokes this
 * ONLY after the run finished without throwing; the first failure stops the
 * rest and is rethrown with the reason it matters.
 *
 * @param {Array<() => Promise<void>>} callbacks
 */
export async function runSuccessCallbacks(callbacks) {
  for (const fn of callbacks) {
    try {
      await fn();
    } catch (err) {
      throw new Error(`the run finished, but recording its success failed: ${err.message}`, { cause: err });
    }
  }
}
