/**
 * THE FIX FOR THE DELETED ANNOTATION LAYER'S ONE REAL DEFECT.
 *
 * `components/workspace/learn/AnnotationLayer.tsx` (commit 880730a1) captured
 * stroke points as `e.clientX - rect.left` and rendered them straight into a
 * full-pane `<svg>`. Those are SCREEN pixels, so every stroke was welded to the
 * viewport: pan the board and the ink stayed put while the cards slid out from
 * under it, and zooming changed which card a circle was drawn around. It was
 * never an annotation OF anything -- it was a transparency taped to the monitor.
 *
 * So the same two functions appear here, and one is the exact inverse of the
 * other:
 *
 *   capture: screen point -> FLOW point, stored
 *   render:  one `<g transform>` built from the live viewport
 *
 * Because the capture uses the same viewport the render uses, a stroke drawn
 * over a card is glued to that card at every zoom and pan. Both are pure and
 * round-trip-tested, which is the only way to be sure the transform and its
 * inverse have not drifted apart.
 */

export interface Viewport { x: number; y: number; zoom: number }
export interface PaneRect { left: number; top: number }

/** Client (mouse) coordinates -> flow coordinates. */
export function screenToFlow(
  client: { x: number; y: number },
  rect: PaneRect,
  vp: Viewport,
): [number, number] {
  if (vp.zoom === 0) throw new Error('screenToFlow: zoom of 0 has no inverse');
  return [
    (client.x - rect.left - vp.x) / vp.zoom,
    (client.y - rect.top - vp.y) / vp.zoom,
  ];
}

/** Flow coordinates -> client (mouse) coordinates. The inverse of screenToFlow. */
export function flowToScreen(
  point: [number, number],
  rect: PaneRect,
  vp: Viewport,
): { x: number; y: number } {
  return {
    x: point[0] * vp.zoom + vp.x + rect.left,
    y: point[1] * vp.zoom + vp.y + rect.top,
  };
}

/**
 * The transform the stroke group carries. Order matters: translate THEN scale,
 * which is what React Flow itself applies to the node pane -- reverse them and
 * the ink drifts from the cards by a factor of the zoom.
 */
export function viewportTransform(vp: Viewport): string {
  return `translate(${vp.x}, ${vp.y}) scale(${vp.zoom})`;
}

/** An SVG path `d` for a polyline of flow points. */
export function pointsToPath(points: [number, number][]): string {
  if (points.length === 0) return '';
  return points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)}`).join(' ');
}

/**
 * Drop points that moved less than `minDistance` FLOW units from the last kept
 * one. A pointermove fires per frame, so a slow deliberate circle can arrive as
 * 400 near-identical points -- which is 400 numbers into localStorage for a
 * stroke indistinguishable from 40.
 */
export function simplify(points: [number, number][], minDistance = 2): [number, number][] {
  if (points.length <= 2) return points;
  const out: [number, number][] = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const last = out[out.length - 1];
    const dx = points[i][0] - last[0];
    const dy = points[i][1] - last[1];
    if (Math.hypot(dx, dy) >= minDistance) out.push(points[i]);
  }
  out.push(points[points.length - 1]);
  return out;
}
