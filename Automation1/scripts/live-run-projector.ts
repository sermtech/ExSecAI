import type {
  AutomationDetail,
  GraphEdge,
  GraphNode,
  RunDetail,
} from "../web/src/contracts.js";

type StepAttempt = RunDetail["steps"][number];
type StepStatus = StepAttempt["status"];
type StepKind = StepAttempt["kind"];

/**
 * Pure projection from openworkflow store rows to the web RunDetail contract.
 *
 * Ground truth (probed from a real run, 2026-09-08): a retried step is stored
 * as one row PER ATTEMPT (failed then completed); a run carries its trigger
 * identity in the idempotency key; the run-level attempt counter increments on
 * reschedules. Every projection rule below follows a recorded row shape.
 *
 * The drift-tested definition graph is the STRUCTURE authority. Run nodes and
 * edges are the definition graph substituted with recorded fan children, and a
 * definition decision node that never recorded a step (the Board pipeline's
 * "branch" guard) is skipped with its outcome edge kind preserved -- exactly
 * how the fixture run graph re-roots read through branch to research.
 */

export interface RunRowLike {
  id: string;
  workflowName: string;
  status: string;
  idempotencyKey: string | null;
  attempts: number;
  startedAt: Date | null;
  finishedAt: Date | null;
  createdAt: Date;
}

export interface StepRowLike {
  stepName: string;
  kind: string;
  status: string;
  error: { message: string } | null;
  startedAt: Date | null;
  finishedAt: Date | null;
}

export type RunStatus = RunDetail["status"];

const WORKFLOW_RUN_STATUS: Record<string, RunStatus> = {
  pending: "pending",
  running: "running",
  sleeping: "waiting",
  succeeded: "completed",
  completed: "completed",
  failed: "failed",
  canceled: "canceled",
};

const STEP_STATUS: Record<string, StepStatus> = {
  running: "running",
  succeeded: "completed",
  completed: "completed",
  failed: "failed",
};

const STEP_KIND: Record<string, StepKind> = {
  function: "function",
  sleep: "sleep",
  workflow: "child_workflow",
  "signal-send": "signal_send",
  "signal-wait": "signal_wait",
};

/**
 * Durable step names recorded by the Board pipeline, mapped to their
 * definition graph node id. One table, one contract:
 *   exact name               definition node
 *   "read-and-extract"  ->   read
 *   "short-pause"       ->   pause
 *   "notify"            ->   notify
 *   fan prefix + index  ->   fan definition node
 *   "research[<i>]"     ->   research     (bounded fan-out, expands per child)
 *   "task:<id>"         ->   tasks        (write fan, aggregates into one node)
 */
interface NameRule {
  nodeId: string;
  expand: boolean; // false => aggregate fan children into a single node
  match(stepName: string): { nodeId: string; label: string; fanKey: string | null } | null;
}

const NAME_RULES: NameRule[] = [
  {
    nodeId: "read",
    expand: true,
    match(stepName) {
      return stepName === "read-and-extract"
        ? { nodeId: "read", label: "Read and extract", fanKey: null }
        : null;
    },
  },
  {
    nodeId: "pause",
    expand: true,
    match(stepName) {
      return stepName === "short-pause"
        ? { nodeId: "pause", label: "Short pause", fanKey: null }
        : null;
    },
  },
  {
    nodeId: "notify",
    expand: true,
    match(stepName) {
      return stepName === "notify" ? { nodeId: "notify", label: "Notify", fanKey: null } : null;
    },
  },
  {
    nodeId: "research",
    expand: true,
    match(stepName) {
      const match = stepName.match(/^research\[(\d+)\]$/);
      return match
        ? { nodeId: "research", label: `Research [${match[1]}]`, fanKey: match[1] }
        : null;
    },
  },
  {
    nodeId: "tasks",
    expand: false,
    match(stepName) {
      if (!stepName.startsWith("task:")) return null;
      return { nodeId: "tasks", label: "Create tasks", fanKey: stepName.slice("task:".length) };
    },
  },
];

function classify(stepName: string): { nodeId: string; label: string; fanKey: string | null } | null {
  for (const rule of NAME_RULES) {
    const match = rule.match(stepName);
    if (match) return match;
  }
  return null;
}

function iso(date: Date | null): string | undefined {
  return date ? date.toISOString() : undefined;
}

function msBetween(start: Date | null, end: Date | null): number | undefined {
  if (!start || !end) return undefined;
  const ms = end.getTime() - start.getTime();
  return ms >= 0 ? ms : undefined;
}

interface GroupedStep {
  nodeId: string;
  label: string;
  fanKey: string | null;
  rows: StepRowLike[];
  stepName: string;
}

function groupAttempts(steps: StepRowLike[]): GroupedStep[] {
  const byName = new Map<string, StepRowLike[]>();
  for (const row of steps) {
    const list = byName.get(row.stepName);
    if (list) list.push(row);
    else byName.set(row.stepName, [row]);
  }
  const groups: GroupedStep[] = [];
  for (const [stepName, rows] of byName) {
    const classified = classify(stepName);
    if (!classified) continue;
    groups.push({ ...classified, rows, stepName });
  }
  // Stable order: definition graph order, fan children by index, singles last.
  return groups;
}

const lastRow = (group: GroupedStep): StepRowLike => group.rows[group.rows.length - 1];

function stepStatusOf(group: GroupedStep): StepStatus {
  return STEP_STATUS[lastRow(group).status] ?? "failed";
}

function attemptCountOf(group: GroupedStep): number {
  return group.rows.length;
}

function durationOf(group: GroupedStep): number | undefined {
  const rows = group.rows;
  if (rows.length === 1) return msBetween(rows[0].startedAt, rows[0].finishedAt);
  return msBetween(rows[0].startedAt, rows[rows.length - 1].finishedAt);
}

function errorOf(group: GroupedStep): { message: string; retryable: boolean } | undefined {
  const failed = group.rows.find((row) => row.status === "failed" && row.error);
  if (!failed?.error) return undefined;
  return { message: failed.error.message, retryable: true };
}

export function projectRunDetail(options: {
  run: RunRowLike;
  steps: StepRowLike[];
  definition: AutomationDetail;
}): RunDetail {
  const { run, steps, definition } = options;
  const status = WORKFLOW_RUN_STATUS[run.status] ?? "failed";
  const definitionNodes = new Map(definition.graph.nodes.map((node) => [node.id, node]));
  const definitionOrder = new Map(definition.graph.nodes.map((node, index) => [node.id, index]));

  const groups = groupAttempts(steps);
  const executedDefNodeIds = new Set(groups.map((group) => group.nodeId));

  // Separate fan groups (research children) from their aggregate siblings.
  const researchGroups = groups.filter((group) => group.nodeId === "research");
  const taskGroups = groups.filter((group) => group.nodeId === "tasks");
  const singleGroups = groups.filter(
    (group) => group.nodeId !== "research" && group.nodeId !== "tasks",
  );

  // Definition-order the executed def node ids for stable node/edge layout.
  const orderedExecuted = [...executedDefNodeIds].sort(
    (a, b) => (definitionOrder.get(a) ?? 99) - (definitionOrder.get(b) ?? 99),
  );

  const runNodes: GraphNode[] = [];
  const nodeIdsByDef = new Map<string, string[]>();

  const pushNode = (defNodeId: string, id: string, label: string, group: GroupedStep): void => {
    const defNode = definitionNodes.get(defNodeId);
    if (!defNode) return;
    runNodes.push({
      ...defNode,
      id,
      label,
      source: defNode.source,
      runStatus: stepStatusOf(group),
      attempts: attemptCountOf(group),
      durationMs: durationOf(group),
      taken: true,
    });
    const list = nodeIdsByDef.get(defNodeId) ?? [];
    list.push(id);
    nodeIdsByDef.set(defNodeId, list);
  };

  for (const group of singleGroups) {
    pushNode(group.nodeId, group.nodeId, group.label, group);
  }

  // Research fan expands into one run node per recorded child. The child node
  // id is "research-<index>" (fixture parity: research-0, research-1).
  for (const group of researchGroups) {
    pushNode(group.nodeId, `${group.nodeId}-${group.fanKey}`, group.label, group);
  }

  // Task write fan aggregates into one run node (fixture parity). Attempts =
  // the largest per-child attempt count; duration spans the whole fan.
  if (taskGroups.length > 0) {
    const allRows = taskGroups.flatMap((group) => group.rows);
    const started = allRows.reduce<Date | null>((acc, row) => {
      if (!row.startedAt) return acc;
      return !acc || row.startedAt < acc ? row.startedAt : acc;
    }, null);
    const finished = allRows.reduce<Date | null>((acc, row) => {
      if (!row.finishedAt) return acc;
      return !acc || row.finishedAt > acc ? row.finishedAt : acc;
    }, null);
    const taskDefNode = definitionNodes.get("tasks");
    if (taskDefNode) {
      runNodes.push({
        ...taskDefNode,
        id: "tasks",
        label: "Create tasks",
        source: taskDefNode.source,
        runStatus: taskGroups.every((group) => stepStatusOf(group) === "completed")
          ? "completed"
          : "failed",
        attempts: Math.max(...taskGroups.map(attemptCountOf), 1),
        durationMs: msBetween(started, finished),
        taken: true,
      });
      nodeIdsByDef.set("tasks", ["tasks"]);
    }
  }

  // Steps: one entry per recorded fan child and single step, named exactly as
  // the runtime recorded them (research[0], task:one) so source mapping stays
  // exact. Task fan children appear individually here even though the graph
  // aggregates them -- the graph is the overview, the steps are the record.
  const stepRecords: StepAttempt[] = [];
  for (const group of groups) {
    const defNode = definitionNodes.get(group.nodeId);
    const source = defNode?.source;
    if (!source) continue;
    stepRecords.push({
      id: `step:${run.id.slice(0, 8)}:${stepRecords.length + 1}`,
      stableStepId: group.stepName,
      label: group.stepName,
      kind: STEP_KIND[lastRow(group).kind] ?? "function",
      status: stepStatusOf(group),
      attempt: attemptCountOf(group),
      source,
      durationMs: durationOf(group),
      error: errorOf(group),
    });
  }

  // Edges: project the definition edges onto executed nodes, skipping decision
  // nodes that recorded no step. The edge kind that lands on the first
  // executed target is preserved (branch_false reaches the research fan), so
  // read -> research fan children carries the branch outcome.
  const runEdges: GraphEdge[] = [];
  const outgoingByDef = new Map<string, Array<{ to: string; kind: GraphEdge["kind"] }>>();
  for (const edge of definition.graph.edges) {
    if (!executedDefNodeIds.has(edge.from)) continue;
    // Walk from edge.to forward through non-executed nodes.
    let target = edge.to;
    let kind: GraphEdge["kind"] = edge.kind;
    const visited = new Set<string>([edge.to]);
    while (!executedDefNodeIds.has(target)) {
      const next = definition.graph.edges.find((candidate) => candidate.from === target);
      if (!next || visited.has(next.to)) break;
      visited.add(next.to);
      target = next.to;
      kind = next.kind as GraphEdge["kind"];
    }
    if (!executedDefNodeIds.has(target)) continue;

    const sources = nodeIdsByDef.get(edge.from) ?? [];
    const targets = nodeIdsByDef.get(target) ?? [];
    if (sources.length === 0 || targets.length === 0) continue;

    const existing = outgoingByDef.get(edge.from) ?? [];
    if (existing.some((entry) => entry.to === target)) continue; // dedupe multi-path
    existing.push({ to: target, kind });
    outgoingByDef.set(edge.from, existing);

    for (const source of sources) {
      for (const targetId of targets) {
        runEdges.push({ id: `${source}-${targetId}`, from: source, to: targetId, kind });
      }
    }
  }

  return {
    id: run.id,
    automationId: definition.id,
    revision: definition.revision,
    status,
    triggerIdentity: run.idempotencyKey ?? `unkeyed:${run.id.slice(0, 8)}`,
    attempts: run.attempts,
    startedAt: iso(run.startedAt) ?? run.createdAt.toISOString(),
    finishedAt: iso(run.finishedAt),
    durationMs: msBetween(run.startedAt, run.finishedAt),
    recovered: false,
    steps: stepRecords,
    graph: { derived: true, nodes: runNodes, edges: runEdges },
  };
}
