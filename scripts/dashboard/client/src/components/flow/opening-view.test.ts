import { describe, it, expect } from 'vitest';

import { ANCHOR_MARGIN, openingView, type ViewRect } from './opening-view';
import { READABLE_FIT } from '../../lib/canvas-zoom';

const PANE = { width: 1100, height: 700 };
/** A top-to-bottom chain of `n` 220x90 cards, 140px apart, the trigger first. */
const chain = (n: number): ViewRect[] => Array.from({ length: n }, (_, i) => ({ x: 0, y: i * 140, width: 220, height: 90 }));

describe('openingView (BUILD-15)', () => {
  it('fits a graph that fits at the readable floor', () => {
    expect(openingView(chain(3), chain(3)[0], PANE, READABLE_FIT)).toEqual({ kind: 'fit' });
  });

  it('anchors a long chain on its ENTRY at the readable floor instead of centring it', () => {
    const rects = chain(14);
    const view = openingView(rects, rects[0], PANE, READABLE_FIT);
    expect(view.kind).toBe('anchor');
    if (view.kind !== 'anchor') return;
    expect(view.viewport.zoom).toBeGreaterThanOrEqual(0.65);
    // The trigger's top edge lands a margin inside the pane, not above it.
    expect(rects[0].y * view.viewport.zoom + view.viewport.y).toBe(ANCHOR_MARGIN);
    // The narrow axis still fits, so it stays centred.
    const centre = (rects[0].x + rects[0].width / 2) * view.viewport.zoom + view.viewport.x;
    expect(centre).toBeCloseTo(PANE.width / 2);
  });

  it('anchors along whichever axis overflows: a long LEFT-TO-RIGHT graph starts at its left edge', () => {
    const rects: ViewRect[] = Array.from({ length: 14 }, (_, i) => ({ x: i * 300, y: 0, width: 220, height: 90 }));
    const view = openingView(rects, rects[0], PANE, READABLE_FIT);
    expect(view.kind).toBe('anchor');
    if (view.kind !== 'anchor') return;
    expect(rects[0].x * view.viewport.zoom + view.viewport.x).toBe(ANCHOR_MARGIN);
  });

  it('with no entry, anchors on the top-left of the whole graph', () => {
    const rects = chain(14).map((r) => ({ ...r, y: r.y + 500 }));
    const view = openingView(rects, null, PANE, READABLE_FIT);
    if (view.kind !== 'anchor') throw new Error('expected an anchored view');
    expect(500 * view.viewport.zoom + view.viewport.y).toBe(ANCHOR_MARGIN);
  });

  it('asks for a plain fit when there is nothing measured yet', () => {
    expect(openingView([], null, PANE, READABLE_FIT)).toEqual({ kind: 'fit' });
    expect(openingView(chain(14), null, { width: 0, height: 0 }, READABLE_FIT)).toEqual({ kind: 'fit' });
  });
});
