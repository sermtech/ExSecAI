/**
 * SPIKE A -- vision/ideation board. Throwaway-able, localStorage only.
 *
 * The shapes are deliberately the ones the deleted learn board used (card /
 * edge / annotation over an infinite canvas), retargeted from pedagogy to
 * ideation. `data` stays an untyped bag per card type so a new card type is one
 * registration in `cardRegistry.tsx` and zero changes anywhere else -- the
 * canvas never switches on `card.type`.
 */

export type BoardCardType = 'note' | 'image' | 'link' | 'video' | 'quote' | 'todo';

export interface BoardCard {
  id: string;
  type: BoardCardType;
  position: { x: number; y: number };
  size: { w: number; h: number };
  data: Record<string, unknown>;
  /** Demo seed content, so "Clear board" can say what it is about to remove. */
  demo?: boolean;
}

export interface BoardEdge {
  id: string;
  source: string;
  target: string;
  /** Source/target handle ids, so a mind-map edge keeps the side it was drawn from. */
  sourceHandle?: string | null;
  targetHandle?: string | null;
  label: string;
}

/**
 * A freehand stroke, in FLOW coordinates.
 *
 * The deleted `AnnotationLayer` stored screen coordinates taken from
 * `getBoundingClientRect`, so a stroke stayed welded to the viewport and slid
 * off the cards it annotated the moment anyone panned. Flow coordinates are the
 * fix: the layer renders inside a transform that follows the viewport, so ink
 * stays on the card it was drawn over.
 */
export interface BoardAnnotation {
  id: string;
  points: [number, number][];
  color: string;
  /** Stroke width in FLOW units, so ink thickens with the paper when zooming in. */
  width: number;
}

export interface Board {
  schemaVersion: 1;
  cards: BoardCard[];
  edges: BoardEdge[];
  annotations: BoardAnnotation[];
}
