/**
 * Execution contracts: what a trigger declares, what a body receives, and what a
 * body may return.
 *
 * The trigger kinds are the ones the owner actually uses, cross-checked against
 * the public n8n template library (`.references/2026-09-08-n8n-node-usage.md`).
 * The share of templates using each is noted so the list stays evidence-led:
 *
 *   cron        29.9%      webhook      18.8%      manual       20.3%
 *   telegram     6.3%      email         3.7%      drive-file    2.3%
 *   sheet-row    2.1%      whatsapp      1.2%      local-file    0.1%
 *
 * `local-file` is the one exception to following the library: 12 templates of
 * 12,224, because it only works self-hosted. The owner self-hosts and named it,
 * so it is justified by stated need rather than by a count.
 */

import type { NodeId } from './schema.ts';

/** Seconds between polls for the sources that have no push channel. */
export type PollSeconds = number;

export type TriggerSpec =
  | { readonly kind: 'cron'; readonly schedule: string; readonly timezone?: string }
  | { readonly kind: 'webhook'; readonly path: string; readonly method?: 'GET' | 'POST' }
  | {
      readonly kind: 'email';
      readonly account: string;
      /** Provider-native query, e.g. a raw Gmail search string. */
      readonly query: string;
      readonly pollSeconds: PollSeconds;
    }
  | { readonly kind: 'telegram'; readonly account: string; readonly match?: string }
  | { readonly kind: 'whatsapp'; readonly account: string; readonly match?: string }
  | {
      readonly kind: 'sheet-row';
      readonly credential: string;
      readonly spreadsheetId: string;
      readonly sheet: string;
      readonly pollSeconds: PollSeconds;
    }
  | {
      readonly kind: 'drive-file';
      readonly credential: string;
      readonly folderId: string;
      readonly pollSeconds: PollSeconds;
    }
  | { readonly kind: 'local-file'; readonly path: string; readonly glob?: string }
  | { readonly kind: 'manual' };

export type TriggerKind = TriggerSpec['kind'];

export const TRIGGER_KINDS = [
  'cron',
  'webhook',
  'email',
  'telegram',
  'whatsapp',
  'sheet-row',
  'drive-file',
  'local-file',
  'manual',
] as const satisfies readonly TriggerKind[];

/**
 * Compile-time exhaustiveness. `satisfies` alone only proves every listed kind
 * EXISTS; this proves none is MISSING. Add a member to `TriggerSpec` without
 * adding it here and `Missing` stops being `never`, which fails the assignment
 * below with the omitted kind named in the error.
 *
 * A second copy of a rule is how the two copies start disagreeing -- this is the
 * drift guard for the one place that copy was unavoidable.
 */
type MissingTriggerKind = Exclude<TriggerKind, (typeof TRIGGER_KINDS)[number]>;
const _triggerKindsAreExhaustive: MissingTriggerKind extends never ? true : never = true;
void _triggerKindsAreExhaustive;

/**
 * What actually arrived. `id` is the deduplication root -- a message id, a row
 * key, a file hash, a cron tick. `capabilities.ts` already refuses a captured
 * write without a trigger-derived key, and this is where that key comes from.
 */
export interface TriggerEvent {
  readonly id: string;
  /** ISO-8601. */
  readonly at: string;
  readonly payload: unknown;
}

export interface Ctx {
  readonly runId: string;
  readonly event: TriggerEvent;
  /** Outputs of upstream nodes, keyed by node id. */
  readonly inputs: Readonly<Record<NodeId, unknown>>;
  /**
   * `${automationId}|${event.id}|${stepId}` -- derived from the trigger identity,
   * never from the run, so a retry cannot write twice.
   */
  key(stepId: string): string;
  /**
   * THIS NODE'S OWN `config`, which in the split form is data the CANVAS owns.
   *
   * Without it a body could not read the settings sitting on the node it is the
   * body of, so anything a person should be able to edit -- an account, a query,
   * a cap -- had to be a literal in `bodies.ts` as well as (or instead of) in
   * `graph.json`. Both outcomes are bad in the way this rail names: two copies of
   * one fact that a canvas edit makes disagree, or a graph whose configuration is
   * unreachable from the code it configures.
   *
   * Empty when the node declares none. NEVER a place to look up another node's
   * settings -- a body reads its own, and takes everything else off `inputs`.
   */
  readonly config: Readonly<Record<string, unknown>>;
  /**
   * Aborted when the run is stopped. A body that supervises anything long-lived
   * MUST honour it.
   *
   * Required rather than optional, and never absent: a run with no controller
   * gets a signal that simply never aborts. An optional field would make every
   * body branch on its presence, and the branch that forgets is the one that
   * hangs -- a step driving an hours-long external process is exactly where a
   * missed cancellation costs the operator a working day, and the host has the
   * scar to prove it.
   */
  readonly signal: AbortSignal;
  /**
   * Outputs of EVERY completed ancestor of this node in the current scope, not
   * just the direct parents `inputs` holds. Ancestry follows `main` and `error`
   * edges and ignores a loop's back edges.
   *
   * Only nodes that actually produced an output this run appear: a node on an
   * untaken branch port is absent, and inside a loop body only THIS iteration's
   * outputs are present (the executor clears the previous iteration's at the top
   * of each pass), so a body can never read a stale value. The loop node's own
   * entry is the current item.
   *
   * Scope is the graph being executed: inside a subgraph it covers the
   * subgraph's own nodes only, and the outer graph sees the subgraph node's
   * terminal output under the subgraph's id.
   *
   * Required for the reason `signal` is: an optional field makes every reader
   * branch on its presence.
   */
  readonly upstream: Readonly<Record<NodeId, unknown>>;
  /**
   * For a node inside a loop body: that loop's id and the item this iteration is
   * processing. Null everywhere else, including on the loop node itself.
   */
  readonly loop: { readonly id: NodeId; readonly item: unknown } | null;
}

export type StepBody = (ctx: Ctx) => Promise<unknown>;

/** A port number, or a boolean where `true` is port 0 and `false` port 1. */
export type BranchPort = number | boolean;

/**
 * What a branch body returns. The bare form picks a port and the node's recorded
 * output stays the pass-through of its input (an If forwards its items; the
 * decision is the port). The object form ALSO supplies the output, so a branch
 * that learned something while deciding (`decide`: the choice and its reason)
 * can hand it to its successors. Both keys are required in the object form: a
 * `{ port }` with no `output` is most likely a typo for the bare form, and
 * guessing which was meant is how a branch records nothing without saying so.
 */
export type BranchResult = BranchPort | { readonly port: BranchPort; readonly output: unknown };

/**
 * Which output port to emit on. `true` maps to port 0 and `false` to port 1,
 * matching n8n's If node, so a condition reads naturally.
 */
export type BranchBody = (ctx: Ctx) => Promise<BranchResult>;

/** Yields one value per iteration; the loop's `done` port fires when it ends. */
export type LoopBody = (ctx: Ctx) => AsyncIterable<unknown>;

export type Body = StepBody | BranchBody | LoopBody;

/** True when a branch result carries its own `output` (the object form). */
export function branchSuppliesOutput(result: BranchResult): result is { readonly port: BranchPort; readonly output: unknown } {
  return typeof result === 'object' && result !== null;
}

export function portOf(result: BranchResult): number {
  if (branchSuppliesOutput(result)) {
    const keys = Object.keys(result);
    const extra = keys.filter((k) => k !== 'port' && k !== 'output');
    if (extra.length > 0) throw new Error(`branch returned an object with unexpected key(s) ${extra.join(', ')}; expected { port, output }`);
    if (!Object.hasOwn(result, 'port')) throw new Error('branch returned an object with no port; expected { port, output }');
    if (!Object.hasOwn(result, 'output')) throw new Error('branch returned { port } with no output; return the bare port, or { port, output }');
    return portOf(result.port);
  }
  if (typeof result === 'boolean') return result ? 0 : 1;
  if (typeof result !== 'number' || !Number.isInteger(result) || result < 0) {
    throw new Error(`branch returned ${String(result)}; expected a boolean or a non-negative integer`);
  }
  return result;
}
