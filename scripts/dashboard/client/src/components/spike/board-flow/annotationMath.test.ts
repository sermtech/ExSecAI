import { describe, it, expect } from 'vitest';

import {
  flowToScreen, pointsToPath, screenToFlow, simplify, viewportTransform,
} from './annotationMath';

/**
 * THE BUG THIS FILE EXISTS TO PREVENT.
 *
 * The deleted `learn/AnnotationLayer.tsx` stored `clientX - rect.left`, i.e.
 * SCREEN pixels, and drew them into an untransformed overlay. Pan the board and
 * every stroke stayed where it was while the cards moved out from under it. The
 * test that would have caught it is the third one below: the same stroke,
 * measured under two different viewports, must come back as the same flow
 * coordinates.
 */

const RECT = { left: 40, top: 20 };

describe('screenToFlow / flowToScreen', () => {
  it('is the identity at the identity viewport, minus the pane offset', () => {
    const vp = { x: 0, y: 0, zoom: 1 };
    expect(screenToFlow({ x: 140, y: 120 }, RECT, vp)).toEqual([100, 100]);
  });

  it('round-trips through any pan and zoom', () => {
    const vp = { x: -310.5, y: 88.25, zoom: 1.75 };
    const client = { x: 613, y: 271 };
    const back = flowToScreen(screenToFlow(client, RECT, vp), RECT, vp);
    expect(back.x).toBeCloseTo(client.x, 9);
    expect(back.y).toBeCloseTo(client.y, 9);
  });

  it('gives the SAME flow point for a screen point that moved with the board', () => {
    // A card at flow (500, 300). The user pans the board 200px right and zooms
    // in; the card is now somewhere else on screen. A stroke drawn on the card
    // must carry the same flow coordinates in both views -- which is exactly
    // what the screen-coordinate version could not do.
    const before = { x: 0, y: 0, zoom: 1 };
    const after = { x: 200, y: -60, zoom: 1.5 };

    const onScreenBefore = flowToScreen([500, 300], RECT, before);
    const onScreenAfter = flowToScreen([500, 300], RECT, after);
    expect(onScreenBefore).not.toEqual(onScreenAfter);

    expect(screenToFlow(onScreenBefore, RECT, before)).toEqual([500, 300]);
    expect(screenToFlow(onScreenAfter, RECT, after)).toEqual([500, 300]);
  });

  it('refuses a zoom of zero instead of returning Infinity', () => {
    expect(() => screenToFlow({ x: 1, y: 1 }, RECT, { x: 0, y: 0, zoom: 0 })).toThrow(/no inverse/);
  });
});

describe('viewportTransform', () => {
  it('translates then scales, the order react-flow uses for the node pane', () => {
    expect(viewportTransform({ x: 12, y: -8, zoom: 0.5 })).toBe('translate(12, -8) scale(0.5)');
  });
});

describe('pointsToPath', () => {
  it('is empty for no points', () => {
    expect(pointsToPath([])).toBe('');
  });

  it('moves to the first point and lines to the rest', () => {
    expect(pointsToPath([[0, 0], [10, 5]])).toBe('M0.00,0.00 L10.00,5.00');
  });
});

describe('simplify', () => {
  it('drops points a pointermove produced without the pointer moving', () => {
    const noisy: [number, number][] = [[0, 0], [0.2, 0], [0.4, 0], [40, 0], [40.1, 0], [80, 0]];
    expect(simplify(noisy, 2)).toEqual([[0, 0], [40, 0], [80, 0]]);
  });

  it('always keeps both ends', () => {
    const points: [number, number][] = [[0, 0], [0.1, 0.1], [0.2, 0.2]];
    expect(simplify(points, 50)).toEqual([[0, 0], [0.2, 0.2]]);
  });
});
