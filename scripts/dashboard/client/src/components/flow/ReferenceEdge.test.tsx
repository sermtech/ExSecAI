// @vitest-environment jsdom
/**
 * jsdom cannot paint an edge inside React Flow (no measured nodes), so the line
 * is mounted directly, as `FlowEdge.test.tsx` does. Pointer-events on the hit
 * stroke and the look of the dots are checked in a browser.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/react';
import { Position, ReactFlowProvider, type EdgeProps } from '@xyflow/react';

import ReferenceEdge from './ReferenceEdge';
import { referenceHighlight } from '../../lib/reference-highlight';

afterEach(() => { cleanup(); referenceHighlight.clear(); });

const props = (problem: string | null): EdgeProps => ({
  id: 'ref:a>b', source: 'a', target: 'b', sourceX: 0, sourceY: 0, targetX: 100, targetY: 100,
  sourcePosition: Position.Right, targetPosition: Position.Right,
  data: { role: 'reference', settings: [{ setting: 'agent.prompt', expr: 'a.x', problem }], problem },
} as unknown as EdgeProps);

const mount = (problem: string | null = null) => render(
  <ReactFlowProvider><svg><ReferenceEdge {...props(problem)} /></svg></ReactFlowProvider>,
);

describe('ReferenceEdge', () => {
  it('draws a dotted path and a dot at the consumer, with no arrowhead marker', () => {
    const { container } = mount();
    expect(container.querySelector('path.flow-reference-path')).not.toBeNull();
    const dot = container.querySelector('circle.flow-reference-dot');
    expect(dot?.getAttribute('cx')).toBe('100');
    expect(dot?.getAttribute('cy')).toBe('100');
    expect(container.querySelector('[marker-end]')).toBeNull();
  });

  it('hovering lights both endpoint nodes; leaving clears', () => {
    const { container } = mount();
    const g = container.querySelector('g.flow-reference') as SVGGElement;
    fireEvent.mouseEnter(g);
    expect(referenceHighlight.stateOf('a')).toBe('on');
    expect(referenceHighlight.stateOf('b')).toBe('on');
    expect(referenceHighlight.stateOf('c')).toBe('dim');
    fireEvent.mouseLeave(g);
    expect(referenceHighlight.stateOf('c')).toBeNull();
  });

  it('marks a problem line, which the CSS draws in the error colour', () => {
    const { container } = mount('node "a" is not upstream of "b"');
    const g = container.querySelector('g.flow-reference') as SVGGElement;
    expect(g.getAttribute('class')).toContain('flow-reference-problem');
    expect(g.getAttribute('data-reference-problem')).toBe('true');
  });

  it('a healthy line is not marked', () => {
    const { container } = mount();
    expect(container.querySelector('g.flow-reference')?.getAttribute('class')).not.toContain('flow-reference-problem');
  });
});
