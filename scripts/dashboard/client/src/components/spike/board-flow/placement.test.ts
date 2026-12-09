import { describe, it, expect } from 'vitest';

import { GAP, overlaps, placeCard, type Rect } from './placement';

const SIZE = { w: 300, h: 200 };
const rect = (x: number, y: number, w = SIZE.w, h = SIZE.h): Rect => ({ x, y, w, h });

/** Centre -> top-left, the conversion placeCard does internally. */
const corner = (centre: { x: number; y: number }) => ({
  x: centre.x - SIZE.w / 2,
  y: centre.y - SIZE.h / 2,
});

describe('overlaps', () => {
  it('counts the gap as occupied, so two cards never touch', () => {
    expect(overlaps(rect(0, 0), rect(SIZE.w + GAP - 1, 0))).toBe(true);
    expect(overlaps(rect(0, 0), rect(SIZE.w + GAP, 0))).toBe(false);
  });
});

describe('placeCard', () => {
  it('puts a card exactly where it was asked on an empty board', () => {
    const anchor = { x: 120, y: 80 };
    expect(placeCard([], anchor, SIZE)).toEqual(corner(anchor));
  });

  it('centres the card on the anchor rather than cornering it there', () => {
    // The anchor is a viewport centre or a right-click point; a card whose
    // top-left lands under the cursor reads as misplaced.
    const placed = placeCard([], { x: 0, y: 0 }, SIZE);
    expect(placed).toEqual({ x: -150, y: -100 });
  });

  it('steps aside when the preferred slot is taken', () => {
    const anchor = { x: 0, y: 0 };
    const taken = [{ ...corner(anchor), ...SIZE }];
    const placed = placeCard(taken, anchor, SIZE);
    expect(overlaps({ ...placed, ...SIZE }, taken[0])).toBe(false);
    // Below first: reading order expects the next thing under the last one.
    expect(placed.y).toBeGreaterThan(taken[0].y);
  });

  it('finds a free slot among many cards, overlapping none of them', () => {
    const existing: Rect[] = [];
    for (let row = -2; row <= 2; row++) {
      for (let col = -2; col <= 2; col++) {
        existing.push(rect(col * (SIZE.w + GAP) - SIZE.w / 2, row * (SIZE.h + GAP) - SIZE.h / 2));
      }
    }
    const placed = placeCard(existing, { x: 0, y: 0 }, SIZE);
    for (const e of existing) expect(overlaps({ ...placed, ...SIZE }, e)).toBe(false);
  });

  it('handles a differently sized card against a dense board', () => {
    const existing = [rect(-150, -100), rect(-150, 128), rect(178, -100)];
    const big = { w: 520, h: 420 };
    const placed = placeCard(existing, { x: 0, y: 0 }, big);
    for (const e of existing) expect(overlaps({ ...placed, ...big }, e)).toBe(false);
  });
});
