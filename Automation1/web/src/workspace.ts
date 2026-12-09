import type { GraphNode } from "./contracts.js";

export function sourceLineToNodeId(nodes: GraphNode[], line: number): string | undefined {
  return nodes.find((node) => node.source.line === line)?.id;
}

export function nodeIdToSourceLine(nodes: GraphNode[], nodeId: string): number | undefined {
  return nodes.find((node) => node.id === nodeId)?.source.line;
}