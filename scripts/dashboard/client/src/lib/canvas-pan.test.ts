import { describe, it, expect } from 'vitest';

import { panToInclude, unionRect } from './canvas-pan';

const PANE = { width: 1000, height: 800 };
const VP = { x: 0, y: 0, zoom: 1 };

describe('panToInclude', () => {
  it('does nothing for a rect already on screen', () => {
    expect(panToInclude({ x: 100, y: 100, width: 200, height: 100 }, VP, PANE)).toBeNull();
  });

  it('pans up by the least amount for a node below the fold, never touching x', () => {
    const r = panToInclude({ x: 100, y: 900, width: 200, height: 100 }, VP, PANE);
    // bottom edge 1000 must land at 800 - 40 margin = 760.
    expect(r).toEqual({ x: 0, y: -240 });
  });

  it('pans left for a node off the right edge', () => {
    expect(panToInclude({ x: 1200, y: 100, width: 200, height: 100 }, VP, PANE)).toEqual({ x: -440, y: 0 });
  });

  it('pans right/down for a node off the top-left', () => {
    expect(panToInclude({ x: -300, y: -200, width: 200, height: 100 }, VP, PANE)).toEqual({ x: 340, y: 240 });
  });

  it('respects the current zoom and offset', () => {
    // zoom 0.5, offset (100, 50): node spans screen x 100+0.5*2000=1100..1200 -> off the right.
    const r = panToInclude({ x: 2000, y: 0, width: 200, height: 100 }, { x: 100, y: 50, zoom: 0.5 }, PANE);
    expect(r).toEqual({ x: 100 - (1200 - 960), y: 50 });
  });

  it('a node bigger than the pane is aligned to the top-left margin', () => {
    expect(panToInclude({ x: 500, y: 500, width: 2000, height: 2000 }, VP, PANE)).toEqual({ x: -460, y: -460 });
  });
});

describe('unionRect', () => {
  it('covers every rect', () => {
    expect(unionRect([{ x: 0, y: 0, width: 10, height: 10 }, { x: 20, y: 30, width: 10, height: 10 }]))
      .toEqual({ x: 0, y: 0, width: 30, height: 40 });
  });
});
