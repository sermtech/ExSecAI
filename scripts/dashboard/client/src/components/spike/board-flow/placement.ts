/**
 * Where does a newly pasted card land?
 *
 * The deleted `space/widgetPlacement.ts` cascaded each new widget down-and-right
 * from the LAST one added, which means a paste after a drag lands somewhere
 * nobody is looking, and two pastes into a rearranged board stack on top of each
 * other. This is the same job done properly: start where the user is looking
 * (the viewport centre, or the right-click point), and if that is taken, take
 * the nearest free slot on a ring around it.
 *
 * Pure, so it is testable without a canvas.
 */

export interface Rect { x: number; y: number; w: number; h: number }
export interface Point { x: number; y: number }
export interface Size { w: number; h: number }

/** Breathing room between two cards, in flow units. */
export const GAP = 28;

export function overlaps(a: Rect, b: Rect, gap = GAP): boolean {
  return (
    a.x < b.x + b.w + gap
    && b.x < a.x + a.w + gap
    && a.y < b.y + b.h + gap
    && b.y < a.y + a.h + gap
  );
}

/**
 * Perimeter cells of ring `r` on a grid centred at (0,0), ordered by how close
 * they feel to the anchor: nearest first, then a preference for BELOW and then
 * RIGHT, because that is where reading order expects the next thing to be.
 */
function ringCells(r: number): Point[] {
  if (r === 0) return [{ x: 0, y: 0 }];
  const cells: Point[] = [];
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
      cells.push({ x: dx, y: dy });
    }
  }
  cells.sort((a, b) => {
    const da = Math.abs(a.x) + Math.abs(a.y);
    const db = Math.abs(b.x) + Math.abs(b.y);
    if (da !== db) return da - db;
    if (a.y !== b.y) return b.y - a.y;
    return b.x - a.x;
  });
  return cells;
}

/**
 * The first free top-left position for a card of `size`, preferring `anchor`.
 *
 * `anchor` is the card's CENTRE, not its corner -- callers hand over a viewport
 * centre or a right-click point, and a card that appears with its corner under
 * the cursor reads as misplaced.
 *
 * Throws when no free slot exists within a generous search. That cannot happen
 * for ordinary card sizes; if it ever does, a thrown error naming the board size
 * is worth more than a card silently dropped on top of another one.
 */
export function placeCard(existing: Rect[], anchor: Point, size: Size, gap = GAP): Point {
  const stepX = size.w + gap;
  const stepY = size.h + gap;
  const origin = { x: Math.round(anchor.x - size.w / 2), y: Math.round(anchor.y - size.h / 2) };
  const maxRing = existing.length + 2;

  for (let r = 0; r <= maxRing; r++) {
    for (const cell of ringCells(r)) {
      const candidate: Rect = {
        x: origin.x + cell.x * stepX,
        y: origin.y + cell.y * stepY,
        w: size.w,
        h: size.h,
      };
      if (!existing.some((e) => overlaps(candidate, e, gap))) {
        return { x: candidate.x, y: candidate.y };
      }
    }
  }

  throw new Error(
    `placeCard: no free slot for a ${size.w}x${size.h} card within ${maxRing} rings of `
    + `(${Math.round(anchor.x)}, ${Math.round(anchor.y)}) among ${existing.length} cards`,
  );
}
