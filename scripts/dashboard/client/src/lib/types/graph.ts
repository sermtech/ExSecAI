// Knowledge Graph types for visualization

export interface GraphNode {
  id: string;
  entity_name: string;
  entity_type: string;
  description: string;
  mention_count: number;
  degree: number;
  sources: string[];
  extraction_method?: string;
  // True when this entity has been superseded (replaced/expired). Rendered
  // dimmed in the graph; still present unless "Show superseded" is off.
  superseded?: boolean;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  keywords: string;
  description: string;
  weight: number;
  edge_type: string;
  source_file: string[];
}

export type ViewMode = '2d' | '3d';

export interface FullGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface GraphStats {
  nodeCount: number;
  edgeCount: number;
  entityTypes: Record<string, number>;
}

export interface GraphEntity {
  entity_id: string;
  entity_name: string;
  entity_type: string;
  description: string;
  mention_count: number;
  sources?: string[];
  neighbors: GraphEntityNeighbor[];
  edges: GraphEntityEdge[];
}

export interface GraphEntityNeighbor {
  entity_id: string;
  entity_name: string;
  entity_type: string;
  description: string;
  mention_count: number;
  degree: number;
  hop: number;
}

export interface GraphEntityEdge {
  source: string;
  target: string;
  source_name: string;
  target_name: string;
  keywords: string;
  description: string;
  weight: number;
  rank: number;
}

export interface GraphPath {
  nodes: Array<{
    entity_id: string;
    entity_name: string;
    entity_type: string;
    description: string;
  }>;
  edges: Array<{
    source: string;
    target: string;
    keywords: string;
    description: string;
    weight: number;
  }>;
}

/**
 * An entity from the graph search. `score` is the server's fused relevance
 * (core/memory-index.js), null when the entity was reached through the graph
 * rather than ranked by the query (LIBB-14).
 */
export interface GraphSearchEntity extends GraphEntityNeighbor {
  score: number | null;
}

export interface GraphSearchResult {
  entities: GraphSearchEntity[];
  relationships: GraphEntityEdge[];
}

export interface GraphCommunity {
  id: number;
  size: number;
  entityIds: string[];
  topEntities: Array<{ entity_id: string; entity_name: string }>;
}

export interface GraphGap {
  communityA: number;
  communityB: number;
  crossEdges: number;
  suggestion: string;
}

export interface GraphBridge {
  entity_id: string;
  entity_name: string;
  centrality: number;
  communities: number[];
}

export interface GraphAnalysis {
  communities: GraphCommunity[];
  gaps: GraphGap[];
  bridges: GraphBridge[];
}

export interface GraphImpact {
  directImpact: GraphEntityNeighbor[];
  extendedImpact: Record<string, GraphEntityNeighbor[]>;
  affectedCommunities: Array<{ id: number; name: string; size: number }>;
  impactScore: number;
}
