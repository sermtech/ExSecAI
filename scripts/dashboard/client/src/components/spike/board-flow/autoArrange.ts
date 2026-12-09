import dagre from '@dagrejs/dagre';

import type { BoardCard, BoardEdge } from './types';

/**
 * Pure layout, adapted from the deleted `learn/autoArrange.ts`. Two changes:
 * left-to-right rather than top-to-bottom, because a mind map reads outward from
 * a root rather than down a syllabus, and `size` is read defensively since a
 * resized card owns its own dimensions now.
 *
 * Returns NEW cards; never mutates the input.
 */
export function autoArrange(cards: BoardCard[], edges: BoardEdge[]): BoardCard[] {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: 'LR', nodesep: 44, ranksep: 110, marginx: 40, marginy: 40 });
  g.setDefaultEdgeLabel(() => ({}));

  for (const c of cards) g.setNode(c.id, { width: c.size.w, height: c.size.h });
  for (const e of edges) if (g.hasNode(e.source) && g.hasNode(e.target)) g.setEdge(e.source, e.target);

  dagre.layout(g);

  return cards.map((c) => {
    const n = g.node(c.id);
    // dagre centres a node; react-flow positions its top-left.
    return { ...c, position: { x: Math.round(n.x - c.size.w / 2), y: Math.round(n.y - c.size.h / 2) } };
  });
}
