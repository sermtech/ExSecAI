import type { FlowGraph, FlowNode } from '../../lib/types';

/**
 * THE PHONE STEPS LIST'S ORDER: the graph's flow nodes grouped by depth -- the
 * longest path from a node with no flow input -- which is how the canvas lays
 * them out top to bottom. Only `main` and `error` edges are flow (an attachment
 * edge carries configuration, the same rule `flow-run.ts` keeps). Attachments and
 * notes are not steps, so they come back apart in `aside`, in declaration order.
 * Nothing is ever dropped: a node on a cycle, which has no depth, joins one
 * final level after everything that could be ordered.
 */
export function stepLevels(graph: FlowGraph): { levels: FlowNode[][]; aside: FlowNode[] } {
  const isStep = (n: FlowNode) => n.kind !== 'note' && n.kind !== 'attachment';
  const steps = graph.nodes.filter(isStep);
  const aside = graph.nodes.filter((n) => !isStep(n));
  const ids = new Set(steps.map((n) => n.id));
  const flow = graph.edges.filter((e) => (e.kind === 'main' || e.kind === 'error') && ids.has(e.from) && ids.has(e.to) && e.from !== e.to);

  const indegree = new Map(steps.map((n) => [n.id, 0]));
  for (const e of flow) indegree.set(e.to, (indegree.get(e.to) ?? 0) + 1);
  const depth = new Map<string, number>();
  const queue = steps.filter((n) => indegree.get(n.id) === 0).map((n) => n.id);
  for (const id of queue) depth.set(id, 0);
  while (queue.length > 0) {
    const id = queue.shift() as string;
    for (const e of flow) {
      if (e.from !== id) continue;
      depth.set(e.to, Math.max(depth.get(e.to) ?? 0, (depth.get(id) ?? 0) + 1));
      const left = (indegree.get(e.to) ?? 0) - 1;
      indegree.set(e.to, left);
      if (left === 0) queue.push(e.to);
    }
  }

  const levels: FlowNode[][] = [];
  const unordered: FlowNode[] = [];
  for (const n of steps) {
    // A node whose inputs never all settled is on (or after) a cycle.
    if ((indegree.get(n.id) ?? 0) > 0) { unordered.push(n); continue; }
    const d = depth.get(n.id) ?? 0;
    (levels[d] ??= []).push(n);
  }
  const ordered = levels.filter((l) => l !== undefined);
  if (unordered.length > 0) ordered.push(unordered);
  return { levels: ordered, aside };
}
