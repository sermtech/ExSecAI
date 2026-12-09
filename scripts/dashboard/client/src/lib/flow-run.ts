/**
 * What the node view reads out of a recorded run: the status of each card, the
 * nodes that feed a node and what each sent, and what the node emitted.
 *
 * Pure, so the rules are tested without a canvas. Two of them carry weight:
 *
 * - ONLY DATA EDGES ARE INPUTS. `main` and `error` carry a value from one node to
 *   the next (`execute.ts#flowEdges`); an attachment edge (`model`, `tool`, ...)
 *   binds configuration and carries nothing. Listing one as an input would show
 *   an empty pane for a node that received plenty.
 * - ABSENT IS NULL. A source the run never recorded -- not reached, or a run
 *   written before outputs were captured -- is `entry: null`, which the pane
 *   renders as "not recorded". An empty value would read as "sent nothing".
 */
import type { AutomationRun, FlowEdgeKind, FlowGraph, FlowNode, RunNodeStatus } from './types';

export type RunOutputEntry = NonNullable<AutomationRun['outputs']>['nodes'][string];

export interface NodeInput {
  from: string;
  fromLabel: string;
  edgeKind: FlowEdgeKind;
  /** The source port the edge leaves by -- `1` on an error edge, a branch's chosen output. */
  port: number;
  entry: RunOutputEntry | null;
}

/** The edge kinds that carry a value, mirroring `execute.ts#flowEdges`. */
const DATA_EDGES: ReadonlySet<FlowEdgeKind> = new Set<FlowEdgeKind>(['main', 'error']);

/**
 * Status per TOP-LEVEL node. A nested key (`phase/inner`) belongs to a subgraph
 * the canvas draws as one card, whose own key carries the subgraph's status.
 */
export function runStatuses(run: AutomationRun | null): Record<string, RunNodeStatus> {
  if (!run) return {};
  const out: Record<string, RunNodeStatus> = {};
  for (const [key, rec] of Object.entries(run.record.nodes)) {
    if (!key.includes('/')) out[key] = rec.status;
  }
  return out;
}

/**
 * A run's nodes in the order they RAN. `record.nodes` is keyed in the graph's
 * declaration order (the executor pre-creates every key), so listing it as is
 * shows the diagram, not the run. Sorted by when each node started -- its first
 * `startedAt`, else the time it settled -- with a node that never ran last; equal
 * stamps and unstamped nodes keep declaration order (the sort is stable).
 * Nested keys are returned too; the caller filters what it draws.
 */
export function executionOrder(run: AutomationRun): Array<[string, AutomationRun['record']['nodes'][string]]> {
  const stamp = (rec: AutomationRun['record']['nodes'][string]): string | null => rec.startedAt ?? rec.completedAt;
  return Object.entries(run.record.nodes).sort(([, a], [, b]) => {
    const sa = stamp(a);
    const sb = stamp(b);
    if (sa === sb) return 0;
    if (sa === null) return 1;
    if (sb === null) return -1;
    return sa < sb ? -1 : 1;
  });
}

export function nodeInputs(graph: FlowGraph, nodeId: string, run: AutomationRun | null): NodeInput[] {
  const labels = new Map(graph.nodes.map((n) => [n.id, n.label]));
  return graph.edges
    .filter((e) => e.to === nodeId && DATA_EDGES.has(e.kind))
    .map((e) => ({
      from: e.from,
      fromLabel: labels.get(e.from) ?? e.from,
      edgeKind: e.kind,
      port: e.port,
      entry: run?.outputs?.nodes[e.from] ?? null,
    }));
}

export function nodeOutput(run: AutomationRun | null, nodeId: string): RunOutputEntry | null {
  return run?.outputs?.nodes[nodeId] ?? null;
}

/**
 * Is this node an AGENT step -- the typed `agent` node, or a hand-built step that
 * declares `config.agent`? Only these start a full session when a preview passes
 * `agents: true`; the model-call nodes (`write`, `decide`) are `llm: true`'s.
 */
export function runsAgent(node: FlowNode): boolean {
  if (node.kind !== 'step') return false;
  if (node.type === 'agent') return true;
  const agent = node.config?.['agent'];
  return typeof agent === 'object' && agent !== null && !Array.isArray(agent);
}

export interface WouldSend {
  /** `model` = caps.llm.ask, `decide` = caps.llm.choose, `agent` = an agent session. */
  kind: 'model' | 'decide' | 'agent';
  prompt: string;
  choices: string[] | null;
  /** True when the preview really made the call (`--llm` / `--agents`), false when it only captured it. */
  real: boolean;
  detail: string | null;
}

/**
 * The RENDERED prompts a PREVIEW run would send from one node, from the run's
 * journal. A node's settings hold the TEMPLATE; only the run knows the text after
 * its inputs were filled in. Empty for a live run (not captured), a preview
 * recorded before journals, and a node that made no such call.
 */
export function wouldSend(run: AutomationRun | null, nodeKey: string): WouldSend[] {
  if (!run || run.source !== 'preview' || !run.journal) return [];
  const j = run.journal;
  const out: WouldSend[] = [];
  for (const l of j.llmCalls ?? []) {
    if (l.node !== nodeKey) continue;
    out.push({ kind: l.kind === 'choose' ? 'decide' : 'model', prompt: l.prompt, choices: l.choices, real: l.real, detail: l.model });
  }
  const agent = (a: NonNullable<typeof j.agents>[number], real: boolean) => {
    if (a.node !== nodeKey) return;
    out.push({ kind: 'agent', prompt: a.prompt, choices: null, real, detail: [a.harness, a.access].filter(Boolean).join(' / ') || null });
  };
  for (const a of j.agents ?? []) agent(a, false);
  for (const a of j.agentRuns ?? []) agent(a, true);
  return out;
}
