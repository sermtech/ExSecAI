/**
 * PAN (never zoom) the canvas just enough that a rectangle is fully on screen.
 *
 * A node added with "+", a drop or Duplicate lands where the layout puts it, which
 * can be below or beside what is visible; the owner then has to hunt for it. The
 * viewport moves by the smallest amount that brings the node inside `margin`
 * pixels of every edge, and not at all when it is already there. A node larger
 * than the pane is aligned to the top-left margin instead of centred.
 */
export interface PanRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PanViewport {
  x: number;
  y: number;
  zoom: number;
}

/** The new translation, or null when the rect is already fully visible. `rect` is in flow coordinates. */
export function panToInclude(
  rect: PanRect,
  viewport: PanViewport,
  pane: { width: number; height: number },
  margin = 40,
): { x: number; y: number } | null {
  const axis = (start: number, size: number, offset: number, paneSize: number): number => {
    const lo = start * viewport.zoom + offset;
    const hi = (start + size) * viewport.zoom + offset;
    if (hi - lo > paneSize - 2 * margin || lo < margin) return offset + (margin - lo);
    if (hi > paneSize - margin) return offset + (paneSize - margin - hi);
    return offset;
  };
  const x = axis(rect.x, rect.width, viewport.x, pane.width);
  const y = axis(rect.y, rect.height, viewport.y, pane.height);
  return x === viewport.x && y === viewport.y ? null : { x, y };
}

/** The smallest rectangle holding every rect. */
export function unionRect(rects: readonly PanRect[]): PanRect {
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.width));
  const bottom = Math.max(...rects.map((r) => r.y + r.height));
  return { x, y, width: right - x, height: bottom - y };
}
