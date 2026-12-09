import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryGraph } from '../scripts/core/memory-graph.js';

describe('MemoryGraph', () => {
  let graph;

  beforeEach(() => {
    graph = new MemoryGraph();
  });

  describe('buildFromData', () => {
    it('adds entity nodes to the graphology graph', () => {
      graph.buildFromData(
        [{ entity_id: 'john', entity_name: 'John', entity_type: 'person', description: 'A person', mention_count: 1 }],
        []
      );
      assert.equal(graph.graph.order, 1); // 1 node
      assert.ok(graph.graph.hasNode('john'));
    });

    it('adds relationship edges', () => {
      graph.buildFromData(
        [
          { entity_id: 'john', entity_name: 'John', entity_type: 'person', description: '', mention_count: 1 },
          { entity_id: 'acme', entity_name: 'Acme', entity_type: 'organization', description: '', mention_count: 1 },
        ],
        [{ source_entity: 'John', target_entity: 'Acme', keywords: 'works_at', description: 'employed', weight: 1.0 }]
      );
      assert.equal(graph.graph.size, 1); // 1 edge
    });

    it('auto-creates nodes for relationship endpoints not in entities list', () => {
      graph.buildFromData([], [
        { source_entity: 'Unknown A', target_entity: 'Unknown B', keywords: 'related', description: '', weight: 1.0 },
      ]);
      assert.equal(graph.graph.order, 2);
    });

    it('handles empty data', () => {
      graph.buildFromData([], []);
      assert.equal(graph.graph.order, 0);
      assert.equal(graph.graph.size, 0);
    });
  });

  describe('getNeighbors', () => {
    beforeEach(() => {
      graph.buildFromData(
        [
          { entity_id: 'a', entity_name: 'A', entity_type: 'concept', description: '', mention_count: 1 },
          { entity_id: 'b', entity_name: 'B', entity_type: 'concept', description: '', mention_count: 1 },
          { entity_id: 'c', entity_name: 'C', entity_type: 'concept', description: '', mention_count: 1 },
          { entity_id: 'd', entity_name: 'D', entity_type: 'concept', description: '', mention_count: 1 },
        ],
        [
          { source_entity: 'A', target_entity: 'B', keywords: 'related', description: '', weight: 1.0 },
          { source_entity: 'B', target_entity: 'C', keywords: 'related', description: '', weight: 1.0 },
          { source_entity: 'C', target_entity: 'D', keywords: 'related', description: '', weight: 1.0 },
        ]
      );
    });

    it('returns direct neighbors at hop 1', () => {
      const neighbors = graph.getNeighbors('a', 1);
      const ids = neighbors.map(n => n.entity_id);
      assert.ok(ids.includes('b'));
      assert.ok(!ids.includes('c'));
    });

    it('returns 2-hop neighbors', () => {
      const neighbors = graph.getNeighbors('a', 2);
      const ids = neighbors.map(n => n.entity_id);
      assert.ok(ids.includes('b'));
      assert.ok(ids.includes('c'));
      assert.ok(!ids.includes('d'));
    });

    it('returns empty for unknown node', () => {
      const neighbors = graph.getNeighbors('zzz', 1);
      assert.equal(neighbors.length, 0);
    });
  });

  describe('getEdgesForEntity', () => {
    beforeEach(() => {
      graph.buildFromData(
        [
          { entity_id: 'a', entity_name: 'A', entity_type: 'concept', description: '', mention_count: 1 },
          { entity_id: 'b', entity_name: 'B', entity_type: 'concept', description: '', mention_count: 1 },
          { entity_id: 'c', entity_name: 'C', entity_type: 'concept', description: '', mention_count: 1 },
        ],
        [
          { source_entity: 'A', target_entity: 'B', keywords: 'supports', description: 'A supports B', weight: 2.0 },
          { source_entity: 'A', target_entity: 'C', keywords: 'contradicts', description: 'A contradicts C', weight: 1.0 },
        ]
      );
    });

    it('returns all edges for a node', () => {
      const edges = graph.getEdgesForEntity('a');
      assert.equal(edges.length, 2);
    });

    it('sorts edges by (endpoint_degree_sum, weight) descending', () => {
      const edges = graph.getEdgesForEntity('a');
      // A has degree 2, B has degree 1, C has degree 1
      // Edge A-B: degree_sum=3, weight=2. Edge A-C: degree_sum=3, weight=1
      assert.equal(edges[0].weight, 2.0); // higher weight first when degree_sum equal
    });

    it('returns empty for unknown node', () => {
      assert.deepEqual(graph.getEdgesForEntity('zzz'), []);
    });
  });

  describe('findShortestPath', () => {
    beforeEach(() => {
      graph.buildFromData(
        [
          { entity_id: 'a', entity_name: 'A', entity_type: 'concept', description: '', mention_count: 1 },
          { entity_id: 'b', entity_name: 'B', entity_type: 'concept', description: '', mention_count: 1 },
          { entity_id: 'c', entity_name: 'C', entity_type: 'concept', description: '', mention_count: 1 },
          { entity_id: 'd', entity_name: 'D', entity_type: 'concept', description: '', mention_count: 1 },
        ],
        [
          { source_entity: 'A', target_entity: 'B', keywords: 'k1', description: 'd1', weight: 1.0 },
          { source_entity: 'B', target_entity: 'C', keywords: 'k2', description: 'd2', weight: 1.0 },
          { source_entity: 'C', target_entity: 'D', keywords: 'k3', description: 'd3', weight: 1.0 },
        ]
      );
    });

    it('finds shortest path between connected nodes', () => {
      const path = graph.findShortestPath('a', 'd');
      assert.ok(path);
      assert.equal(path.nodes.length, 4);
      assert.deepEqual(path.nodes.map(n => n.entity_id), ['a', 'b', 'c', 'd']);
      assert.equal(path.edges.length, 3);
    });

    it('finds direct path between neighbors', () => {
      const path = graph.findShortestPath('a', 'b');
      assert.ok(path);
      assert.equal(path.nodes.length, 2);
      assert.equal(path.edges.length, 1);
    });

    it('returns null for disconnected nodes', () => {
      graph.buildFromData(
        [{ entity_id: 'isolated', entity_name: 'Isolated', entity_type: 'concept', description: '', mention_count: 1 }],
        []
      );
      const path = graph.findShortestPath('a', 'isolated');
      assert.equal(path, null);
    });

    it('returns null for unknown nodes', () => {
      assert.equal(graph.findShortestPath('zzz', 'a'), null);
    });
  });

  describe('getStats', () => {
    it('returns correct counts', () => {
      graph.buildFromData(
        [
          { entity_id: 'a', entity_name: 'A', entity_type: 'person', description: '', mention_count: 1 },
          { entity_id: 'b', entity_name: 'B', entity_type: 'concept', description: '', mention_count: 1 },
        ],
        [{ source_entity: 'A', target_entity: 'B', keywords: 'k', description: '', weight: 1 }]
      );
      const stats = graph.getStats();
      assert.equal(stats.nodeCount, 2);
      assert.equal(stats.edgeCount, 1);
      assert.ok(stats.entityTypes.person === 1);
      assert.ok(stats.entityTypes.concept === 1);
    });

    it('returns zeros for empty graph', () => {
      const stats = graph.getStats();
      assert.equal(stats.nodeCount, 0);
      assert.equal(stats.edgeCount, 0);
    });
  });

  describe('roundRobinMerge', () => {
    it('interleaves two arrays', () => {
      const merged = MemoryGraph.roundRobinMerge(
        [{ id: 'a1' }, { id: 'a2' }, { id: 'a3' }],
        [{ id: 'b1' }, { id: 'b2' }],
        e => e.id
      );
      assert.deepEqual(merged.map(e => e.id), ['a1', 'b1', 'a2', 'b2', 'a3']);
    });

    it('deduplicates by key', () => {
      const merged = MemoryGraph.roundRobinMerge(
        [{ id: 'x' }, { id: 'y' }],
        [{ id: 'y' }, { id: 'z' }],
        e => e.id
      );
      assert.equal(merged.length, 3);
      assert.deepEqual(merged.map(e => e.id), ['x', 'y', 'z']);
    });

    it('handles empty arrays', () => {
      assert.deepEqual(MemoryGraph.roundRobinMerge([], [], e => e.id), []);
      assert.deepEqual(MemoryGraph.roundRobinMerge([{ id: 'a' }], [], e => e.id).map(e => e.id), ['a']);
    });
  });
});
