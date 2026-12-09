/**
 * WHERE A GRAPH OPENS (BUILD-15, calm redesign UI test 2026-10-27).
 *
 * The opening fit has a readable floor (`READABLE_FIT.minZoom`, lib/canvas-zoom.ts).
 * A graph too long to fit at that floor used to be fitted anyway: React Flow
 * clamps the zoom to the floor and CENTRES the whole graph, so a 14-node chain
 * opened in its middle with the trigger above the pane (measured: node top -103
 * against a pane top of 155). Where it does not fit, the view is ANCHORED instead:
 * the zoom stays at the floor and, along each axis the graph overflows, the entry
 * node sits a margin in from the pane's edge -- so the run reads from its start.
 * Along an axis that does fit, the graph stays centred.
 *
 * Pure, so it is tested without a renderer; `FitOnFirstLoad` feeds it measured cards.
 */
export interface ViewRect { x: number; y: number; width: number; height: number }
export interface FitOptions { padding: number; minZoom: number; maxZoom: number }
export type OpeningView =
  | { kind: 'fit' }
  | { kind: 'anchor'; viewport: { x: number; y: number; zoom: number } };

/** Screen pixels between the pane's edge and an anchored entry node. */
export const ANCHOR_MARGIN = 32;

export function openingView(
  rects: readonly ViewRect[],
  entry: ViewRect | null,
  pane: { width: number; height: number },
  fit: FitOptions,
): OpeningView {
  if (rects.length === 0 || pane.width <= 0 || pane.height <= 0) return { kind: 'fit' };
  const left = Math.min(...rects.map((r) => r.x));
  const top = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.width));
  const bottom = Math.max(...rects.map((r) => r.y + r.height));
  const w = right - left;
  const h = bottom - top;
  const pad = 1 + 2 * fit.padding;
  const wholeZoom = Math.min(pane.width / (w * pad), pane.height / (h * pad));
  if (wholeZoom >= fit.minZoom) return { kind: 'fit' };

  const zoom = fit.minZoom;
  const from = entry ?? { x: left, y: top, width: 0, height: 0 };
  const axis = (start: number, size: number, entryStart: number, paneSize: number): number => (size * zoom <= paneSize
    ? paneSize / 2 - (start + size / 2) * zoom
    : ANCHOR_MARGIN - entryStart * zoom);
  return {
    kind: 'anchor',
    viewport: { x: axis(left, w, from.x, pane.width), y: axis(top, h, from.y, pane.height), zoom },
  };
}
