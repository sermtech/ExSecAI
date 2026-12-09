import { Graph, layout as applyLayout } from "@dagrejs/dagre";
import type { Edge, Node } from "@xyflow/react";
import type { GraphEdge, GraphNode } from "./contracts.js";

const nodeWidth = 190;
const nodeHeight = 92;

export interface FlowNodeData extends Record<string, unknown> {
  node: GraphNode;
  selectedId?: string;
}

export type RunStepNode = Node<FlowNodeData, "runStep">;

export interface DerivedGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

function sourceLabel(node: GraphNode): string {
  return `source line ${node.source.line}`;
}

/**
 * Layout is DERIVED, never stored: Dagre computes positions from the node and
 * edge list at render time. Every flow node keeps its source span in
 * data.node.source. The result is intentionally read-only: no node-change
 * callbacks, no connectable handles, no drag.
 */
export function toFlowGraph(graph: DerivedGraph): {
  nodes: Array<RunStepNode>;
  edges: Edge[];
} {
  const layout = new Graph({ multigraph: true });
  layout.setGraph({ rankdir: "LR", nodesep: 62, ranksep: 82, marginx: 36, marginy: 36 });
  layout.setDefaultEdgeLabel(() => ({}));

  for (const node of graph.nodes) {
    layout.setNode(node.id, { width: nodeWidth, height: nodeHeight });
  }
  for (const edge of graph.edges) {
    layout.setEdge(edge.from, edge.to, {}, edge.id);
  }
  applyLayout(layout);

  const nodes = graph.nodes.map((node) => {
    const position = layout.node(node.id);
    return {
      id: node.id,
      type: "runStep" as const,
      position: { x: position.x - nodeWidth / 2, y: position.y - nodeHeight / 2 },
      data: { node: { ...node, label: `${node.label} | ${sourceLabel(node)}` } },
      draggable: false,
      connectable: false,
      selectable: true,
    };
  });

  // Layout edges with dark-theme tones (wait = amber, sequence = lime-green)
  const edges = graph.edges.map((edge: GraphEdge) => ({
    id: edge.id,
    source: edge.from,
    target: edge.to,
    type: "smoothstep",
    animated: false,
    selectable: false,
    style: { stroke: edge.kind === "wait" ? "#eab308" : "#4ade80", strokeWidth: 1.6, opacity: 0.75 },
  }));

  return { nodes, edges };
}

/**
 * Pure resolver for graph-node click mapping. Exact step id wins, then
 * `id[index]` child of a grouped node. Unknown ids resolve to undefined so a
 * misclick never selects the wrong node.
 */
export function selectStepForNode(
  nodes: GraphNode[],
  clickId: string,
): GraphNode | undefined {
  const exact = nodes.find((node) => node.id === clickId);
  if (exact) return exact;

  const childMatch = clickId.match(/^(.*?)\[(\d+)\]$/);
  if (childMatch) {
    return nodes.find((node) => node.id === childMatch[1]);
  }

  return undefined;
}