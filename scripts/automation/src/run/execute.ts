/**
 * The executor. Walks a declared graph and calls its bodies.
 *
 * Written against the same evidence as the schema. Three rules here exist because
 * a real workflow in `n8n workflow export (not shipped)` needs them, and one exists because
 * a real workflow is BROKEN in a way this must reproduce:
 *
 *   - Ports are per-edge, not per-node. 18 of the corpus's 205 edges leave their
 *     source on a port above 0, so a branch activates a SUBSET of its outbound
 *     edges and everything reachable only through the others is skipped.
 *   - `error` is a separate edge kind. 6 corpus edges are failure routing; a
 *     thrown body follows them if they exist and aborts the run if they do not.
 *   - Fan-in is ordered by input port. chain-thinker's Merge takes four edges
 *     across two inputs, and losing that order silently reorders the output.
 *   - A node with no inbound edge does NOT run. The most-executed workflow on the
 *     owner's instance has an orphaned Google Drive node; five model calls produce
 *     four documents and save none. Executing it "helpfully" would hide the defect
 *     the whole spike exists to surface.
 *
 * Loops iterate for real (SPEC.md "5. Real loop iteration"). The shape comes from
 * `n8n workflow export (not shipped)` (`Youtube TRENDFinder`), the only
 * genuine loop in the corpus:
 *
 *   loop_over_items1  --main[0]-->  retrieve_data_from_memory1     port 0 = done
 *   loop_over_items1  --main[1]-->  find_video_data1               port 1 = each item
 *   find_video_data1  --main[0]-->  if_longer_than_3_
 *   if_longer_than_3_ --main[0]-->  group_data1 --> save_data_to_memory1
 *   save_data_to_memory1 --main[0]--> loop_over_items1             back edge
 *   if_longer_than_3_ --main[1]-->  loop_over_items1               back edge
 *
 * So an edge back INTO a loop node is the continue signal, not a cycle, and TWO
 * distinct paths can carry it. Anything a single iteration cannot execute
 * correctly is REFUSED by name rather than run once: a quiet single pass is the
 * defect this replaced, and it is worse than a stopped run.
 *
 * Deliberately NOT here (see SPEC.md "Deliberately deferred"): durable execution,
 * live capability calls.
 */

import type { Body, BranchBody, Ctx, LoopBody, StepBody, TriggerEvent } from '../graph/contracts.ts';
import { branchSuppliesOutput, portOf } from '../graph/contracts.ts';
import type { Workflow } from '../graph/authoring.ts';
import type { Edge, Graph, GraphNode, NodeId, NodeKind } from '../graph/schema.ts';
import { validateGraph } from '../graph/schema.ts';
import { RunControlError, type RunController } from './controller.ts';
import {
  loadOrCreateRunRecord,
  nodeKey,
  nodeRecord,
  saveRunRecord,
  settleNode,
  transitionNode,
  transitionRun,
  type RunRecord,
} from './run-record.ts';
import { runInNode } from './node-context.ts';
import {
  edgeRunKey,
  loadOrCreateNodeOutputs,
  recordNodeOutput,
  writeNodeOutputs,
  type NodeOutputs,
} from './node-outputs.ts';

/**
 * Bodies by node id. Partial because a generated wiring file has NONE -- codegen
 * keeps the graph and destroys the code, measured at five bodies in and zero out
 * (`test/roundtrip.test.ts`). Such a file must still run, as a chain of no-ops.
 */
export type Bodies = Partial<Record<NodeId, Body>>;

/**
 * A node failed with nowhere to route the failure, so the run stops.
 *
 * Typed, and carrying the node, because a subgraph has to tell two different
 * events apart before deciding whether to spend a retry -- see `runSubgraph`.
 */
export class NodeFailure extends Error {
  readonly nodeId: NodeId;
  constructor(nodeId: NodeId, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'NodeFailure';
    this.nodeId = nodeId;
  }
}

/**
 * How a node settled.
 *
 * `skipped` and `blocked` were ONE word until 2026-09-09, and collapsing them
 * cost a real capability. They are different in kind:
 *
 *   - `skipped` is a DECISION. An operator skipped this node through the
 *     controller. A retry must not quietly undo that, so the run record makes it
 *     terminal.
 *   - `blocked` is a CIRCUMSTANCE. Nothing reached the node: its upstream failed,
 *     or a branch chose the other port. It never had a turn, so a retry may give
 *     it one, and the record lets it move again.
 *
 * The host has the same split, narrower: `upstream_failed` against `skipped`
 * (`workflow-fsm.js:19-23`), where its own comment on the former reads "Allows
 * reset for resume after upstream dependency recovers". `blocked` is the wider
 * word because this executor also reaches it by an untaken branch port, which
 * the host has no equivalent of.
 */
export type NodeOutcome = 'ok' | 'failed' | 'skipped' | 'blocked';

export interface RunResult {
  readonly runId: string;
  /** What each node emitted. A failed node's output is the Error it threw. */
  readonly outputs: Readonly<Record<NodeId, unknown>>;
  /** A node inside a loop body settles once per iteration; this holds the LAST. */
  readonly outcomes: Readonly<Record<NodeId, NodeOutcome>>;
  /**
   * Settle order, with one entry per execution -- so a body node inside a loop
   * over three items appears three times. The claim "the same calls in the same
   * order" is checked against this, and so is "the body ran once per item".
   */
  readonly executed: readonly NodeId[];
  /** `wait` nodes reached. v1 resolves them immediately; durable sleep is deferred. */
  readonly waited: readonly NodeId[];
  /** Message per node whose failure was routed to an error edge instead of aborting. */
  readonly routedFailures: Readonly<Record<NodeId, string>>;
  /**
   * One result per `subgraph` node that ran, holding its LAST attempt.
   *
   * Nested rather than flattened into `outcomes` with a namespaced id, because a
   * separator would have to be a character no node id can contain, and n8n node
   * names contain very nearly anything. Nesting the result mirrors the graph.
   */
  readonly subruns: Readonly<Record<NodeId, RunResult>>;
  /** How many times each `subgraph` ran. 1 unless its retry budget was spent. */
  readonly attempts: Readonly<Record<NodeId, number>>;
}

/** A `subgraph` node's scoped policy, read from `config`. */
export interface SubgraphPolicy {
  /** Additional attempts after the first. The host's `gate.maxRetries`. */
  readonly retry?: { readonly max: number };
  /** Concurrency cap inside this subgraph only. The host's `maxParallelBranches`. */
  readonly concurrency?: number;
}

export interface ExecuteOptions {
  /** Called as each node settles, so a caller can stream progress without polling. */
  readonly onSettle?: (id: NodeId, outcome: NodeOutcome) => void;
  /**
   * A CAP on how many ready nodes run at once. Unlimited by default.
   *
   * A declared fan-out is an instruction to go wide, so the executor goes wide:
   * chain-thinker's Write Lecture feeds Review and SummaryBp, and those two
   * should run together. Queueing is the backend's job -- llama-swap already
   * serialises what a model cannot take in parallel, and the owner runs several
   * model servers. Throttling here would only duplicate that, badly, from the
   * one place with the least information about it.
   *
   * Set it to bound something the backend does NOT manage: an API's rate limit,
   * or a step whose side effects must not overlap. `1` gives strict declaration
   * order.
   *
   * Results do not depend on this value -- `test/execute.test.ts` asserts the
   * same workflow yields identical outputs capped and uncapped. Only `executed`
   * order and wall time change.
   */
  readonly concurrency?: number;
  /**
   * The live control plane: stop the run, or pause / skip one node.
   *
   * Optional because a plain run needs none. When absent the executor supplies a
   * signal that never aborts, so `Ctx.signal` is always a real `AbortSignal` and
   * no body has to branch on its presence.
   */
  readonly controller?: RunController;
  /**
   * Directory for the durable run record. Given one, the executor loads or
   * creates `<dir>/run-record.json` and writes every node transition to it.
   *
   * Absent by default: an in-memory run needs no file, and every existing test
   * is one. Durability is a property you ask for, not one that appears because a
   * default path existed.
   */
  readonly recordDir?: string;
}

/** Configuration and annotation. Neither has a body and neither is ever reached by data. */
const NEVER_EXECUTES: ReadonlySet<NodeKind> = new Set<NodeKind>(['attachment', 'note']);

/**
 * n8n's `splitInBatches` port numbering, read off the corpus rather than assumed:
 * output 0 goes to `retrieve_data_from_memory1` (which reads the accumulation and
 * is reached once), output 1 goes to `find_video_data1` (the per-item work).
 */
/**
 * The signal a run with no controller hands its bodies. Never aborts, so
 * `Ctx.signal` is always real and no body needs a presence check.
 */
const NEVER_ABORTS: AbortSignal = new AbortController().signal;

/**
 * Wait `ms`, or throw the signal's reason the moment it aborts -- a stop must not
 * sit out a 60-second retry pause. The timer is always cleared, so a stopped run
 * leaves nothing pending to hold the process open.
 */
function sleepUnlessStopped(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason);
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

const LOOP_DONE_PORT = 0;
const LOOP_EACH_PORT = 1;

type EdgeState = 'pending' | 'fired' | 'dead';

/**
 * One loop's iteration plan, as edge indices into `flowEdges(graph)`.
 *
 * Indices rather than edges because the executor's edge STATE is a parallel array;
 * both sides derive their array from `flowEdges`, which is why that helper exists
 * instead of two copies of the same filter.
 */
export interface LoopPlan {
  readonly id: NodeId;
  /** Body nodes in graph declaration order, so a wave runs them deterministically. */
  readonly body: readonly NodeId[];
  /** `loop --main[1]--> body`. Fired at the top of every iteration. */
  readonly entryEdges: readonly number[];
  /** Every flow edge leaving a body node. Reset to pending at the top of every iteration. */
  readonly resetEdges: readonly number[];
  /** `body --> loop`. Whichever of these fired is what that iteration returned. */
  readonly backEdges: readonly number[];
}

/**
 * Edges that order execution. `main` carries data and `error` carries failure;
 * attachment edges do neither -- an attachment is configuration bound to a consumer.
 */
function flowEdges(graph: Graph): Edge[] {
  return graph.edges.filter((e) => e.kind === 'main' || e.kind === 'error');
}

/**
 * Every node's ANCESTORS over flow edges, a loop's back edges excluded (they are
 * the only cycle `planLoops` admits, so the walk terminates).
 *
 * One rule, two readers: the executor builds `Ctx.upstream` from it, and the host
 * loader refuses a `{{ node }}` reference to a node that is not an ancestor of
 * the node holding it. A second, slightly different ancestor rule in the loader
 * would accept references the executor then cannot satisfy.
 */
function ancestorMap(
  graph: Graph,
  flow: readonly Edge[],
  inbound: Map<NodeId, number[]>,
  backEdges: ReadonlySet<number>,
): Map<NodeId, NodeId[]> {
  const ancestors = new Map<NodeId, NodeId[]>();
  for (const node of graph.nodes) {
    const found = new Set<NodeId>();
    const queue = [node.id];
    while (queue.length > 0) {
      for (const i of inbound.get(queue.pop()!) ?? []) {
        if (backEdges.has(i)) continue;
        const from = flow[i]!.from;
        if (found.has(from)) continue;
        found.add(from);
        queue.push(from);
      }
    }
    ancestors.set(node.id, [...found]);
  }
  return ancestors;
}

/**
 * The ancestors of every node in `graph` WITHOUT running it, and the loop each
 * node sits in. Refuses a malformed loop the way `planLoops` does.
 */
export function graphAncestry(
  automationId: string,
  graph: Graph,
): { ancestors: Map<NodeId, NodeId[]>; loopOf: Map<NodeId, NodeId> } {
  const flow = flowEdges(graph);
  const inbound = index(flow, (e) => e.to);
  const loops = planLoops(automationId, graph);
  const backEdges = new Set<number>();
  const loopOf = new Map<NodeId, NodeId>();
  for (const plan of loops.values()) {
    for (const i of plan.backEdges) backEdges.add(i);
    for (const id of plan.body) loopOf.set(id, plan.id);
  }
  return { ancestors: ancestorMap(graph, flow, inbound, backEdges), loopOf };
}

/**
 * Works out each loop's body subtree, and REFUSES any shape an iteration cannot
 * execute correctly. Exported so a caller can plan a graph without running it.
 *
 * A body is the forward closure of the loop's port-1 edges, stopping at the loop
 * itself. Four refusals, each naming the offending nodes:
 *
 *   1. a nested loop -- the inner loop's own back edges cannot be attributed;
 *   2. a body node fed from outside the body -- an iteration can supply only the
 *      loop's item, so the outside input would run once and be reused silently;
 *   3. a body node with no path back to the loop -- nothing would signal the next
 *      iteration, so the item count would be wrong;
 *   4. a node in two loops' bodies -- it belongs to neither iteration.
 *
 * A branch inside the body whose ports BOTH lead back to the loop is explicitly
 * NOT refused, even though SPEC.md lists it: that is precisely the corpus shape
 * (`if_longer_than_3_` returns directly on port 1 and via group/save on port 0),
 * and a branch fires one port per iteration, so exactly one path returns.
 */
export function planLoops(automationId: string, graph: Graph): Map<NodeId, LoopPlan> {
  const flow = flowEdges(graph);
  const outbound = index(flow, (e) => e.from);
  const inbound = index(flow, (e) => e.to);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));

  const plans = new Map<NodeId, LoopPlan>();
  const owner = new Map<NodeId, NodeId>();

  for (const node of graph.nodes) {
    if (node.kind !== 'loop') continue;

    const entryEdges = (outbound.get(node.id) ?? []).filter(
      (i) => flow[i]!.kind === 'main' && flow[i]!.port === LOOP_EACH_PORT,
    );

    const body = new Set<NodeId>();
    const queue = entryEdges.map((i) => flow[i]!.to);
    while (queue.length > 0) {
      const id = queue.pop()!;
      if (id === node.id || body.has(id)) continue;
      body.add(id);
      for (const i of outbound.get(id) ?? []) queue.push(flow[i]!.to);
    }

    const nested = [...body].filter((id) => byId.get(id)?.kind === 'loop');
    if (nested.length > 0) {
      throw refusal(
        automationId,
        `nested loop: ${quote(nested)} lie(s) inside the body of loop "${node.id}". ` +
          'Iterating a nested loop is not implemented; refusing rather than running the inner loop once.',
      );
    }

    const fedFromOutside: string[] = [];
    for (const id of body) {
      for (const i of inbound.get(id) ?? []) {
        const from = flow[i]!.from;
        const isEntry = from === node.id && flow[i]!.port === LOOP_EACH_PORT;
        if (!isEntry && !body.has(from)) fedFromOutside.push(`"${id}" from "${from}"`);
      }
    }
    if (fedFromOutside.length > 0) {
      throw refusal(
        automationId,
        `loop "${node.id}" has a body node fed from outside the body (${fedFromOutside.join(', ')}). ` +
          'An iteration can only supply the loop item, so that input would run once and be reused silently.',
      );
    }

    // Reverse walk from the loop, staying inside the body: whatever it does not
    // reach cannot signal a continue.
    const returns = new Set<NodeId>();
    const back = [node.id];
    while (back.length > 0) {
      const to = back.pop()!;
      for (const i of inbound.get(to) ?? []) {
        const from = flow[i]!.from;
        if (!body.has(from) || returns.has(from)) continue;
        returns.add(from);
        back.push(from);
      }
    }
    const stranded = [...body].filter((id) => !returns.has(id));
    if (stranded.length > 0) {
      throw refusal(
        automationId,
        `loop "${node.id}" has a body that never returns to it: ${quote(stranded)}. ` +
          'Nothing would signal the next iteration; refusing rather than running the loop once.',
      );
    }

    const shared = [...body].filter((id) => owner.has(id));
    if (shared.length > 0) {
      throw refusal(
        automationId,
        `${quote(shared)} lie(s) in the body of both loop "${owner.get(shared[0]!)}" and loop "${node.id}".`,
      );
    }
    for (const id of body) owner.set(id, node.id);

    plans.set(node.id, {
      id: node.id,
      body: graph.nodes.filter((n) => body.has(n.id)).map((n) => n.id),
      entryEdges,
      resetEdges: flow.map((_, i) => i).filter((i) => body.has(flow[i]!.from)),
      backEdges: flow.map((_, i) => i).filter((i) => flow[i]!.to === node.id && body.has(flow[i]!.from)),
    });
  }

  return plans;
}

export async function execute(
  workflow: Workflow,
  bodies: Bodies,
  event: TriggerEvent,
  runId: string,
  options: ExecuteOptions = {},
): Promise<RunResult> {
  // The record spans the WHOLE run, nesting included: `nodeKeys` recurses, so
  // one file holds every node at every depth. Opened here rather than inside
  // `runGraph`, which is called once per scope and would make one file per
  // subgraph.
  const record = options.recordDir
    ? loadOrCreateRunRecord(options.recordDir, runId, workflow.id, workflow.graph)
    : undefined;
  const recordDir = options.recordDir;
  // WHAT EACH NODE EMITTED, beside the record and on the same terms: asked for
  // by `recordDir`, one file for the whole run including its nesting. See
  // `node-outputs.ts` for why it is a separate file.
  const outputsLog = record && recordDir ? loadOrCreateNodeOutputs(recordDir, runId) : undefined;

  if (record && recordDir) {
    transitionRun(record, 'running');
    saveRunRecord(recordDir, record);
  }

  try {
    const result = await runGraph({
      automationId: workflow.id,
      graph: workflow.graph,
      bodies,
      declaredBodies: new Map(workflow.decls.map((d) => [d.id, d.body])),
      event,
      runId,
      concurrency: Math.max(1, Math.floor(options.concurrency ?? Number.POSITIVE_INFINITY)),
      ...(options.onSettle ? { onSettle: options.onSettle } : {}),
      ...(options.controller ? { controller: options.controller } : {}),
      keyPrefix: '',
      triggerOutput: event.payload,
      ...(record && recordDir && outputsLog ? { record, recordDir, outputsLog } : {}),
    });
    if (record && recordDir) {
      transitionRun(record, 'complete');
      saveRunRecord(recordDir, record);
    }
    return result;
  } catch (cause) {
    // `halted` is an operator stop; `failed` is everything else. The host draws
    // the same line -- `state.status = 'halted'` on a stop command, `'failed'` on
    // a fault -- and collapsing them would lose whether anyone chose this.
    if (record && recordDir) {
      transitionRun(record, cause instanceof RunControlError ? 'halted' : 'failed');
      saveRunRecord(recordDir, record);
    }
    throw cause;
  }
}

/**
 * One graph's execution. The whole graph at the top, and ONE `subgraph` node's
 * nested graph on each recursive call.
 *
 * Recursion rather than flattening, because a subgraph exists precisely to SCOPE
 * two things -- its retry budget and its concurrency cap -- and a flattened graph
 * has nowhere to attach either. It also keeps edge state per scope, so a nested
 * node id can never collide with an outer one.
 */
interface Scope {
  readonly automationId: string;
  readonly graph: Graph;
  readonly bodies: Bodies;
  readonly declaredBodies: Map<NodeId, ((ctx: Record<string, unknown>) => Promise<unknown>) | undefined>;
  readonly event: TriggerEvent;
  readonly runId: string;
  readonly concurrency: number;
  readonly onSettle?: (id: NodeId, outcome: NodeOutcome) => void;
  /**
   * What this scope's trigger emits. The outer graph's trigger emits the event
   * payload; a nested graph's entry trigger emits whatever reached the subgraph
   * node, which is how a phase receives its upstream phases' results.
   */
  readonly triggerOutput: unknown;
  /** Shared with every nested scope, so a skip or a stop reaches inside a subgraph. */
  readonly controller?: RunController;
  /**
   * This scope's position in the run, `''` at the top and `phase-1` inside that
   * subgraph. It exists because the control plane addresses ONE node: without a
   * prefix `controller.skip('gate-1')` would skip a node of that id in every
   * phase at once. The key format is `run-record.ts#nodeKey`, imported rather
   * than rebuilt, so the record and the executor cannot drift apart on it.
   */
  readonly keyPrefix: string;
  /** Shared by every scope, so one file holds the whole run including its nesting. */
  readonly record?: RunRecord;
  readonly recordDir?: string;
  /** What each node emitted. Present exactly when `record` is. */
  readonly outputsLog?: NodeOutputs;
}

async function runGraph(scope: Scope): Promise<RunResult> {
  const { automationId, graph, bodies, declaredBodies, event, runId, onSettle, triggerOutput, controller } = scope;
  const keyPrefix = scope.keyPrefix;
  const { record, recordDir, outputsLog } = scope;
  const concurrency = scope.concurrency;

  const problems = validateGraph(graph);
  if (problems.length > 0) {
    throw new Error(
      `automation "${automationId}" is not well formed:\n  ${problems.join('\n  ')}`,
    );
  }

  const flow = flowEdges(graph);
  const inbound = index(flow, (e) => e.to);
  const outbound = index(flow, (e) => e.from);

  const loops = planLoops(automationId, graph);
  const loopOf = new Map<NodeId, LoopPlan>();
  const backEdges = new Set<number>();
  for (const plan of loops.values()) {
    for (const id of plan.body) loopOf.set(id, plan);
    for (const i of plan.backEdges) backEdges.add(i);
  }
  refuseCycles(automationId, graph, flow, outbound, backEdges);

  // `Ctx.upstream`: built once per scope; a node's ancestors never change, only
  // which of them have run.
  const ancestorsOf = ancestorMap(graph, flow, inbound, backEdges);

  const state: EdgeState[] = flow.map(() => 'pending');
  const outputs: Record<NodeId, unknown> = {};
  const outcomes: Record<NodeId, NodeOutcome> = {};
  const executed: NodeId[] = [];
  const waited: NodeId[] = [];
  const routedFailures: Record<NodeId, string> = {};
  const subruns: Record<NodeId, RunResult> = {};
  const attempts: Record<NodeId, number> = {};

  // Body nodes are scheduled by their loop, once per item, never by the outer wave.
  const outer = graph.nodes.filter((n) => !NEVER_EXECUTES.has(n.kind) && !loopOf.has(n.id));
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));

  const key = (stepId: string) => `${automationId}|${event.id}|${stepId}`;

  /**
   * A loop's back edges are its continue signal, and they are still `pending`
   * when the loop node itself becomes ready. Excluding them here is what stops
   * the scheduler waiting forever for the iteration it has not started yet.
   */
  const inboundOf = (id: NodeId) => (inbound.get(id) ?? []).filter((i) => !backEdges.has(i));

  const settle = (id: NodeId, outcome: NodeOutcome) => {
    outcomes[id] = outcome;
    if (outcome !== 'skipped' && outcome !== 'blocked') executed.push(id);
    if (record && recordDir) {
      settleNode(record, nodeKey(keyPrefix, id), outcome);
      saveRunRecord(recordDir, record);
    }
    if (outputsLog && recordDir) {
      // `outputs[id]` is already set on both paths that carry a value: the body's
      // return for `ok`, the routed Error for `failed`.
      const carries = outcome === 'ok' || outcome === 'failed';
      recordNodeOutput(recordDir, outputsLog, nodeKey(keyPrefix, id), outcome, carries ? { output: outputs[id] } : undefined);
    }
    onSettle?.(id, outcome);
  };

  const setOutbound = (id: NodeId, fired: (edge: Edge) => boolean) => {
    for (const i of outbound.get(id) ?? []) {
      state[i] = fired(flow[i]!) ? 'fired' : 'dead';
    }
    // Persist the decision. `settle` runs BEFORE this, so its write cannot carry
    // it; this is the second atomic write of the node's ending. Only the executor
    // knows which port a branch chose, so it is the only honest recorder.
    if (outputsLog && recordDir && (outbound.get(id)?.length ?? 0) > 0) {
      const edges = (outputsLog.edges ??= {});
      for (const i of outbound.get(id) ?? []) edges[edgeRunKey(keyPrefix, flow[i]!)] = state[i] as 'fired' | 'dead';
      writeNodeOutputs(recordDir, outputsLog);
    }
  };

  /**
   * One iteration per yielded item, each a full drain of the body subtree.
   *
   * `outputs[loop]` is the CURRENT ITEM while the body runs and the accumulation
   * afterwards, mirroring n8n: port 1 carries the item, port 0 the collected set.
   */
  const runLoop = async (node: GraphNode, plan: LoopPlan, ctx: Ctx): Promise<unknown> => {
    // Nothing hangs off the each-item port, so there is nothing to iterate. Not
    // even pulling the first item: consuming an iterable no node can process
    // would do hidden work and still report zero passes.
    if (plan.body.length === 0) return [];

    const body = bodies[node.id] ?? asRuntimeBody(declaredBodies.get(node.id));
    if (!body) {
      throw new Error(
        `loop "${node.id}" drives ${plan.body.length} node(s) but has no body to yield items`,
      );
    }
    const items = (body as LoopBody)(ctx) as AsyncIterable<unknown>;
    if (!items || typeof (items as AsyncIterable<unknown>)[Symbol.asyncIterator] !== 'function') {
      throw new Error(
        `loop "${node.id}" body must return an AsyncIterable (an async generator); got ${typeOf(items)}`,
      );
    }

    const bodyNodes = plan.body.map((id) => byId.get(id)!);
    const results: unknown[] = [];
    for await (const item of items) {
      for (const i of plan.resetEdges) state[i] = 'pending';
      for (const i of plan.entryEdges) state[i] = 'fired';
      // A body node a branch skips this pass keeps no output from the last one,
      // or `Ctx.upstream` would hand it to a downstream node as if it were fresh.
      for (const id of plan.body) delete outputs[id];
      outputs[node.id] = item;

      await drain(bodyNodes, new Set(plan.body));

      const returned = plan.backEdges.filter((i) => state[i] === 'fired');
      if (returned.length === 0) {
        // Statically every body node reaches the loop, but a branch can pick a
        // port with no edges at run time. Under-counting the items is exactly
        // the silence this increment removes.
        throw new Error(
          `loop "${node.id}" finished an iteration without returning to the loop, ` +
            'so the remaining items would be dropped',
        );
      }
      results.push(returned.length === 1 ? outputs[flow[returned[0]!]!.from] : fanIn(returned, flow, outputs));
    }
    return results;
  };

  /**
   * A subgraph runs its nested graph, in its own scope, up to `retry.max + 1`
   * times.
   *
   * Retry is whole-scope: a failed attempt re-runs the nested graph from its
   * entry. Measured against `gate-evaluator.js#handleGateFailure:518-526`, that
   * is EXACTLY the host on its normal path and differs on one branch of it:
   *
   *   - The host resets every branch that is not `complete` or `skipped`. When
   *     all of them finished -- the ordinary case, since the gate only runs once
   *     the phase's branches are done -- that set is EMPTY and the fallback
   *     resets all of them. Whole-scope retry is then identical.
   *   - When some branch failed or was skipped, the host leaves the branches
   *     that PASSED alone: they stay complete, get no remediation, and do not
   *     re-run. This executor re-runs them. **Known divergence**, to be settled
   *     at the `INTEGRATION-PLAN.md` stage 4 equivalence gate; closing it needs
   *     per-node completion carried across attempts, which the run record holds.
   *
   * Two things that deliberately do NOT live here, because putting them here
   * would be the wrong seam:
   *
   *   - **A retry is not a re-run of the same inputs.** Before re-running, the
   *     host APPENDS to the branch's input -- a `### US-GATE-n` story in the PRD
   *     for `prd`/`gan`, `steering.md` for `goal`, `guardrails.md` for `evolve`
   *     (`gate-evaluator.js:418-427`). Without it ralph sees every story ticked,
   *     prints "nothing to do", exits 0, and the gate re-scores identical bytes
   *     until the budget is gone -- a defect the host actually shipped. That
   *     write belongs to the gate BODY, which is the node that knows the verdict.
   *   - **Backoff.** A gate retry in the host fires immediately with no delay.
   *     The exponential backoff (`5000 * 2^restarts` plus up to 50% jitter, max
   *     3 restarts, no cap on the delay -- `workflow-orchestrator.js#awaitBranches:197-203`)
   *     belongs to a BRANCH restart, which is a different counter with a
   *     different owner. Folding both into one policy here would silently give
   *     gate retries a delay the host does not have.
   */
  const runSubgraph = async (node: GraphNode, fired: readonly number[]): Promise<unknown> => {
    // `validateGraph` has already refused a subgraph without one; this narrows
    // the type and states the invariant at the point that depends on it.
    const nested = node.graph;
    if (!nested) throw new Error(`subgraph "${node.id}" has no nested graph`);
    if (bodies[node.id] ?? declaredBodies.get(node.id)) {
      throw new Error(
        `subgraph "${node.id}" has both a nested graph and a body; which one runs would be ambiguous`,
      );
    }

    const policy = subgraphPolicy(node);
    const budget = policy.retry?.max ?? 0;
    // A subgraph's entry trigger emits what reached the subgraph node, so a
    // phase sees its upstream phases' results.
    const entry = passThrough(node, fired, flow, outputs, triggerOutput);

    // Which nested nodes END the subgraph. Only their failure is a REJECTION of
    // the work, and only a rejection may spend the retry budget.
    const terminal = new Set(
      nested.nodes
        .filter((n) => !NEVER_EXECUTES.has(n.kind))
        .map((n) => n.id)
        .filter((id) => !flowEdges(nested).some((e) => e.from === id)),
    );

    let lastFailure: unknown;
    for (let attempt = 0; attempt <= budget; attempt++) {
      attempts[node.id] = attempt + 1;
      // `transitionNode` deliberately never writes `attempts` -- the host owns
      // that counter outside its FSM too. This is the one place that knows how
      // many times a scope has been tried, so it is the one place that writes it.
      if (record && recordDir) {
        nodeRecord(record, nodeKey(keyPrefix, node.id)).attempts = attempt + 1;
        saveRunRecord(recordDir, record);
      }
      try {
        const result = await runGraph({
          automationId: `${automationId}/${node.id}`,
          graph: nested,
          bodies,
          declaredBodies,
          event,
          runId,
          concurrency: policy.concurrency ?? concurrency,
          ...(onSettle ? { onSettle } : {}),
          ...(controller ? { controller } : {}),
          keyPrefix: nodeKey(keyPrefix, node.id),
          triggerOutput: entry,
          ...(record && recordDir && outputsLog ? { record, recordDir, outputsLog } : {}),
        });
        subruns[node.id] = result;
        return terminalOutput(nested, result);
      } catch (cause) {
        // An operator stopped the run. Retrying would burn the budget against a
        // controller that refuses every command, and would bury the real reason
        // under "failed after N attempts".
        if (cause instanceof RunControlError) throw cause;

        // A node that is NOT terminal failed -- in a compiled phase, a branch
        // rather than the gate. The host does the same and it is the whole point
        // of the distinction: `workflow-orchestrator.js#executePhase:394-401` breaks the phase
        // with `stoppedBy = 'branch_failed'` BEFORE the gate runs, so a broken
        // branch never spends a gate retry. Re-running the work because the work
        // itself failed would loop on the same fault.
        if (cause instanceof NodeFailure && !terminal.has(cause.nodeId)) {
          throw new NodeFailure(
            cause.nodeId,
            `subgraph "${node.id}" stopped: ${cause.message}. ` +
              'That node does not end the subgraph, so this is the work failing rather than ' +
              'a rejection of it, and no retry is spent.',
            { cause },
          );
        }

        lastFailure = cause;
      }
    }

    const message = lastFailure instanceof Error ? lastFailure.message : String(lastFailure);
    throw new Error(
      `subgraph "${node.id}" failed after ${budget + 1} attempt(s): ${message}`,
      { cause: lastFailure },
    );
  };

  const runNode = async (node: GraphNode): Promise<void> => {
    const inEdges = inboundOf(node.id);
    const fired = inEdges.filter((i) => state[i] === 'fired');

    // A trigger starts the run; anything else needs something to have reached it.
    const runs = node.kind === 'trigger' ? inEdges.length === 0 : fired.length > 0;
    if (!runs) {
      // BLOCKED, not skipped: nothing reached this node. Nobody decided it should
      // not run, so a retry may still give it a turn.
      settle(node.id, 'blocked');
      setOutbound(node.id, () => false);
      // A blocked loop's body is unreachable too, and reporting nothing for it
      // would look like the executor forgot those nodes.
      for (const id of loops.get(node.id)?.body ?? []) {
        settle(id, 'blocked');
        setOutbound(id, () => false);
      }
      return;
    }

    /**
     * This node failed. ONE definition, because there are now two ways in: the
     * body threw, or the operator interrupted the node at the control gate
     * below. Both are "this node died"; copying the routing rule into the second
     * one is how the two copies would start disagreeing about error edges.
     */
    const failNode = (cause: unknown): void => {
      const message = cause instanceof Error ? cause.message : String(cause);
      const hasErrorEdge = (outbound.get(node.id) ?? []).some((i) => flow[i]!.kind === 'error');
      if (!hasErrorEdge) {
        // Record the failure BEFORE throwing. This path aborts the run, so no
        // `RunResult` is ever returned and the record is the only account of what
        // happened -- a node left `running` on disk would be indistinguishable
        // from one killed mid-body, and a later retry would hit
        // `running -> running` and refuse. Not `settle()`: nothing settled in the
        // executor's own sense, so `executed` and `onSettle` stay out of it.
        if (record && recordDir) {
          transitionNode(record, nodeKey(keyPrefix, node.id), 'failed');
          saveRunRecord(recordDir, record);
        }
        // THE ERROR TOO, for the same reason and on this path specifically: it
        // never reaches `settle`, and the run that aborted is the one whose data
        // somebody opens the canvas to look at.
        if (outputsLog && recordDir) {
          recordNodeOutput(recordDir, outputsLog, nodeKey(keyPrefix, node.id), 'failed', { output: cause });
        }
        // Fail fast. Swallowing here would report a green run that did nothing.
        throw new NodeFailure(node.id, `node "${node.id}" failed: ${message}`, { cause });
      }
      outputs[node.id] = cause;
      routedFailures[node.id] = message;
      settle(node.id, 'failed');
      setOutbound(node.id, (e) => e.kind === 'error');
    };

    // The control plane, consulted once the graph says this node runs.
    //
    // `settle` is the SINGLE gate on purpose: it resolves when the node is not
    // paused and REJECTS when the node was skipped, INTERRUPTED, or the run
    // stopped. A separate `isSkipped` check beside an `await` is the shape where
    // one caller forgets the check and runs a node the operator skipped.
    //
    // It sits outside the try/catch below because an operator skip is not a node
    // failure: routing it down an `error` edge would report a stop as a fault.
    if (controller) {
      try {
        await controller.settle(nodeKey(keyPrefix, node.id));
      } catch (cause) {
        if (cause instanceof RunControlError && cause.reason === 'skipped') {
          // The operator's decision, and the ONLY place `skipped` is written.
          settle(node.id, 'skipped');
          // WHETHER SUCCESSORS STILL RUN IS THE OPERATOR'S TO SAY. Killing the
          // outbound edges is the default and was once the only option, which is
          // why the host's SKIP_PHASE -- "do not run it, but carry on" -- had no
          // mapping and had to be refused: applying the default to it would
          // strand every later phase. `error` edges never fire either way; a
          // skip is not a failure.
          const carryOn = controller.skipPropagates(nodeKey(keyPrefix, node.id));
          setOutbound(node.id, (e) => carryOn && e.kind !== 'error');
          // Its body was merely never reached, which is a different word.
          for (const id of loops.get(node.id)?.body ?? []) {
            settle(id, 'blocked');
            setOutbound(id, () => false);
          }
          return;
        }
        // AN INTERRUPT AT THE GATE IS STILL A NODE FAILURE, by the same rule the
        // body's catch states below: stopping ONE node is the operator breaking
        // that node on purpose, so the phase reacts as if it had died. Before
        // 2026-09-09 this rethrew, which stopped the whole RUN for a command that
        // named a single branch -- and before the controller released the paused
        // waiter at all, it hung instead. A node interrupted while held never ran
        // its body, but "it failed" is what the host records: `stop_branch`
        // transitions even a PAUSED branch to `failed`
        // (`workflow-commands.js:102`).
        if (cause instanceof RunControlError && cause.reason === 'interrupted') {
          failNode(cause);
          return;
        }
        throw cause;
      }
    }

    // The node is about to do work. Recorded BEFORE the body runs, because a
    // crash mid-body must leave `running` on disk -- that is the difference
    // between "this never started" and "this may have half-happened", and it is
    // the whole reason the record exists.
    if (record && recordDir) {
      transitionNode(record, nodeKey(keyPrefix, node.id), 'running');
      saveRunRecord(recordDir, record);
    }

    if (node.kind === 'wait') waited.push(node.id);

    const ctx: Ctx = {
      runId,
      event,
      inputs: Object.fromEntries(fired.map((i) => [flow[i]!.from, outputs[flow[i]!.from]])),
      key,
      // THE NODE'S OWN CONFIG, so a split automation's settings can live in the
      // `graph.json` a canvas edits instead of being duplicated into `bodies.ts`.
      // Its own only: a body that could read the whole graph would be consulted
      // about wiring, which is the asymmetry the split form rests on.
      config: node.config ?? {},
      // PER NODE, not per run. `controller.signal` says "the run is over";
      // `signalFor` also fires when THIS node is interrupted, which is the only
      // way to tell one hours-long body to stop without stopping every other.
      // The reason travels with it, so a body that rethrows `signal.reason`
      // reports which kind of stop it was.
      signal: controller?.signalFor(nodeKey(keyPrefix, node.id)) ?? NEVER_ABORTS,
      // Own-scope ancestors that produced an output (`hasOwn`: a body may
      // legitimately return undefined). A subgraph's nested nodes run in their
      // own `runGraph`, so they never see the outer scope and vice versa.
      upstream: Object.fromEntries(
        (ancestorsOf.get(node.id) ?? [])
          .filter((id) => Object.hasOwn(outputs, id))
          .map((id) => [id, outputs[id]]),
      ),
      loop: loopOf.has(node.id)
        ? { id: loopOf.get(node.id)!.id, item: outputs[loopOf.get(node.id)!.id] }
        : null,
    };
    const body = bodies[node.id] ?? asRuntimeBody(declaredBodies.get(node.id));

    let output: unknown;
    let chosenPort: number | undefined;

    // RETRY wraps ONLY the body call of a step or branch. A subgraph has its own
    // policy (`SubgraphPolicy`, above) and a loop, merge or note has nothing to
    // repeat; `validateGraph` refuses `retry` on those, and the kind test here
    // keeps the two from ever disagreeing about who may. A node with no body is a
    // pass-through, which cannot fail, so it has nothing to retry either.
    const retry = body !== undefined && (node.kind === 'step' || node.kind === 'branch') ? node.retry : undefined;
    const callBody = async <T>(call: () => Promise<T>): Promise<T> => {
      if (!retry) return call();
      const total = retry.max + 1;
      for (let attempt = 1; ; attempt++) {
        attempts[node.id] = attempt;
        // Written BEFORE the attempt runs, like the subgraph counter: a crash
        // mid-attempt must leave the count of tries already begun on disk.
        if (record && recordDir) {
          nodeRecord(record, nodeKey(keyPrefix, node.id)).attempts = attempt;
          saveRunRecord(recordDir, record);
        }
        try {
          return await call();
        } catch (cause) {
          // A stop is not a fault of the node and never spends the budget.
          if (cause instanceof RunControlError) throw cause;
          // A run stopped (or this node interrupted) while the body was failing:
          // stop WINS, even at waitMs 0. Rethrow the signal's own reason.
          if (ctx.signal.aborted) throw ctx.signal.reason;
          if (attempt >= total) {
            const last = cause instanceof Error ? cause.message : String(cause);
            throw new Error(`failed after ${attempt} attempt(s): ${last}`, { cause });
          }
          await sleepUnlessStopped(retry.waitMs, ctx.signal);
        }
      }
    };

    try {
      // The body (and anything it calls) can ask which node it is: `node-context.ts`.
      await runInNode(nodeKey(keyPrefix, node.id), async () => {
      if (node.kind === 'branch') {
        if (!body) throw new Error(`branch "${node.id}" has no body, so no port can be chosen`);
        const decision = await callBody(async () => (body as BranchBody)(ctx));
        chosenPort = portOf(decision);
        // An If node forwards its items on the chosen port; the decision is the
        // port, not the payload. A body that returns `{ port, output }` supplies
        // the output itself (`decide` records its choice and reason).
        output = branchSuppliesOutput(decision)
          ? decision.output
          : passThrough(node, fired, flow, outputs, triggerOutput);
      } else if (node.kind === 'loop') {
        output = await runLoop(node, loops.get(node.id)!, ctx);
      } else if (node.kind === 'subgraph') {
        output = await runSubgraph(node, fired);
      } else if (body) {
        output = await callBody(async () => (body as StepBody)(ctx));
      } else if (node.kind === 'merge') {
        output = fanIn(fired, flow, outputs);
      } else {
        output = passThrough(node, fired, flow, outputs, triggerOutput);
      }
      });
    } catch (cause) {
      // An operator stopped the RUN. It is not a fault of this node, so it must
      // not be wrapped as one and -- worse -- must not be routed down an `error`
      // edge, which would run a failure handler for a deliberate stop and let the
      // rest of the graph carry on.
      //
      // AN INTERRUPT IS THE EXCEPTION, DELIBERATELY. Stopping ONE node is the
      // operator breaking that node on purpose, and the phase should react
      // exactly as if it had died -- which is what the host does: `stop_branch`
      // transitions the branch to `failed` (`workflow-commands.js:102`), and a
      // failed branch stops the phase with `branch_failed`. So an interrupt
      // falls through to ordinary failure handling below, error edge and all.
      if (cause instanceof RunControlError && cause.reason !== 'interrupted') throw cause;

      failNode(cause);
      return;
    }

    outputs[node.id] = output;
    settle(node.id, 'ok');
    setOutbound(node.id, (e) => {
      if (e.kind === 'error') return false;
      // The items are exhausted by the time a loop settles, so only the done
      // port fires; the each-item port is spent.
      if (node.kind === 'loop') return e.port === LOOP_DONE_PORT;
      return chosenPort === undefined || e.port === chosenPort;
    });
  };

  /**
   * Waves rather than one node at a time. Everything ready runs together unless
   * `concurrency` caps it, because a wave IS the set of nodes the graph says may
   * run at once.
   *
   * Nodes are STARTED in declaration order even when they run concurrently, so a
   * capability that records at call time still sees a deterministic sequence;
   * one that records on completion sees completion order, which is the honest
   * report of what happened.
   *
   * A wave containing a `loop` runs sequentially whatever the setting -- not for
   * backend reasons but for correctness: a loop drains its body through this
   * same function against the shared edge-state array, and serialising that wave
   * removes a whole class of reasoning about interleaved drains. Loops are rare,
   * one in the 17-workflow corpus, so the cost is nil.
   *
   * Used for the whole graph and, unchanged, for one loop iteration.
   */
  async function drain(scope: readonly GraphNode[], pending: Set<NodeId>): Promise<void> {
    for (;;) {
      const ready = scope.filter(
        (n) => pending.has(n.id) && inboundOf(n.id).every((i) => state[i] !== 'pending'),
      );
      if (ready.length === 0) break;
      for (const node of ready) pending.delete(node.id);

      const width = ready.some((n) => n.kind === 'loop') ? 1 : concurrency;

      // A NODE FAILING MUST NOT DENY ITS SIBLINGS THEIR TURN. The wave runs to
      // the end and the first failure is rethrown afterwards, rather than
      // escaping the moment it happens.
      //
      // Measured divergence, found by an equivalence twin: with three branches
      // and the first one failing to start, the host ran the other two and
      // failed the phase afterwards (`startPendingBranches:307-312` catches per
      // branch and continues round the loop), while this engine started
      // neither. Both agreed the run was unsuccessful; they disagreed about how
      // much work got done first, and the host's answer is the better one --
      // independent branches are independent, and the gate's own
      // `branchesToRetry` filter is written against knowing which ones finished.
      //
      // A CONTROL error still escapes immediately: a stop must start no further
      // work, which is the opposite requirement and the reason this is not a
      // blanket catch.
      let failure: unknown;
      const keep = (cause: unknown) => {
        if (cause instanceof RunControlError) throw cause;
        if (failure === undefined) failure = cause;
      };

      if (width === 1) {
        for (const node of ready) {
          try {
            await runNode(node);
          } catch (cause) {
            keep(cause);
          }
        }
      } else {
        for (let i = 0; i < ready.length; i += width) {
          const settled = await Promise.allSettled(ready.slice(i, i + width).map((node) => runNode(node)));
          for (const outcome of settled) {
            if (outcome.status === 'rejected') keep(outcome.reason);
          }
        }
      }

      if (failure !== undefined) throw failure;
    }

    // Every node in scope either settles or is proved unreachable above; anything
    // left would mean the readiness rule is wrong, so say so instead of returning
    // a half-run.
    if (pending.size > 0) {
      throw new Error(
        `automation "${automationId}" stalled with ${quote([...pending])} unsettled`,
      );
    }
  }

  await drain(outer, new Set(outer.map((n) => n.id)));

  return { runId, outputs, outcomes, executed, waited, routedFailures, subruns, attempts };
}

/**
 * Reads a `subgraph`'s scoped policy out of `config`, and REFUSES a malformed
 * one rather than defaulting past it.
 *
 * The host has the matching scar: `max_parallel_threads` persisted unchecked, and
 * because the cap is compared with `<`, a non-number queued every thread forever
 * with nothing reported. A cap that silently becomes "never" is worse than a
 * stopped run.
 */
export function subgraphPolicy(node: GraphNode): SubgraphPolicy {
  const config = (node.config ?? {}) as { retry?: unknown; concurrency?: unknown };
  const policy: { retry?: { max: number }; concurrency?: number } = {};

  if (config.retry !== undefined) {
    const max = (config.retry as { max?: unknown })?.max;
    if (typeof max !== 'number' || !Number.isInteger(max) || max < 0) {
      throw new Error(
        `subgraph "${node.id}" has retry.max = ${JSON.stringify(max)}; expected a non-negative integer`,
      );
    }
    policy.retry = { max };
  }

  if (config.concurrency !== undefined) {
    const cap = config.concurrency;
    if (typeof cap !== 'number' || !Number.isInteger(cap) || cap < 1) {
      throw new Error(
        `subgraph "${node.id}" has concurrency = ${JSON.stringify(cap)}; expected a positive integer`,
      );
    }
    policy.concurrency = cap;
  }

  return policy;
}

/**
 * What a finished subgraph emits: the outputs of its terminal nodes -- those with
 * no outbound flow edge -- in declaration order.
 *
 * A compiled phase with a gate has exactly one, the gate, so the phase emits the
 * verdict. A phase with no gate has one terminal per branch, so it emits their
 * results as an array, which is the same shape a `merge` produces.
 */
function terminalOutput(graph: Graph, result: RunResult): unknown {
  const hasOutbound = new Set(flowEdges(graph).map((e) => e.from));
  const ends = graph.nodes.filter(
    (n) => !NEVER_EXECUTES.has(n.kind) && !hasOutbound.has(n.id) && result.outcomes[n.id] === 'ok',
  );
  if (ends.length === 1) return result.outputs[ends[0]!.id];
  return ends.map((n) => result.outputs[n.id]);
}

/**
 * A merge's output, in n8n's default append order: every item arriving on input 0,
 * then input 1, and so on. `Array.prototype.sort` is stable, so edges sharing an
 * input port keep their declaration order -- which is what chain-thinker's Merge
 * (four edges over two inputs) depends on.
 */
function fanIn(fired: readonly number[], flow: readonly Edge[], outputs: Record<NodeId, unknown>) {
  return [...fired]
    .sort((a, b) => flow[a]!.inputPort - flow[b]!.inputPort)
    .map((i) => outputs[flow[i]!.from]);
}

/**
 * What a node with no body emits. A trigger emits the event payload -- it is the
 * only node whose input comes from outside the graph.
 */
function passThrough(
  node: GraphNode,
  fired: readonly number[],
  flow: readonly Edge[],
  outputs: Record<NodeId, unknown>,
  triggerOutput: unknown,
): unknown {
  if (node.kind === 'trigger') return triggerOutput;
  if (fired.length === 1) return outputs[flow[fired[0]!]!.from];
  return fanIn(fired, flow, outputs);
}

/**
 * `authoring.ts` types a declared body's argument as a plain record, while the
 * executor hands it the `Ctx` from `contracts.ts`. They are the same object at
 * run time. The cast lives here, once, instead of in every automation file --
 * and widening `Body` belongs to whichever increment owns `authoring.ts`.
 */
function asRuntimeBody(declared: ((ctx: Record<string, unknown>) => Promise<unknown>) | undefined) {
  return declared as unknown as Body | undefined;
}

function index(flow: readonly Edge[], pick: (edge: Edge) => NodeId): Map<NodeId, number[]> {
  const map = new Map<NodeId, number[]>();
  flow.forEach((edge, i) => {
    const id = pick(edge);
    const list = map.get(id);
    if (list) list.push(i);
    else map.set(id, [i]);
  });
  return map;
}

function quote(ids: readonly NodeId[]): string {
  return ids.map((id) => `"${id}"`).join(', ');
}

function refusal(automationId: string, detail: string): Error {
  return new Error(`automation "${automationId}" refuses to run -- ${detail}`);
}

function typeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  return typeof value;
}

/**
 * v1 refuses a cycle rather than guessing an iteration count. Kahn's algorithm:
 * whatever never reaches indegree zero is on a cycle or downstream of one, and
 * naming all of it is more useful than naming one arbitrary back edge.
 *
 * A loop's back edges are excluded, because they are an iteration count that WAS
 * declared -- `planLoops` has already proved that shape executable. Every other
 * back edge is still refused, so exempting the declared case does not exempt the
 * undeclared one.
 */
function refuseCycles(
  id: string,
  graph: Graph,
  flow: readonly Edge[],
  outbound: Map<NodeId, number[]>,
  backEdges: ReadonlySet<number>,
): void {
  const indegree = new Map<NodeId, number>(graph.nodes.map((n) => [n.id, 0]));
  flow.forEach((edge, i) => {
    if (backEdges.has(i)) return;
    indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1);
  });

  const queue = graph.nodes.filter((n) => indegree.get(n.id) === 0).map((n) => n.id);
  let ordered = 0;
  while (queue.length > 0) {
    const from = queue.pop()!;
    ordered++;
    for (const i of outbound.get(from) ?? []) {
      if (backEdges.has(i)) continue;
      const to = flow[i]!.to;
      const left = (indegree.get(to) ?? 0) - 1;
      indegree.set(to, left);
      if (left === 0) queue.push(to);
    }
  }

  if (ordered === graph.nodes.length) return;
  const stuck = graph.nodes.filter((n) => (indegree.get(n.id) ?? 0) > 0).map((n) => n.id);
  throw new Error(
    `automation "${id}" has a cycle: ${quote(stuck)} cannot be ordered. ` +
      'v1 refuses cycles; a loop node with a back edge into it is the supported way to iterate.',
  );
}
