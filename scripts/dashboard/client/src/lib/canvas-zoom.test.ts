/**
 * ONE DEFINITION OF "READABLE", SHARED BY BOTH CANVASES.
 *
 * Measured in a real browser on 2026-09-18 at 1600x1000, against the owner's own
 * data:
 *
 *   - `/automations` (FlowCanvas, floor 0.65): 3 of 14 nodes inside the pane on
 *     open, 7 of 14 after pressing fit. Readable, and most of the graph is
 *     somewhere else.
 *   - `/workflows/:id` (WorkflowEditor, NO fitViewOptions and minZoom 0.3): 2 of
 *     28 on open at zoom 0.3, node labels rendering at an EFFECTIVE 4.8px. It
 *     looked like an empty canvas with two specks, and it is what the owner meant
 *     by "I have nodes and can't do anything with it".
 *
 * Two canvases had two different answers to the same question, which is how the
 * two copies start disagreeing. The number lives here now, and each canvas gets
 * BOTH behaviours on purpose: open at a floor you can read, and an explicit
 * control that shows the whole graph however small.
 */
import { describe, it, expect } from 'vitest';

import FLOW_CANVAS_SOURCE from '../components/flow/FlowCanvas.tsx?raw';
import WORKFLOW_EDITOR_SOURCE from '../components/workflow/WorkflowEditor.tsx?raw';
import CANVAS_CONTROLS_SOURCE from '../components/flow/CanvasControls.tsx?raw';
import {
  ABSOLUTE_MIN_ZOOM,
  READABLE_FIT,
  READABLE_MIN_ZOOM,
  WHOLE_GRAPH_FIT,
} from './canvas-zoom';

/** Node label text is 16px in CSS on both canvases; the zoom scales it. */
const BASE_FONT_PX = 16;

describe('the readable floor', () => {
  it('keeps a node label legible at the opening zoom', () => {
    // 4.8px was measured and is not readable. 10px is.
    expect(READABLE_MIN_ZOOM * BASE_FONT_PX).toBeGreaterThanOrEqual(10);
  });

  it('is what the opening fit floors at', () => {
    expect(READABLE_FIT.minZoom).toBe(READABLE_MIN_ZOOM);
  });

  it('is NOT imposed on an explicit "show me everything"', () => {
    // The whole point of the second control: the user asked for the shape, and
    // a shape you cannot read is still the answer to that question.
    expect(WHOLE_GRAPH_FIT.minZoom).toBeLessThan(READABLE_MIN_ZOOM);
  });

  it('leaves room below it for a graph that genuinely is that wide', () => {
    // A component `minZoom` above `WHOLE_GRAPH_FIT.minZoom` would silently clamp
    // the explicit fit -- React Flow bounds fitView by the component's own floor,
    // which is exactly why the 28-node workflow stopped at 23 of 28.
    expect(ABSOLUTE_MIN_ZOOM).toBeLessThanOrEqual(WHOLE_GRAPH_FIT.minZoom * 2);
    expect(ABSOLUTE_MIN_ZOOM).toBeLessThan(READABLE_MIN_ZOOM);
  });
});

describe('both canvases read the shared rule', () => {
  // A source-text guard, the same shape as `flow-graph.test.ts`'s drift guard
  // against the engine schema. A canvas that hardcodes its own floor again is
  // the defect this module exists to stop, and nothing else would catch it.
  it('FlowCanvas takes its fit options from canvas-zoom', () => {
    expect(FLOW_CANVAS_SOURCE).toMatch(/from '\.\.\/\.\.\/lib\/canvas-zoom'/);
    expect(FLOW_CANVAS_SOURCE).toContain('READABLE_FIT');
    expect(FLOW_CANVAS_SOURCE).toContain('<CanvasControls');
  });

  it('WorkflowEditor takes its fit options from canvas-zoom', () => {
    expect(WORKFLOW_EDITOR_SOURCE).toMatch(/from '\.\.\/\.\.\/lib\/canvas-zoom'/);
    expect(WORKFLOW_EDITOR_SOURCE).toContain('READABLE_FIT');
    expect(WORKFLOW_EDITOR_SOURCE).toContain('<CanvasControls');
  });

  // Both canvases' "fit whole graph" button is ONE component since 2026-10-20.
  it('the shared CanvasControls fits the whole graph from canvas-zoom', () => {
    expect(CANVAS_CONTROLS_SOURCE).toMatch(/from '\.\.\/\.\.\/lib\/canvas-zoom'/);
    expect(CANVAS_CONTROLS_SOURCE).toContain('WHOLE_GRAPH_FIT');
  });

  // The dotted background and the themed minimap are ONE component since slice 8
  // (2026-10-30): the two copies had already drifted (dot gap 16 vs 18, the
  // minimap's corner offset on one only).
  it('both canvases draw their backdrop with the shared CanvasBackdrop', () => {
    for (const src of [FLOW_CANVAS_SOURCE, WORKFLOW_EDITOR_SOURCE]) {
      expect(src).toContain('<CanvasBackdrop');
      expect(src).not.toMatch(/<MiniMap\b/);
      expect(src).not.toMatch(/<Background\b/);
    }
  });

  it('neither canvas still hardcodes a fit floor of its own', () => {
    for (const src of [FLOW_CANVAS_SOURCE, WORKFLOW_EDITOR_SOURCE]) {
      const inlineFitOptions = /fitViewOptions=\{\{/.exec(src);
      expect(inlineFitOptions).toBeNull();
    }
  });
});
