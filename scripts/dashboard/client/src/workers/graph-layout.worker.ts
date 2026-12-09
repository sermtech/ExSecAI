import Graph from 'graphology';
import forceAtlas2 from 'graphology-layout-forceatlas2';

interface WorkerNode {
  id: string;
  size: number;
  color: string;
  label: string;
  entity_type: string;
  description?: string;
  mention_count: number;
  degree: number;
}

interface WorkerEdge {
  source: string;
  target: string;
  attrs: {
    keywords?: string;
    description?: string;
    weight: number;
    size: number;
    color: string;
  };
}

interface WorkerInput {
  nodes: WorkerNode[];
  edges: WorkerEdge[];
  layoutKey: number;
}

self.onmessage = (e: MessageEvent<WorkerInput>) => {
  const { nodes, edges, layoutKey } = e.data;

  const g = new Graph({ type: 'undirected', multi: false });

  for (const node of nodes) {
    g.addNode(node.id, {
      ...node,
      x: (Math.random() - 0.5) * 100,
      y: (Math.random() - 0.5) * 100,
    });
  }

  for (const edge of edges) {
    if (g.hasNode(edge.source) && g.hasNode(edge.target) && !g.hasEdge(edge.source, edge.target)) {
      g.addEdge(edge.source, edge.target, edge.attrs);
    }
  }

  const order = g.order;
  if (order > 0) {
    const settings = forceAtlas2.inferSettings(g);
    settings.barnesHutOptimize = order > 500;
    settings.scalingRatio = 4;
    settings.gravity = 0.5;
    const iterations = order < 500 ? 150 : order < 2000 ? 80 : 50;
    forceAtlas2.assign(g, { iterations, settings });
  }

  const positions: Record<string, { x: number; y: number }> = {};
  g.forEachNode((node, attrs) => {
    positions[node] = { x: attrs.x as number, y: attrs.y as number };
  });

  self.postMessage({ positions, layoutKey });
};
