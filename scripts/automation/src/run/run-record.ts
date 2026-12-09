/**
 * The durable run record: the crash-surviving state of ONE graph run.
 *
 * This is not a new invention. It is a port of the substrate the host has run
 * its workflows on for months, which is why the fold treats durability as
 * "adapted, not built" (`INTEGRATION-PLAN.md` section 4, stage 3 -- "a durable
 * run record on the `atomicWriteJson` + FSM + reconcile substrate"). Read, and
 * derived from, per the one-way contract in `AGENTS.md` (this file imports
 * nothing from `scripts/`):
 *
 *   - `scripts/supervisor/workflow-fsm.js` -- `WORKFLOW_TRANSITIONS`,
 *     `BRANCH_TRANSITIONS`, and `transition(table, current, next, label)`, which
 *     THROWS naming both states. That function is the only place a workflow state
 *     changes in the host; the same property is kept here.
 *   - `scripts/supervisor/workflow-state.js` -- `loadOrCreateState` and
 *     `reconcileState`, which add and remove entries when the DEFINITION is
 *     edited underneath live state, and leave every surviving entry's status
 *     alone rather than resetting the run.
 *   - `scripts/supervisor/workflow-utils.js` -- `atomicWriteJson` (tmp file then
 *     rename), `saveState` (stamps `updatedAt` on every write),
 *     `createBranchState`, `createPhaseState`, `recordEvent`.
 *   - `scripts/supervisor/workflow-orchestrator.js#startPendingBranches:125-137`,
 *     `workflow-orchestrator.js#awaitBranches:142-208` and
 *     `scripts/supervisor/workflow-commands.js:38-120` -- the only sites that
 *     stamp `startedAt` / `completedAt` / `restarts`, which is where the
 *     timestamp rules below come from.
 *
 * WHAT IS DELIBERATELY NOT HERE. No scheduling, no retry decision, no abort or
 * skip controller, no mutex. This file records what happened and refuses an
 * impossible move; deciding the next move belongs to the executor and the
 * controller. A second scheduler is what `AGENTS.md` forbids.
 */

import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Graph, NodeId } from '../graph/schema.ts';
import { validateGraph } from '../graph/schema.ts';

/** `scripts/core/utils.js#now` is `new Date().toISOString()`. Same shape, no import. */
function now(): string {
  return new Date().toISOString();
}

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

/**
 * Per-node status.
 *
 * `ok | failed | skipped` are exactly `NodeOutcome` in `run/execute.ts`, on
 * purpose: the executor settles a node with one of those three, and a record
 * with its own settled-state vocabulary would be a second copy of a rule that
 * only has to disagree once. `pending | running | paused` are the three
 * in-flight states the host's `BRANCH_TRANSITIONS` carries and the executor has
 * no need to name, because it never survives a restart and this record does.
 *
 * `blocked` is the host's seventh branch state, `upstream_failed`, under a wider
 * name -- and it was REINTRODUCED on 2026-09-09, having briefly been folded into
 * `skipped`. The fold was wrong and the loud failure it predicted is exactly what
 * happened: a subgraph retry re-entering a node that never ran hit
 * `transitionNode` throwing "skipped -> pending" by name.
 *
 * The two are different in kind, which is why one word could not carry both.
 * `skipped` is a DECISION -- an operator skipped this node -- so it is terminal
 * and a retry cannot quietly undo it. `blocked` is a CIRCUMSTANCE -- nothing
 * reached the node -- so a retry may give it the turn it never had. That is the
 * host's own reasoning: its comment on `upstream_failed -> pending` reads "Allows
 * reset for resume after upstream dependency recovers".
 *
 * The name is wider than the host's because this executor also reaches the state
 * through an untaken branch port, which the host has no equivalent of.
 */
export type NodeStatus = 'pending' | 'running' | 'paused' | 'ok' | 'failed' | 'skipped' | 'blocked';

/**
 * Run-level status. The host's five `WORKFLOW_TRANSITIONS` states, kept under
 * the host's own names -- including `complete`, where a node says `ok`. The two
 * words are not interchangeable here: `ok` comes from `NodeOutcome` and
 * `complete` from `WORKFLOW_TRANSITIONS`, and renaming either to match the other
 * would silently retire one source's vocabulary.
 */
export type RunStatus = 'idle' | 'running' | 'halted' | 'complete' | 'failed';

/** Verbatim from `workflow-fsm.js#WORKFLOW_TRANSITIONS`. */
export const RUN_TRANSITIONS: Readonly<Record<RunStatus, readonly RunStatus[]>> = {
  idle: ['running'],
  running: ['halted', 'complete', 'failed'],
  halted: ['idle'],
  complete: [],
  failed: ['idle'],
};

/**
 * `workflow-fsm.js#BRANCH_TRANSITIONS`, RENAMED AND WIDENED. Both, and the
 * widening is the part that used to be undocumented.
 *
 * Renames: `complete` -> `ok`, `upstream_failed` -> `blocked`.
 *
 * THREE EDGES THIS TABLE HAS THAT THE HOST'S DOES NOT, each because this
 * executor can reach a state the host cannot:
 *
 *   1. `pending -> blocked` and 2. `running -> blocked`. The host has NO
 *      transition INTO `upstream_failed` at all -- it assigns that status
 *      directly, outside the FSM. Here a node becomes `blocked` through the
 *      ordinary settle path, so the move has to be legal.
 *   3. `blocked -> running`, where the host allows only `upstream_failed ->
 *      pending`. `blocked` is the wider word: this executor also reaches it by
 *      an untaken branch port, which the host has no data ports to produce, and
 *      a subgraph retry re-enters such a node directly.
 *
 * Two edges that look wrong and are the host's own: `failed -> running` and
 * `ok -> running`, because a gate retry re-runs branches that already settled;
 * and `running -> pending`, the branch-restart edge
 * (`workflow-orchestrator.js#awaitBranches:202`).
 *
 * A PREVIOUS VERSION OF THIS COMMENT CLAIMED "`upstream_failed` dropped ...
 * every other edge is the host's". All three of those statements were false by
 * 2026-09-09, when `blocked` was reintroduced. Because the one-way rule makes
 * this a deliberate copy, the comment WAS the drift detector -- and a stale
 * detector is worse than none. `test/automation-equivalence.test.js` now
 * asserts this table against the host's, allowing exactly the three additions
 * above by name, so the check is executable rather than prose.
 */
export const NODE_TRANSITIONS: Readonly<Record<NodeStatus, readonly NodeStatus[]>> = {
  pending: ['running', 'skipped', 'paused', 'failed', 'blocked'],
  running: ['ok', 'failed', 'paused', 'skipped', 'pending', 'blocked'],
  paused: ['running', 'skipped', 'failed'],
  failed: ['running', 'pending', 'paused'],
  ok: ['pending', 'running'],
  skipped: [],
  blocked: ['pending', 'running'],
};

/** A node has settled when it is in one of these. Drives the `completedAt` stamp. */
const SETTLED: ReadonlySet<NodeStatus> = new Set<NodeStatus>(['ok', 'failed', 'skipped', 'blocked']);

/**
 * Validate and return the next state, or throw naming both.
 *
 * Structurally identical to `workflow-fsm.js#transition`, generic over the state
 * alphabet so the run table and the node table share ONE implementation instead
 * of two that can drift. Keeping it exported preserves the host's property that
 * this is the only place a state changes.
 */
export function transition<S extends string>(
  table: Readonly<Record<S, readonly S[]>>,
  current: S,
  next: S,
  label: string,
): S {
  const allowed: readonly S[] | undefined = table[current];
  if (!allowed || !allowed.includes(next)) {
    throw new Error(`Invalid ${label} transition: ${current} -> ${next}`);
  }
  return next;
}

// ---------------------------------------------------------------------------
// Keying, and why it is flat
// ---------------------------------------------------------------------------

/**
 * A node's address inside a run record: its id, prefixed by the id of every
 * subgraph enclosing it, joined by `/`. A top-level node's key is its own id.
 *
 * THE CHOICE, AND WHY. The host stores two nested levels --
 * `state.phases[phaseId].branches[branchId]` -- so nesting is the shape being
 * ported and deserves the first look. It is not taken, for three reasons.
 *
 *   1. The host has exactly one nesting level and cannot have another; this
 *      schema is recursive, since a `subgraph` may contain a `subgraph`
 *      (`schema.ts#GraphNode.graph`). Addressing anything in a recursive store
 *      needs a path, and a path is this key wearing a costume.
 *   2. The host ALREADY addresses flatly over its nested store.
 *      `workflow-utils.js#findBranch(state, branchId)` scans every phase to
 *      resolve a bare branch id, and that is what the control plane in
 *      `workflow-commands.js` uses for pause / play / stop / skip. The nesting
 *      is storage; the addressing was always flat.
 *   3. `run/execute.ts` settles nodes by a single `NodeId` and `RunResult` keys
 *      `outputs` and `outcomes` by it. A record that needed a path to write what
 *      the executor hands it would need a translation layer at the one seam that
 *      matters most.
 *
 * SEPARATOR. `/`, not the NUL escape used by `graph/authoring.ts:156` and
 * the back-edge set in `graph/layout.ts:77`. Those keys are transient and in
 * memory; this one is written to a JSON file that a human and the dashboard
 * read, and `DECISIONS.md` ("Housekeeping") already records NUL bytes making
 * files read as binary and defeating grep. The ambiguity NUL was chosen to
 * avoid is closed the other way instead: `createRunRecord` REFUSES a graph
 * whose node id contains the separator, naming the node. That refusal is also
 * what makes the encoding injective -- with no id containing `/`, no two
 * distinct paths can produce the same key, so no separate collision check
 * exists to rot.
 *
 * Measured before choosing: across all 24 real graphs available here -- the
 * seven live workflows compiled by `host/compile-workflow.ts` plus the 17 n8n
 * imports, 449 nodes counting nested ones -- ZERO ids contain `/` and there is
 * not one duplicate id even across nesting levels. The refusal costs nothing on
 * real input today. It would bite an n8n import whose node NAME contains a
 * slash, because `from-n8n.ts:72` still uses the name as the id; that is the
 * identity/label defect stage 1 of `INTEGRATION-PLAN.md` exists to fix, and
 * failing loudly on it is better than encoding around it.
 */
export type NodeKey = string;

export const KEY_SEPARATOR = '/';

/** The record's per-node state. One entry per key in `nodeKeys(graph)`. */
export interface NodeRecord {
  status: NodeStatus;
  /** Stamped when the node first enters `running`, and never re-stamped. */
  startedAt: string | null;
  /** Stamped on every settle; cleared when the node is started again. */
  completedAt: string | null;
  /**
   * Durable retry counter, owned by whoever implements the per-node retry
   * policy. `transitionNode` NEVER writes it -- the host increments `restarts`
   * explicitly at `workflow-orchestrator.js#awaitBranches:198` and resets it at
   * `workflow-commands.js:87`, both outside the FSM, and inventing a rule for it
   * here would be a control that exists and is wrong.
   *
   * It is present rather than deferred because the host persists exactly this,
   * twice (`createBranchState().restarts` and `createPhaseState().gate.retries`),
   * and the fold collapses its three retry implementations into one per-node
   * policy. A retry count that does not survive a crash is a run that retries
   * forever after one.
   */
  attempts: number;
}

export interface RunEvent {
  readonly type: string;
  readonly at: string;
  readonly [detail: string]: unknown;
}

export interface RunRecord {
  /** Identity of this run. Never reconciled -- see `loadOrCreateRunRecord`. */
  runId: string;
  /** Identity of the DEFINITION, which may be regenerated under a live run. */
  automationId: string;
  status: RunStatus;
  startedAt: string | null;
  updatedAt: string;
  nodes: Record<NodeKey, NodeRecord>;
  events: RunEvent[];
}

/** `workflow-utils.js#createBranchState`, minus the Ralph-specific fields. */
function createNodeRecord(): NodeRecord {
  return { status: 'pending', startedAt: null, completedAt: null, attempts: 0 };
}

/**
 * Every node key the graph implies, in declaration order, depth first, with each
 * subgraph immediately followed by its own nodes.
 *
 * A `subgraph` gets a key of its OWN as well as keys for its contents, because
 * the host's phase has a status distinct from its branches
 * (`createPhaseState().status`) and the fold's control plane skips a phase as a
 * unit (`controller.skip(subgraphId)`).
 *
 * `note` and `attachment` nodes are included. They never execute -- `execute.ts`
 * lists both in `NEVER_EXECUTES` -- so they stay `pending` for the whole run,
 * which is the honest record of a node that was never going to run. Filtering
 * them here would put a second copy of that classification in this file.
 */
/**
 * One node's key. The join rule lives here alone, because `execute.ts` has to
 * build the SAME key at the control-plane seam -- a second copy of it is how the
 * record and the executor would start addressing different nodes.
 */
export function nodeKey(prefix: string, id: NodeId): NodeKey {
  return prefix === '' ? id : `${prefix}${KEY_SEPARATOR}${id}`;
}

export function nodeKeys(graph: Graph, prefix = ''): NodeKey[] {
  const keys: NodeKey[] = [];
  for (const node of graph.nodes) {
    const key = nodeKey(prefix, node.id);
    keys.push(key);
    if (node.graph) keys.push(...nodeKeys(node.graph, key));
  }
  return keys;
}

/** Throws if any node id, at any depth, contains the key separator. */
function refuseSeparatorInIds(graph: Graph, path: readonly string[] = []): void {
  for (const node of graph.nodes) {
    if (node.id.includes(KEY_SEPARATOR)) {
      const where = path.length > 0 ? ` inside subgraph "${path.join(KEY_SEPARATOR)}"` : '';
      throw new Error(
        `node id ${JSON.stringify(node.id)}${where} contains the run-record key separator ` +
          `"${KEY_SEPARATOR}", so its position in a nested graph could not be recovered`,
      );
    }
    if (node.graph) refuseSeparatorInIds(node.graph, [...path, node.id]);
  }
}

// ---------------------------------------------------------------------------
// Create, load, save
// ---------------------------------------------------------------------------

/**
 * One record per directory, named for the host's `workflow-state.json` living
 * beside the `workflow.json` it describes. A run gets a directory, which is
 * already the host's convention for a task's `_output/`.
 */
export const RUN_RECORD_FILE = 'run-record.json';

export function runRecordPath(dir: string): string {
  return join(dir, RUN_RECORD_FILE);
}

/**
 * Windows refuses a rename over a file another process holds open for an instant,
 * with one of these codes. Here that is the ordinary case: the dashboard's run
 * stream READS `run-record.json` on every change it is told of, so its read of one
 * write overlaps the executor's next write, the rename threw out of the executor,
 * and the run died ("EPERM: operation not permitted, rename ...run-record.json.tmp").
 * Same codes and delays as `scripts/core/file-ops.js#atomicWrite`, the host's fix for
 * the same refusal; one that outlasts them still throws.
 */
const TRANSIENT_RENAME_CODES: ReadonlySet<string> = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_RETRY_DELAYS_MS = [10, 20, 40, 80, 160] as const;

/**
 * `workflow-utils.js#atomicWriteJson`: write a sibling tmp file, flush it to disk, then
 * rename over. The flush is `scripts/core/file-ops.js#atomicWrite`'s: without it a power
 * loss can keep the rename and lose the data, leaving a file of zero bytes.
 */
export function atomicWriteJson(filePath: string, data: unknown): void {
  const tmp = `${filePath}.tmp`;
  const fd = openSync(tmp, 'w');
  try {
    writeFileSync(fd, JSON.stringify(data, null, 2), 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(tmp, filePath);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      const delay = RENAME_RETRY_DELAYS_MS[attempt];
      if (code === undefined || !TRANSIENT_RENAME_CODES.has(code) || delay === undefined) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
    }
  }
}

/** `workflow-utils.js#saveState`: stamp `updatedAt`, then write atomically. */
export function saveRunRecord(dir: string, record: RunRecord): void {
  record.updatedAt = now();
  atomicWriteJson(runRecordPath(dir), record);
}

export function createRunRecord(runId: string, automationId: string, graph: Graph): RunRecord {
  const problems = validateGraph(graph);
  if (problems.length > 0) {
    // Same refusal, from the same single definition site, that `execute.ts`
    // makes before running. A durable record of a malformed graph is a durable
    // record of nothing.
    throw new Error(
      `automation "${automationId}" is not well formed:\n  ${problems.join('\n  ')}`,
    );
  }
  refuseSeparatorInIds(graph);

  const nodes: Record<NodeKey, NodeRecord> = {};
  for (const key of nodeKeys(graph)) nodes[key] = createNodeRecord();

  return {
    runId,
    automationId,
    status: 'idle',
    startedAt: null,
    updatedAt: now(),
    nodes,
    events: [],
  };
}

/**
 * `workflow-state.js#loadOrCreateState`, with one deliberate difference.
 *
 * The host reconciles `state.workflowId` inside `reconcileState`, because that
 * function receives the whole workflow. `reconcileRunRecord` receives only the
 * graph, so identity reconciliation stays here: `automationId` is updated when
 * the definition was regenerated, exactly as the host updates `workflowId`.
 *
 * `runId` is NOT reconciled. The workflow id names a definition that may be
 * rewritten under a live run; the run id names the run itself. Finding a
 * different one in this directory means the caller is confused about which run
 * it is resuming, and continuing would silently graft one run's history onto
 * another's.
 */
export function loadOrCreateRunRecord(
  dir: string,
  runId: string,
  automationId: string,
  graph: Graph,
): RunRecord {
  const file = runRecordPath(dir);
  if (!existsSync(file)) {
    const record = createRunRecord(runId, automationId, graph);
    saveRunRecord(dir, record);
    return record;
  }

  const record = JSON.parse(readFileSync(file, 'utf8')) as RunRecord;
  if (record.runId !== runId) {
    throw new Error(
      `${file} holds run "${record.runId}", but run "${runId}" was requested`,
    );
  }

  refuseSeparatorInIds(graph);

  let mutated = false;
  if (record.automationId !== automationId) {
    record.automationId = automationId;
    mutated = true;
  }
  if (reconcileRunRecord(record, graph)) mutated = true;

  if (mutated) saveRunRecord(dir, record);
  return record;
}

/**
 * Begin a NEW run over a directory that already holds a finished or stopped one.
 *
 * WHY THIS EXISTS RATHER THAN A WEAKER GUARD. `loadOrCreateRunRecord` refuses a
 * record whose `runId` differs, and that refusal is right: it means the caller
 * is confused about which run it is resuming, and continuing would graft one
 * run's history onto another's. But the refusal left NO WAY to legitimately
 * start a second run, so the second `startWorkflow` of any graph workflow --
 * after a stop, a budget halt, a gate exhaustion -- threw inside `execute` and
 * launched nothing at all. A stopped workflow was permanently dead. The fix is
 * an explicit "this is a new run", not a quieter guard.
 *
 * WHAT CARRIES OVER is `workflow-service.js#startWorkflow:404-435`, ported:
 *
 *   - `ok` and `skipped` nodes KEEP their state. The host leaves a complete
 *     phase untouched and never un-skips a branch an operator skipped.
 *   - everything else -- `failed`, `paused`, `blocked`, and `running` left by a
 *     process that died mid-body -- returns to `pending`.
 *   - `attempts` is PRESERVED, deliberately. It is this record's `gate.retries`,
 *     and the host's comment at that line is explicit: "Do NOT reset retries --
 *     preserve retry count across stop/resume cycles so maxRetries enforcement
 *     works correctly." Resetting it would give a workflow an unlimited gate
 *     budget to anyone willing to press stop.
 *   - `startedAt` is preserved, matching `state.startedAt = state.startedAt || now()`.
 *
 * The statuses are ASSIGNED rather than pushed through `transitionNode`, and
 * that is not laziness: re-arming is not a transition. `paused -> pending` is
 * absent from `NODE_TRANSITIONS` (and from the host's `BRANCH_TRANSITIONS`), yet
 * `startWorkflow` assigns exactly that -- the host bypasses its own FSM here for
 * the same reason. A reset is the operator declaring a new starting position,
 * not the run moving.
 *
 * KNOWN FIDELITY GAP, named because it costs money rather than correctness. The
 * host resumes INTO a partly-finished phase: its completed branches stay
 * `complete` and `startPendingBranches` does not restart them, so only the gate
 * re-runs. This executor re-walks a subgraph from its entry, so those branches
 * run again -- and `ralph-body.ts` will `updateLoop` + `startLoop` a loop that
 * had finished. Closing it needs the executor to treat an `ok` record entry as
 * already settled, which in turn needs node OUTPUTS in the record (a gate reads
 * `ctx.inputs`), and the record deliberately stores statuses only. That is a
 * design change, not a patch, and it is not made here.
 */
export function rearmRunRecord(
  dir: string,
  runId: string,
  graph: Graph,
): void {
  const file = runRecordPath(dir);
  if (!existsSync(file)) return;   // no prior run; `execute` will create one

  const record = JSON.parse(readFileSync(file, 'utf8')) as RunRecord;
  if (record.runId === runId) return;   // already this run; nothing to re-arm

  const previous = record.runId;
  for (const node of Object.values(record.nodes)) {
    if (node.status === 'ok' || node.status === 'skipped') continue;
    node.status = 'pending';
    node.completedAt = null;
  }

  record.runId = runId;
  // `RUN_TRANSITIONS` allows `halted -> idle` and `failed -> idle` and nothing
  // else out of those two, which is exactly the host's table. Going straight to
  // `running` would throw, so the re-arm parks the record where a run may start.
  record.status = 'idle';
  recordEvent(record, 'resumed', { previousRunId: previous });
  reconcileRunRecord(record, graph);
  saveRunRecord(dir, record);
}

/**
 * `workflow-state.js#reconcileState`: bring a loaded record into line with a
 * definition that was edited underneath it. Returns true if anything changed.
 *
 * The host's three rules are kept exactly. Nodes present in the record but not
 * in the graph are REMOVED; nodes in the graph but not the record are ADDED
 * fresh; and every surviving entry keeps its status, timestamps and attempt
 * count rather than being reset, because the point of a durable record is that
 * an edit to one phase does not re-run the four that already finished.
 *
 * A NESTED graph changing is handled by construction and not by a second code
 * path: `nodeKeys` walks subgraphs, so replacing a phase's branches shows up as
 * removed and added keys under that phase's prefix while the phase's own entry,
 * and every other phase, survive untouched.
 *
 * Unlike the host's version this does NOT write to disk. Splitting the decision
 * from the write makes reconciliation testable without a filesystem and leaves
 * exactly one save site (`loadOrCreateRunRecord`), which is the host's shape
 * minus its one place where reconcile silently performs IO.
 */
export function reconcileRunRecord(record: RunRecord, graph: Graph): boolean {
  let mutated = false;

  // `reconcileState` starts by ensuring the events array exists, because records
  // written before it was added have none. Same defence for a hand-edited file.
  if (!record.events) {
    record.events = [];
    mutated = true;
  }
  if (!record.nodes) {
    record.nodes = {};
    mutated = true;
  }

  const wanted = nodeKeys(graph);
  const wantedSet = new Set<NodeKey>(wanted);

  for (const key of Object.keys(record.nodes)) {
    if (!wantedSet.has(key)) {
      delete record.nodes[key];
      mutated = true;
    }
  }

  for (const key of wanted) {
    if (!record.nodes[key]) {
      record.nodes[key] = createNodeRecord();
      mutated = true;
    }
  }

  return mutated;
}

// ---------------------------------------------------------------------------
// Transitions
// ---------------------------------------------------------------------------

/** The entry for a key, or a throw naming the key. Never a silent create. */
export function nodeRecord(record: RunRecord, key: NodeKey): NodeRecord {
  const entry = record.nodes[key];
  if (!entry) {
    throw new Error(`run "${record.runId}" has no node "${key}"`);
  }
  return entry;
}

/**
 * Move one node to `next`, or throw naming both states.
 *
 * The timestamp rules are the host's two sites unified, and the unification is
 * exact rather than approximate:
 *
 *   - entering `running` stamps `startedAt` only if it is null, and clears
 *     `completedAt`. `workflow-orchestrator.js#startPendingBranches:125-127` stamps `startedAt` on a
 *     first start; `workflow-commands.js:85-88` restarts a branch by clearing
 *     `completedAt` and deliberately NOT re-stamping `startedAt`. `??=` plus the
 *     clear reproduces both without a second rule deciding which case it is in.
 *   - settling stamps `completedAt`, as the host does at every one of its
 *     terminal transitions (orchestrator #startPendingBranches:133,
 *     #awaitBranches:187, 194, 208; commands 103, 120).
 *
 * `attempts` is not touched here; see `NodeRecord.attempts`.
 */
export function transitionNode(record: RunRecord, nodeId: NodeKey, next: NodeStatus): void {
  const entry = nodeRecord(record, nodeId);
  entry.status = transition(NODE_TRANSITIONS, entry.status, next, `node "${nodeId}"`);

  if (next === 'running') {
    entry.startedAt ??= now();
    entry.completedAt = null;
  } else if (SETTLED.has(next)) {
    entry.completedAt = now();
  }
}

/**
 * Settle a node, tolerating ONE repeat: re-asserting a settled state the node is
 * already in.
 *
 * This exists for a shape the executor really produces. A subgraph retry re-runs
 * its nested graph from the entry, and a node the operator SKIPPED is skipped
 * again on every attempt -- the controller outlives the attempt, which is what
 * makes the decision stick. Recording that as a move would be
 * `skipped -> skipped`, which no table allows and which is not a state change at
 * all: nothing happened, so nothing is recorded.
 *
 * Deliberately narrow. Only a repeat of the SAME settled state is a no-op. A
 * different settled state is still a real move and still goes through the table,
 * so `ok -> skipped` and `skipped -> ok` both throw exactly as before, and
 * `completedAt` is not re-stamped for an event that did not occur.
 */
export function settleNode(record: RunRecord, nodeId: NodeKey, next: NodeStatus): void {
  const entry = nodeRecord(record, nodeId);
  if (entry.status === next && SETTLED.has(next)) return;
  transitionNode(record, nodeId, next);
}

/**
 * Move the run itself, or throw naming both states. `startedAt` follows
 * `workflow-orchestrator.js#runWorkflow:675` -- `state.startedAt = state.startedAt || now()`
 * -- so resuming a halted run keeps the original start.
 */
export function transitionRun(record: RunRecord, next: RunStatus): void {
  record.status = transition(RUN_TRANSITIONS, record.status, next, `run "${record.runId}"`);
  if (next === 'running') record.startedAt ??= now();
}

/**
 * `workflow-utils.js#recordEvent`, with ONE deliberate deviation.
 *
 * The host writes `{ type, ...details, at: now() }`, so `at` is safe from a
 * caller's details but `type` is not -- a `details.type` silently replaces the
 * event's own type. Both are written last here. The deviation is called out
 * rather than mirrored because the host's ordering is a defect, not a contract,
 * and no host caller passes either key.
 */
export function recordEvent(
  record: RunRecord,
  type: string,
  details: Readonly<Record<string, unknown>> = {},
): void {
  if (!record.events) record.events = [];
  record.events.push({ ...details, type, at: now() });
}
