import { describe, it, expect } from 'vitest';
import type { Node } from '@xyflow/react';

import { carrySelection } from '../../lib/flow-graph';

/**
 * A PUSH MUST NOT CLOSE THE INSPECTOR.
 *
 * `FlowCanvas` re-lays whenever `doc.graph` changes identity, which is every
 * `automation-graph` snapshot -- including the one our own save causes ~250ms
 * later. `graphToFlow` builds fresh nodes with no `selected` flag, so handing
 * those straight to `setNodes` clears React Flow's selection, `onSelectionChange`
 * fires with nothing, and the page drops `selectedNode`.
 *
 * That unmounts the inspector, and an unmounted inspector takes the unsaved
 * draft with it -- silently, which is the exact failure `useExternalDraft` was
 * written to prevent. So the re-lay carries the selection across.
 *
 * The DOM half of this cannot be unit-tested: jsdom has no layout and React
 * Flow measures the pane before it will render anything. What is testable, and
 * what the bug actually is, is which flags survive the swap.
 */

const node = (id: string, over: Partial<Node> = {}): Node =>
  ({ id, position: { x: 0, y: 0 }, data: {}, ...over });

describe('carrySelection', () => {
  it('keeps the selected node selected across a re-lay', () => {
    const prev = [node('a'), node('b', { selected: true })];
    const next = [node('a'), node('b')];
    expect(carrySelection(prev, next).map((n) => [n.id, !!n.selected]))
      .toEqual([['a', false], ['b', true]]);
  });

  it('returns the new array untouched when nothing was selected', () => {
    // Identity matters: the effect feeds this straight to `setNodes`, and a
    // fresh array every render is how the re-lay loop started last time.
    const next = [node('a'), node('b')];
    expect(carrySelection([node('a'), node('b')], next)).toBe(next);
  });

  it('drops a selection whose node is gone rather than resurrecting it', () => {
    const prev = [node('a', { selected: true })];
    const next = [node('b')];
    expect(carrySelection(prev, next)).toEqual([node('b')]);
  });
});
