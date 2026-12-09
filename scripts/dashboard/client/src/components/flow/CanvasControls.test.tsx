// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';

import CanvasControls from './CanvasControls';
import FLOW_CANVAS_SOURCE from './FlowCanvas.tsx?raw';
import CANVAS_CONTROLS_SOURCE from './CanvasControls.tsx?raw';
import PAGE_SOURCE from '../../pages/AutomationsPage.tsx?raw';
import AGENTS_SOURCE from '../../AGENTS.md?raw';

afterEach(cleanup);

/*
 * React Flow paints its controls from `--xy-controls-*`, whose defaults are a
 * near-white button (#fefefe): on every dark theme the panel drew as a bright
 * strip (2026-10-20). Each variable must point at a theme token so the panel
 * reskins with the theme.
 */
describe('CanvasControls', () => {
  it('paints the zoom panel from theme tokens, not the library\'s white defaults', () => {
    const { container } = render(<ReactFlowProvider><CanvasControls fitTitle="Fit" /></ReactFlowProvider>);
    const panel = container.querySelector('.react-flow__controls') as HTMLElement;
    expect(panel).toBeTruthy();
    for (const v of ['button-background-color', 'button-background-color-hover', 'button-color', 'button-color-hover', 'button-border-color']) {
      expect(panel.className, `--xy-controls-${v}`).toMatch(new RegExp(String.raw`\[--xy-controls-${v}:[^\]]*var\(--(bg|text|border)-`));
    }
  });
});

/*
 * Fix round 2, finding 11: no caller hides the whole rail since the narrow inspector
 * sheet went (canvas slice 6), so the plumbing and the prose describing it are gone.
 */
describe('no dead "hide the rail" plumbing', () => {
  it('FlowCanvas has no hideOverlays, CanvasControls no hidden prop, AGENTS.md no sheet', () => {
    expect(FLOW_CANVAS_SOURCE).not.toMatch(/hideOverlays/);
    expect(CANVAS_CONTROLS_SOURCE).not.toMatch(/\bhidden\b/);
    expect(AGENTS_SOURCE).not.toMatch(/hideOverlays|max-h-\[55%\]/);
    expect(PAGE_SOURCE).not.toMatch(/inspector sheet/);
    expect(FLOW_CANVAS_SOURCE).not.toMatch(/inspector sheet|opens its sheet/);
  });
});
