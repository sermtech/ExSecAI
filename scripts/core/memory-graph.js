/**
 * MemoryGraph -- In-memory knowledge graph built on graphology.
 *
 * Provides:
 *   - Graph construction from entity/relationship arrays
 *   - Neighbor traversal (N-hop)
 *   - Edge retrieval sorted by (degree_sum, weight) like LightRAG
 *   - Shortest path queries
 *   - Round-robin merge for dual-level retrieval
 *   - Graph statistics
 */
import Graph from 'graphology';
import { bfsFromNode } from 'graphology-traversal';
import { bidirectional as dijkstraBidirectional } from 'graphology-shortest-path/dijkstra.js';
import { createDijkstraIndexedBrandes } from 'graphology-shortest-path/indexed-brandes.js';
import { normalizeEntityId } from './entity-extractor.js';

/**
 * Source nodes sampled by approxBetweenness. A graph with no more nodes than
 * this gets the EXACT measure.
 */
export const BETWEENNESS_PIVOTS = 256;

/**
 * Normalized betweenness centrality from Brandes runs on `pivots` evenly spaced
 * source nodes, scaled by N / pivots (the standard pivot-sampling estimate).
 * Same node index, edge weights ('weight') and normalization as
 * `graphology-metrics/centrality/betweenness`: each run below is
 * graphology-shortest-path's `createDijkstraIndexedBrandes` step for step (same
 * pop order, sigma, predecessor order and visit order) and the accumulation is
 * graphology-metrics' loop -- with every node as a pivot the result is identical.
 *
 * WHY: the exact measure is O(V*E). On the live graph (14,326 nodes / 32,114
 * edges, 2026-10-27) it ran for minutes inside the memory host, whose READ calls
 * have a 10 s deadline, so /graph/analysis always answered 500 and every read
 * queued behind it timed out too (LIBB-04). Deterministic pivots keep repeated
 * analyses stable.
 *
 * WHY flat typed arrays instead of calling graphology's routine: it allocates a
 * 4-item array per heap push and a predecessor array per node per run, and
 * orders its heap through a generic comparator. At live size that was 4-5 s of
 * the 256 pivots (--cpu-prof 2026-11-25, a 3.9 s run: brandes 1.2 s, heap sift
 * 1.2 s, GC 0.5 s, comparator 0.3 s); this loop takes 1.3-1.5 s on that graph.
 * analyzeCommunities and analyzeImpact each pay it.
 * @param {import('graphology').default} graph
 * @param {{ pivots?: number }} [opts]
 * @returns {Record<string, number>}
 */
export function approxBetweenness(graph, { pivots = BETWEENNESS_PIVOTS } = {}) {
  const N = graph.order;
  // graphology's own index: its node numbering, neighbor order and coerced
  // weights. `any`: the shipped typings omit the routine's `index`.
  const index = /** @type {any} */ (createDijkstraIndexedBrandes(graph, 'weight')).index;
  const neighborhood = index.neighborhood;
  const weights = index.weights;
  const starts = index.starts;
  const M = starts[N];

  // Predecessors of w live in predBuf[predStart[w] .. + predLen[w]). A run adds
  // at most one per neighborhood entry that points at w, so that count is its
  // slice's length.
  const predStart = new Int32Array(N + 1);
  for (let j = 0; j < M; j++) predStart[neighborhood[j] + 1]++;
  for (let i = 0; i < N; i++) predStart[i + 1] += predStart[i];
  const predBuf = new Int32Array(M);
  const predLen = new Int32Array(N);

  // Binary min-heap of push ids ordered by (cost, push id). graphology's heap
  // comparator orders by (cost, push counter, ...) and the counter is unique,
  // so both pop the same sequence. A run pushes once for the source and at
  // most once per neighborhood entry.
  const itemCost = new Float64Array(M + 1);
  const itemPred = new Int32Array(M + 1);
  const itemNode = new Int32Array(M + 1);
  const heap = new Int32Array(M + 1);
  let heapSize = 0;
  let pushes = 0;
  const push = (cost, pred, node) => {
    const id = pushes++;
    itemCost[id] = cost;
    itemPred[id] = pred;
    itemNode[id] = node;
    let i = heapSize++;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      const p = heap[parent];
      const pc = itemCost[p];
      if (pc < cost || (pc === cost && p < id)) break;
      heap[i] = p;
      i = parent;
    }
    heap[i] = id;
  };
  const pop = () => {
    const top = heap[0];
    const last = heap[--heapSize];
    const lastCost = itemCost[last];
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= heapSize) break;
      const r = c + 1;
      if (r < heapSize) {
        const rc = itemCost[heap[r]];
        const lc = itemCost[heap[c]];
        if (rc < lc || (rc === lc && heap[r] < heap[c])) c = r;
      }
      const child = heap[c];
      const cc = itemCost[child];
      if (lastCost < cc || (lastCost === cc && last < child)) break;
      heap[i] = child;
      i = c;
    }
    if (heapSize > 0) heap[i] = last;
    return top;
  };

  // S: visit order. Like graphology's FixedStack, slots past sSize keep stale
  // ids between runs (the delta reset below reads one of them).
  const S = new Int32Array(N);
  let sSize = 0;
  const sigma = new Uint32Array(N); // Uint32 as in graphology, so it wraps alike
  const D = new Float64Array(N);
  const seen = new Float64Array(N);
  const delta = new Float64Array(N);
  const centralities = new Float64Array(N);
  const k = Math.min(pivots, N);
  for (let p = 0; p < k; p++) {
    const source = Math.floor((p * N) / k);

    // Dijkstra-Brandes from source (createDijkstraIndexedBrandes).
    sigma.fill(0);
    D.fill(-1);
    seen.fill(-1);
    predLen.fill(0);
    sigma[source] = 1;
    seen[source] = 0;
    pushes = 0;
    push(0, source, source);
    while (heapSize !== 0) {
      const item = pop();
      const v = itemNode[item];
      if (D[v] !== -1) continue;
      const dist = itemCost[item];
      S[sSize++] = v;
      D[v] = dist;
      sigma[v] += sigma[itemPred[item]];
      for (let j = starts[v], stop = starts[v + 1]; j < stop; j++) {
        const w = neighborhood[j];
        const cost = dist + weights[j];
        if (D[w] === -1 && (seen[w] === -1 || cost < seen[w])) {
          seen[w] = cost;
          push(cost, v, w);
          sigma[w] = 0;
          predBuf[predStart[w]] = v;
          predLen[w] = 1;
        } else if (cost === seen[w]) {
          sigma[w] += sigma[v];
          predBuf[predStart[w] + predLen[w]++] = v;
        }
      }
    }

    // Accumulation (graphology-metrics). Its reset clears S[1..sSize]: the
    // source S[0] is skipped and S[sSize] is a stale slot (none past the end).
    for (let i = 1; i <= sSize && i < N; i++) delta[S[i]] = 0;
    while (sSize !== 0) {
      const w = S[--sSize];
      const coefficient = (1 + delta[w]) / sigma[w];
      for (let i = predStart[w], end = i + predLen[w]; i < end; i++) {
        const v = predBuf[i];
        delta[v] += sigma[v] * coefficient;
      }
      if (w !== source) centralities[w] += delta[w];
    }
  }
  if (N > 2) {
    const scale = (k === N ? 1 : N / k) * (1 / ((N - 1) * (N - 2)));
    for (let i = 0; i < N; i++) centralities[i] *= scale;
  }
  return index.collect(centralities);
}

// Edge type weights: lower = stronger relationship (dijkstra minimizes cost)
export const EDGE_WEIGHTS = {
  co_occurs: 5.0,
  subtopic_of: 3.0,
  mentions: 2.5,
  references: 2.0,
  located_in: 2.0,
  works_at: 1.5,
  member_of: 1.5,
  related_to: 1.0,
  manual: 0.5,
};

export class MemoryGraph {
  constructor() {
    this.graph = new Graph({ type: 'undirected', multi: false });
    this._entityIndex = new Map(); // entity_id -> entity data
  }

  /**
   * Build the graph from arrays of entities and relationships.
   * Clears any existing graph data first.
   *
   * @param {Array} entities - [{ entity_id, entity_name, entity_type, description, mention_count }]
   * @param {Array} relationships - [{ source_entity, target_entity, keywords, description, weight }]
   */
  buildFromData(entities, relationships) {
    this.graph.clear();
    this._entityIndex.clear();

    // Add entity nodes
    for (const e of entities) {
      const id = e.entity_id || normalizeEntityId(e.entity_name);
      if (!id) continue;
      this._entityIndex.set(id, e);
      if (!this.graph.hasNode(id)) {
        this.graph.addNode(id, {
          entity_name: e.entity_name,
          entity_type: e.entity_type,
          description: e.description || '',
          mention_count: e.mention_count || 0,
          sources: typeof e.sources === 'string' ? e.sources : JSON.stringify(e.sources || []),
          extraction_method: e.extraction_method || 'rule',
          // Temporal validity ('' = unset sentinel) -- kept on graphology
          // nodes so rebuilds do not strip supersession state.
          last_seen: e.last_seen || '',
          valid_until: e.valid_until || '',
          superseded_by: e.superseded_by || '',
        });
      }
    }

    // Add relationship edges
    for (const r of relationships) {
      const srcId = normalizeEntityId(r.source_entity);
      const tgtId = normalizeEntityId(r.target_entity);
      if (!srcId || !tgtId || srcId === tgtId) continue;

      // Auto-create nodes for endpoints not in entities list
      if (!this.graph.hasNode(srcId)) {
        this.graph.addNode(srcId, {
          entity_name: r.source_entity,
          entity_type: 'unknown',
          description: '',
          mention_count: 0,
          sources: '[]',
          extraction_method: 'rule',
          last_seen: '',
          valid_until: '',
          superseded_by: '',
        });
      }
      if (!this.graph.hasNode(tgtId)) {
        this.graph.addNode(tgtId, {
          entity_name: r.target_entity,
          entity_type: 'unknown',
          description: '',
          mention_count: 0,
          sources: '[]',
          extraction_method: 'rule',
          last_seen: '',
          valid_until: '',
          superseded_by: '',
        });
      }

      // For undirected graph, normalize edge key
      const edgeKey = srcId < tgtId ? `${srcId}||${tgtId}` : `${tgtId}||${srcId}`;

      // Determine edge_type: use explicit field, or derive from first keyword
      const edgeType = r.edge_type || r.keywords?.split(',')[0]?.trim() || 'co_occurs';
      const sourceFile = typeof r.source_file === 'string' ? r.source_file : JSON.stringify(r.source_file || []);

      if (!this.graph.hasEdge(edgeKey)) {
        this.graph.addEdgeWithKey(edgeKey, srcId, tgtId, {
          keywords: r.keywords || '',
          description: r.description || '',
          weight: r.weight || 1.0,
          edge_type: edgeType,
          source_file: sourceFile,
          // Temporal validity ('' = unset). Kept on the edge so graphSearch can
          // time-travel/filter and rebuilds do not strip supersession state.
          valid_from: r.valid_from || '',
          valid_to: r.valid_to || '',
          superseded_by: r.superseded_by || '',
        });
      } else {
        // Merge: add weight, union keywords, union source_file, keep most specific edge_type
        const existing = this.graph.getEdgeAttributes(edgeKey);
        const kwSet = new Set([
          ...existing.keywords.split(',').map(k => k.trim()).filter(Boolean),
          ...(r.keywords || '').split(',').map(k => k.trim()).filter(Boolean),
        ]);
        // Union source files
        const sfSet = new Set();
        try { for (const f of JSON.parse(existing.source_file || '[]')) sfSet.add(f); } catch { sfSet.add(existing.source_file); }
        try { for (const f of JSON.parse(sourceFile || '[]')) sfSet.add(f); } catch { sfSet.add(sourceFile); }
        // Keep most specific (lowest weight) edge type
        const existingW = EDGE_WEIGHTS[existing.edge_type] ?? 3.0;
        const newW = EDGE_WEIGHTS[edgeType] ?? 3.0;
        this.graph.setEdgeAttribute(edgeKey, 'weight', existing.weight + (r.weight || 1.0));
        this.graph.setEdgeAttribute(edgeKey, 'keywords', [...kwSet].sort().join(', '));
        this.graph.setEdgeAttribute(edgeKey, 'source_file', JSON.stringify([...sfSet]));
        if (newW < existingW) {
          this.graph.setEdgeAttribute(edgeKey, 'edge_type', edgeType);
        }
        // Temporal: keep the first-seen valid_from; NEVER clear a set
        // valid_to/superseded_by when a second source re-asserts the edge.
        if (!existing.valid_from && r.valid_from) this.graph.setEdgeAttribute(edgeKey, 'valid_from', r.valid_from);
        if (!existing.valid_to && r.valid_to) this.graph.setEdgeAttribute(edgeKey, 'valid_to', r.valid_to);
        if (!existing.superseded_by && r.superseded_by) this.graph.setEdgeAttribute(edgeKey, 'superseded_by', r.superseded_by);
      }
    }
  }

  /**
   * Get entity data by ID from the internal index.
   * @param {string} entityId - Normalized entity ID
   * @returns {object|null} Entity data or null
   */
  getEntityData(entityId) {
    return this._entityIndex.get(entityId) || null;
  }

  /**
   * Get N-hop neighbors of an entity.
   *
   * @param {string} entityId - Normalized entity ID
   * @param {number} hops - Max traversal depth (default 1)
   * @returns {Array} Neighbor entity data objects (excludes the source node)
   */
  getNeighbors(entityId, hops = 1, asOfPredicate = null) {
    if (!this.graph.hasNode(entityId)) return [];

    // asOf-aware traversal: only cross edges the predicate accepts (active at
    // the query time). Manual level-by-level BFS so an expired edge prunes the
    // path ACROSS it -- graphology's bfsFromNode visits nodes, not edges, so it
    // cannot express "do not traverse this edge". `asOfPredicate(edgeAttr)`
    // returns true when the edge is crossable. Default null => existing path
    // (byte-identical).
    if (asOfPredicate) {
      const visited = new Set([entityId]);
      const result = [];
      let frontier = [entityId];
      for (let d = 1; d <= hops; d++) {
        const next = [];
        for (const node of frontier) {
          this.graph.forEachNeighbor(node, (nbr) => {
            if (visited.has(nbr)) return;
            const edgeKey = this.graph.edge(node, nbr);
            if (edgeKey && !asOfPredicate(this.graph.getEdgeAttributes(edgeKey))) return; // inactive edge -> do not cross
            visited.add(nbr);
            result.push({
              entity_id: nbr,
              ...this.graph.getNodeAttributes(nbr),
              degree: this.graph.degree(nbr),
              hop: d,
            });
            next.push(nbr);
          });
        }
        frontier = next;
      }
      return result;
    }

    const visited = new Set();
    const result = [];

    bfsFromNode(this.graph, entityId, (node, attr, d) => {
      if (d > hops) return true; // prune this branch
      if (node !== entityId) {
        if (!visited.has(node)) {
          visited.add(node);
          result.push({
            entity_id: node,
            ...attr,
            degree: this.graph.degree(node),
            hop: d,
          });
        }
      }
    });

    // Post-filter: bfsFromNode may still yield nodes beyond hops limit
    // because return true only prunes that node's subtree, not already-queued items
    return result.filter(n => n.hop <= hops);
  }

  /**
   * Get all edges for an entity, sorted by (endpoint_degree_sum, weight) descending.
   * This mirrors LightRAG's edge ranking for local retrieval.
   *
   * @param {string} entityId - Normalized entity ID
   * @returns {Array} Edge data objects with source, target, keywords, description, weight, rank
   */
  getEdgesForEntity(entityId) {
    if (!this.graph.hasNode(entityId)) return [];

    const edges = [];
    this.graph.forEachEdge(entityId, (edgeKey, attr, source, target) => {
      const srcDeg = this.graph.degree(source);
      const tgtDeg = this.graph.degree(target);
      edges.push({
        source: source,
        target: target,
        source_name: this.graph.getNodeAttribute(source, 'entity_name'),
        target_name: this.graph.getNodeAttribute(target, 'entity_name'),
        keywords: attr.keywords,
        description: attr.description,
        weight: attr.weight,
        rank: srcDeg + tgtDeg, // degree sum for ranking
        valid_from: attr.valid_from || '',
        valid_to: attr.valid_to || '',
        superseded_by: attr.superseded_by || '',
      });
    });

    // Sort by (rank desc, weight desc)
    edges.sort((a, b) => {
      if (b.rank !== a.rank) return b.rank - a.rank;
      return b.weight - a.weight;
    });

    return edges;
  }

  /**
   * Find shortest path between two entities.
   *
   * @param {string} fromId - Source entity ID
   * @param {string} toId - Target entity ID
   * @returns {{ nodes: Array, edges: Array } | null} Path with node/edge details, or null if no path
   */
  findShortestPath(fromId, toId) {
    if (!this.graph.hasNode(fromId) || !this.graph.hasNode(toId)) return null;

    // Weighted: lower EDGE_WEIGHTS[edge_type] = stronger relationship = preferred path
    const getEdgeWeight = (_, attr) => EDGE_WEIGHTS[attr.edge_type] ?? 3.0;
    const pathNodes = dijkstraBidirectional(this.graph, fromId, toId, getEdgeWeight);
    if (!pathNodes) return null;

    const nodes = pathNodes.map(nodeId => ({
      entity_id: nodeId,
      ...this.graph.getNodeAttributes(nodeId),
    }));

    const edges = [];
    for (let i = 0; i < pathNodes.length - 1; i++) {
      const edgeKey = this.graph.edge(pathNodes[i], pathNodes[i + 1]);
      if (edgeKey) {
        edges.push({
          source: pathNodes[i],
          target: pathNodes[i + 1],
          ...this.graph.getEdgeAttributes(edgeKey),
        });
      }
    }

    return { nodes, edges };
  }

  /**
   * Export the full graph as plain-object arrays for API serialization.
   * Applies an optional minimum mention_count filter to reduce noise.
   *
   * @param {object} [options]
   * @param {number} [options.minMentionCount] - Only include nodes with mention_count >= this value (default 0 = all)
   * @returns {{ nodes: Array, edges: Array }}
   */
  toJSON({ minMentionCount = 0 } = {}) {
    const nodes = [];
    this.graph.forEachNode((id, attr) => {
      if (attr.mention_count >= minMentionCount) {
        nodes.push({
          id,
          entity_name: attr.entity_name,
          entity_type: attr.entity_type,
          description: attr.description,
          mention_count: attr.mention_count,
          degree: this.graph.degree(id),
          sources: (() => { try { return JSON.parse(attr.sources || '[]'); } catch { return []; } })(),
          extraction_method: attr.extraction_method || 'rule',
        });
      }
    });

    const nodeSet = new Set(nodes.map(n => n.id));
    const edges = [];
    this.graph.forEachEdge((key, attr, source, target) => {
      if (nodeSet.has(source) && nodeSet.has(target)) {
        edges.push({
          id: key,
          source,
          target,
          keywords: attr.keywords,
          description: attr.description,
          weight: attr.weight,
          edge_type: attr.edge_type || 'co_occurs',
          source_file: (() => { try { return JSON.parse(attr.source_file || '[]'); } catch { return []; } })(),
        });
      }
    });

    return { nodes, edges };
  }

  /**
   * Get graph statistics.
   */
  getStats() {
    const entityTypes = {};

    this.graph.forEachNode((node, attr) => {
      const type = attr.entity_type || 'unknown';
      entityTypes[type] = (entityTypes[type] || 0) + 1;
    });

    return {
      nodeCount: this.graph.order,
      edgeCount: this.graph.size,
      entityTypes,
    };
  }

  /**
   * Detect communities, compute centrality, and identify structural gaps.
   *
   * Returns:
   *   - communities: array of { id, size, entityIds, topEntities }
   *   - gaps: array of { communityA, communityB, crossEdges, suggestion }
   *   - bridges: array of { entity_id, entity_name, centrality, communities }
   *
   * @returns {Promise<{ communities: Array, gaps: Array, bridges: Array }>}
   */
  async analyzeCommunities() {
    const nodeCount = this.graph.order;
    if (nodeCount === 0) return { communities: [], gaps: [], bridges: [] };

    // Dynamically import to avoid startup cost
    const louvainMod = await import('graphology-communities-louvain');
    const louvain = louvainMod.default ?? louvainMod;

    // 1. Louvain community detection
    const communityMap = /** @type {any} */ (louvain)(this.graph, { resolution: 1.0 });
    // communityMap: { [nodeId]: communityId (number) }

    // Build community -> entity list map
    const communityBuckets = new Map(); // communityId -> nodeId[]
    for (const [nodeId, communityId] of Object.entries(communityMap)) {
      if (!communityBuckets.has(communityId)) communityBuckets.set(communityId, []);
      communityBuckets.get(communityId).push(nodeId);
    }

    // Build community objects sorted by size desc
    const communities = [];
    for (const [id, entityIds] of communityBuckets.entries()) {
      // Top entities by degree (up to 5 names for labeling)
      const sorted = entityIds
        .map(nid => ({ nid, degree: this.graph.degree(nid) }))
        .sort((a, b) => b.degree - a.degree)
        .slice(0, 5);
      const topEntities = sorted.map(({ nid }) => ({
        entity_id: nid,
        entity_name: this.graph.getNodeAttribute(nid, 'entity_name'),
      }));
      communities.push({ id, size: entityIds.length, entityIds, topEntities });
    }
    communities.sort((a, b) => b.size - a.size);

    // 2. Betweenness centrality (normalized; pivot-sampled past BETWEENNESS_PIVOTS nodes)
    const centrality = approxBetweenness(this.graph);

    // 3. Cross-edge count between each pair of communities
    const communityOf = communityMap; // nodeId -> communityId
    const pairCounts = new Map(); // "a,b" -> count (a < b)
    this.graph.forEachEdge((key, attr, source, target) => {
      const ca = communityOf[source];
      const cb = communityOf[target];
      if (ca === undefined || cb === undefined || ca === cb) return;
      const pairKey = ca < cb ? `${ca},${cb}` : `${cb},${ca}`;
      pairCounts.set(pairKey, (pairCounts.get(pairKey) || 0) + 1);
    });

    // 4. Structural gaps: community pairs with few cross-edges relative to their sizes
    // Threshold: crossEdges < sqrt(min(sizeA, sizeB)) * 0.5, minimum 1 edge required
    const gaps = [];
    const communityById = new Map(communities.map(c => [c.id, c]));

    for (const [pairKey, crossEdges] of pairCounts.entries()) {
      const [caStr, cbStr] = pairKey.split(',');
      const ca = Number(caStr);
      const cb = Number(cbStr);
      const comA = communityById.get(ca);
      const comB = communityById.get(cb);
      if (!comA || !comB) continue;
      const threshold = Math.sqrt(Math.min(comA.size, comB.size)) * 0.5;
      if (crossEdges <= threshold) {
        const topA = (comA.topEntities[0] || {}).entity_name || `Community ${ca}`;
        const topB = (comB.topEntities[0] || {}).entity_name || `Community ${cb}`;
        gaps.push({
          communityA: ca,
          communityB: cb,
          crossEdges,
          suggestion: `Explore connection between "${topA}" (community ${ca}) and "${topB}" (community ${cb})`,
        });
      }
    }
    // Also find completely disconnected community pairs (zero cross-edges)
    // Only consider pairs where both communities have size >= 3 to avoid explosion
    const largeCommunities = communities.filter(c => c.size >= 3);
    for (let i = 0; i < largeCommunities.length && i < 20; i++) {
      for (let j = i + 1; j < largeCommunities.length && j < 20; j++) {
        const ca = largeCommunities[i];
        const cb = largeCommunities[j];
        const pairKey = ca.id < cb.id ? `${ca.id},${cb.id}` : `${cb.id},${ca.id}`;
        if (!pairCounts.has(pairKey)) {
          // No cross-edges at all -- this is a total gap
          const topA = (ca.topEntities[0] || {}).entity_name || `Community ${ca.id}`;
          const topB = (cb.topEntities[0] || {}).entity_name || `Community ${cb.id}`;
          gaps.push({
            communityA: ca.id,
            communityB: cb.id,
            crossEdges: 0,
            suggestion: `No connection found between "${topA}" (community ${ca.id}) and "${topB}" (community ${cb.id}) - consider researching this link`,
          });
        }
      }
    }

    // Sort gaps by crossEdges asc (weakest connections first)
    gaps.sort((a, b) => a.crossEdges - b.crossEdges);

    // 5. Bridge nodes: high betweenness nodes that connect multiple communities
    const bridges = [];
    const CENTRALITY_THRESHOLD = 0.01;
    for (const [nodeId, score] of Object.entries(centrality)) {
      if (score < CENTRALITY_THRESHOLD) continue;
      const nodeCommunity = communityOf[nodeId];
      // Find which communities this node's neighbors belong to
      const neighborCommunities = new Set();
      this.graph.forEachNeighbor(nodeId, (neighbor) => {
        const nc = communityOf[neighbor];
        if (nc !== nodeCommunity) neighborCommunities.add(nc);
      });
      if (neighborCommunities.size >= 2) {
        bridges.push({
          entity_id: nodeId,
          entity_name: this.graph.getNodeAttribute(nodeId, 'entity_name'),
          centrality: Math.round(score * 10000) / 10000,
          communities: [nodeCommunity, ...neighborCommunities],
        });
      }
    }
    // Sort by centrality desc, take top 20
    bridges.sort((a, b) => b.centrality - a.centrality);
    bridges.splice(20);

    return {
      communities: communities.slice(0, 100).map(c => ({ id: c.id, size: c.size, entityIds: c.entityIds, topEntities: c.topEntities })),
      gaps: gaps.slice(0, 50),
      bridges,
    };
  }

  /**
   * Analyze impact/blast radius of removing or changing an entity.
   * Returns direct impact, extended impact by hop, and an impact score (0-1).
   *
   * @param {string} entityId - Normalized entity ID
   * @param {{ maxHops?: number }} options
   * @returns {Promise<{ directImpact: Array, extendedImpact: Object, affectedCommunities: Array, impactScore: number }>}
   */
  async analyzeImpact(entityId, { maxHops = 3 } = {}) {
    if (!this.graph.hasNode(entityId)) {
      return { directImpact: [], extendedImpact: {}, affectedCommunities: [], impactScore: 0 };
    }

    const degree = this.graph.degree(entityId);
    const nodeCount = this.graph.order;
    if (nodeCount === 0) return { directImpact: [], extendedImpact: {}, affectedCommunities: [], impactScore: 0 };

    // Direct neighbors (hop 1)
    const directImpact = this.getNeighbors(entityId, 1).map(n => ({
      entity_id: n.entity_id,
      entity_name: n.entity_name,
      entity_type: n.entity_type,
      description: n.description,
      mention_count: n.mention_count,
      degree: n.degree,
      hop: 1,
    }));

    // Extended neighbors (hop 2 and 3)
    const extendedImpact = {};
    if (maxHops >= 2) {
      const allHops = this.getNeighbors(entityId, maxHops);
      for (const n of allHops) {
        if (n.hop <= 1) continue;
        const key = `hop${n.hop}`;
        if (!extendedImpact[key]) extendedImpact[key] = [];
        extendedImpact[key].push({
          entity_id: n.entity_id,
          entity_name: n.entity_name,
          entity_type: n.entity_type,
          description: n.description,
          mention_count: n.mention_count,
          degree: n.degree,
          hop: n.hop,
        });
      }
    }

    // Betweenness centrality (same estimate as analyzeCommunities)
    const betweenness = approxBetweenness(this.graph)[entityId] || 0;

    // Max degree in the graph for normalization
    let maxDegree = 1;
    this.graph.forEachNode((id) => {
      const d = this.graph.degree(id);
      if (d > maxDegree) maxDegree = d;
    });

    // Impact score: weighted combination of degree and betweenness
    const impactScore = Math.min(1, (degree / maxDegree) * 0.5 + betweenness * 0.5);

    return {
      directImpact,
      extendedImpact,
      affectedCommunities: [],
      impactScore: Math.round(impactScore * 1000) / 1000,
    };
  }

  /**
   * Update entity attributes in-memory.
   * @param {string} entityId
   * @param {{ entity_name?: string, entity_type?: string, description?: string, mention_count?: number }} updates
   * @returns {boolean} true if found and updated
   */
  updateEntity(entityId, updates) {
    if (!this.graph.hasNode(entityId)) return false;
    const allowed = ['entity_name', 'entity_type', 'description', 'mention_count', 'extraction_method',
      'last_seen', 'valid_until', 'superseded_by'];
    for (const key of allowed) {
      if (updates[key] !== undefined) {
        this.graph.setNodeAttribute(entityId, key, updates[key]);
      }
    }
    // Keep _entityIndex in sync
    const existing = this._entityIndex.get(entityId) || {};
    this._entityIndex.set(entityId, { ...existing, ...updates, entity_id: entityId });
    return true;
  }

  /**
   * Delete an entity and all its edges from the in-memory graph.
   * @param {string} entityId
   * @returns {boolean} true if found and deleted
   */
  deleteEntity(entityId) {
    if (!this.graph.hasNode(entityId)) return false;
    this.graph.dropNode(entityId); // graphology auto-removes all incident edges
    this._entityIndex.delete(entityId);
    return true;
  }

  /**
   * Add a new relationship edge.
   * Returns the normalized edge key, or null if either node is missing.
   * @param {string} sourceId - normalized entity ID
   * @param {string} targetId - normalized entity ID
   * @param {{ keywords?: string, description?: string, weight?: number, edge_type?: string, source_file?: string }} attrs
   * @returns {string|null} edge key
   */
  addRelationship(sourceId, targetId, attrs = {}) {
    if (!this.graph.hasNode(sourceId) || !this.graph.hasNode(targetId)) return null;
    if (sourceId === targetId) return null;
    const edgeKey = sourceId < targetId ? `${sourceId}||${targetId}` : `${targetId}||${sourceId}`;
    if (this.graph.hasEdge(edgeKey)) return edgeKey; // already exists
    this.graph.addEdgeWithKey(edgeKey, sourceId, targetId, {
      keywords: attrs.keywords || '',
      description: attrs.description || '',
      weight: attrs.weight || 1.0,
      edge_type: attrs.edge_type || 'manual',
      source_file: attrs.source_file || '[]',
    });
    return edgeKey;
  }

  /**
   * Update relationship attributes in-memory.
   * @param {string} edgeKey - normalized edge key (source||target)
   * @returns {boolean} true if found and updated
   */
  updateRelationship(edgeKey, updates) {
    if (!this.graph.hasEdge(edgeKey)) return false;
    const allowed = ['keywords', 'description', 'weight', 'edge_type', 'source_file'];
    for (const key of allowed) {
      if (updates[key] !== undefined) {
        this.graph.setEdgeAttribute(edgeKey, key, updates[key]);
      }
    }
    return true;
  }

  /**
   * Close an edge's valid-time window in place (supersession). Resolves the
   * undirected edge between the two endpoints and stamps valid_to/superseded_by
   * so graphSearch's local branch reflects the change without a rebuild. Edge
   * counterpart of updateEntity's temporal path. Returns false if the edge is
   * absent.
   */
  supersedeEdge(source, target, { valid_to = '', superseded_by = '' } = {}) {
    const a = normalizeEntityId(source);
    const b = normalizeEntityId(target);
    if (!a || !b || !this.graph.hasNode(a) || !this.graph.hasNode(b)) return false;
    if (!this.graph.hasEdge(a, b)) return false;
    const edgeKey = this.graph.edge(a, b);
    if (!edgeKey) return false;
    this.graph.setEdgeAttribute(edgeKey, 'valid_to', valid_to);
    this.graph.setEdgeAttribute(edgeKey, 'superseded_by', superseded_by);
    return true;
  }

  /**
   * Delete a relationship edge from the in-memory graph.
   * @param {string} edgeKey - normalized edge key (source||target)
   * @returns {boolean} true if found and deleted
   */
  deleteRelationship(edgeKey) {
    if (!this.graph.hasEdge(edgeKey)) return false;
    this.graph.dropEdge(edgeKey);
    return true;
  }

  /**
   * Round-robin merge of two result arrays with deduplication.
   * Mirrors LightRAG's merge strategy for local + global results.
   *
   * @param {Array} listA - First result list (e.g., local)
   * @param {Array} listB - Second result list (e.g., global)
   * @param {Function} keyFn - Function to extract unique key from each item
   * @returns {Array} Merged, deduplicated array
   */
  static roundRobinMerge(listA, listB, keyFn) {
    const seen = new Set();
    const result = [];
    const maxLen = Math.max(listA.length, listB.length);

    for (let i = 0; i < maxLen; i++) {
      if (i < listA.length) {
        const key = keyFn(listA[i]);
        if (!seen.has(key)) {
          seen.add(key);
          result.push(listA[i]);
        }
      }
      if (i < listB.length) {
        const key = keyFn(listB[i]);
        if (!seen.has(key)) {
          seen.add(key);
          result.push(listB[i]);
        }
      }
    }

    return result;
  }
}
