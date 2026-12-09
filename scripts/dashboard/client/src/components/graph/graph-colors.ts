/**
 * Colours of DRAWN graph content: the canvas paints nodes, edges and found paths in
 * these (sigma renders to WebGL/canvas, so a CSS variable cannot reach it), and the
 * toolbar, sidebar, stats bar and path panel use them as the LEGEND for that drawing.
 * They encode data (entity type, edge type, path membership), not UI state, which is
 * why they are literals and not theme tokens (components/ui/AGENTS.md style ratchet).
 * Kept out of GraphCanvas.tsx so that file exports only components (react-refresh).
 */

// Entity type color palette (exported for use in other graph components)
export const ENTITY_COLORS: Record<string, string> = {
  person: '#3b82f6',
  topic: '#22c55e',
  document: '#6b7280',
  organization: '#f97316',
  location: '#ef4444',
  event: '#a855f7',
  concept: '#14b8a6',
  method: '#f59e0b',
  artifact: '#ec4899',
  unknown: '#94a3b8',
};

export function getEntityColor(type: string): string {
  return ENTITY_COLORS[type?.toLowerCase()] || ENTITY_COLORS.unknown;
}

// The colour a found PATH is drawn in on the canvas. The path chips in PathPanel and
// GraphSidebar are its legend, so they read it from here rather than repeat it.
export const PATH_COLOR = '#f59e0b';

// Edge type color palette (subtle, not competing with nodes)
export const EDGE_TYPE_COLORS: Record<string, string> = {
  co_occurs: '#ffffff18',
  subtopic_of: '#22c55e30',
  mentions: '#3b82f630',
  references: '#a855f730',
  located_in: '#f59e0b30',
  works_at: '#ec489930',
  member_of: '#ec489930',
  related_to: '#ffffff28',
  manual: '#f59e0b50',
};
