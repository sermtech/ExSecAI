import { describe, it, expect } from 'vitest';

import { graphToFlow, layoutDirection, makeRoomAfter, NODE_TILE, placeAfter, placeAtPoint } from './flow-graph';
import type { FlowGraph } from './types';

/**
 * Canvas fix round 2 (review findings 4, 5, 6): which way a saved layout runs, and
 * where a node added from a "+" or inserted on an edge lands in that direction.
 */

const CHAIN: FlowGraph = {
  id: 'demo', label: 'Demo',
  nodes: [
    { id: 'wake', kind: 'trigger', label: 'wake' },
    { id: 'one', kind: 'step', label: 'one' },
    { id: 'two', kind: 'step', label: 'two' },
    { id: 'side', kind: 'step', label: 'side' },
  ],
  edges: [
    { from: 'wake', to: 'one', kind: 'main', port: 0, inputPort: 0 },
    { from: 'one', to: 'two', kind: 'main', port: 0, inputPort: 0 },
  ],
};

describe('layoutDirection (finding 4)', () => {
  it('saved positions with no direction were laid out top to bottom: DOWN', () => {
    expect(layoutDirection({ positions: { wake: { x: 0, y: 0 } }, direction: null })).toBe('DOWN');
    expect(layoutDirection({ positions: { wake: { x: 0, y: 0 } } })).toBe('DOWN');
  });

  it('nothing saved: the default, left to right', () => {
    expect(layoutDirection({ positions: null, direction: null })).toBe('RIGHT');
    expect(layoutDirection({})).toBe('RIGHT');
    expect(layoutDirection({ positions: {} })).toBe('RIGHT');
  });

  it('a saved direction always wins', () => {
    expect(layoutDirection({ positions: { wake: { x: 0, y: 0 } }, direction: 'RIGHT' })).toBe('RIGHT');
    expect(layoutDirection({ positions: null, direction: 'DOWN' })).toBe('DOWN');
  });

  it('graphToFlow with saved positions and no direction lays the unsaved nodes out top to bottom', () => {
    const { nodes } = graphToFlow(CHAIN, { positions: { side: { x: 900, y: 900 } } });
    const at = (id: string) => nodes.find((n) => n.id === id)!.position;
    expect(at('one').y).toBeGreaterThan(at('wake').y);
    expect(at('one').x).toBe(at('wake').x);
  });
});

describe('placeAfter (finding 5)', () => {
  it('RIGHT: beside the source on its row, one tile and a gap to the right', () => {
    const at = placeAfter({ x: 100, y: 40 }, 'step', 'RIGHT');
    expect(at.y).toBe(40);
    expect(at.x).toBeGreaterThan(100 + NODE_TILE.width);
  });

  it('DOWN: straight below the source', () => {
    const at = placeAfter({ x: 100, y: 40 }, 'step', 'DOWN');
    expect(at.x).toBe(100);
    expect(at.y).toBeGreaterThan(40 + NODE_TILE.height);
  });
});

describe('inserting on an edge (finding 6)', () => {
  it('placeAtPoint centres the TILE on the point when the flow runs right (the ports sit on the tile)', () => {
    const at = placeAtPoint({ x: 300, y: 200 }, 'step', 'RIGHT');
    expect(at.x).toBe(300 - NODE_TILE.width / 2);
    expect(at.y).toBe(200 - NODE_TILE.tile / 2);
  });

  it('placeAtPoint centres the whole box when the flow runs down', () => {
    const at = placeAtPoint({ x: 300, y: 200 }, 'step', 'DOWN');
    expect(at.x).toBe(300 - NODE_TILE.width / 2);
    expect(at.y).toBe(200 - NODE_TILE.height / 2);
  });

  it('makeRoomAfter moves the target and everything after it one tile and a gap along the flow, nothing else', () => {
    const positions = { wake: { x: 0, y: 0 }, one: { x: 220, y: 0 }, two: { x: 440, y: 0 }, side: { x: 220, y: 400 } };
    const moved = makeRoomAfter(positions, CHAIN, 'one', 'step', 'RIGHT');
    expect(Object.keys(moved).sort()).toEqual(['one', 'two']);
    expect(moved.one.y).toBe(0);
    expect(moved.one.x).toBeGreaterThanOrEqual(220 + NODE_TILE.width);
    expect(moved.two.x - moved.one.x).toBe(220);
  });

  it('makeRoomAfter shifts down when the flow runs down, and never loops forever on a cycle', () => {
    const cyclic: FlowGraph = { ...CHAIN, edges: [...CHAIN.edges, { from: 'two', to: 'one', kind: 'main', port: 0, inputPort: 0 }] };
    const positions = { wake: { x: 0, y: 0 }, one: { x: 0, y: 220 }, two: { x: 0, y: 440 } };
    const moved = makeRoomAfter(positions, cyclic, 'one', 'step', 'DOWN');
    expect(Object.keys(moved).sort()).toEqual(['one', 'two']);
    expect(moved.one.x).toBe(0);
    expect(moved.one.y).toBeGreaterThanOrEqual(220 + NODE_TILE.height);
  });
});
