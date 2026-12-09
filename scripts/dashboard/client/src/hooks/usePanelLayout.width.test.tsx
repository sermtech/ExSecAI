// @vitest-environment jsdom
/**
 * The chat panel's WIDTH: up to 2/3 of the window, snapping to 1/3, 1/2, 2/3
 * (and any width the caller adds, e.g. "the navigator fits beside the chat")
 * while dragging, a double-click on the edge that steps through the thirds, and
 * the kebab's presets (owner request 2026-10-28).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useEffect } from 'react';
import { render, cleanup, fireEvent, act } from '@testing-library/react';
import {
  usePanelLayout, snapPanelWidth, panelMaxWidth, nextPresetWidth, PANEL_WIDTH_PRESETS,
} from './usePanelLayout';

const VIEWPORT = 1800; // 1/3 = 600, 1/2 = 900, 2/3 = 1200
const dockedWidth = () => document.documentElement.style.getPropertyValue('--panel-docked-width');

let latest: ReturnType<typeof usePanelLayout>;
function Harness({ extra }: { extra?: () => number[] }) {
  const layout = usePanelLayout({ isOpen: true, isMobile: false, extraSnapWidths: extra });
  const { panelRef, panelStyle, resizeDrag, cycleWidth } = layout;
  useEffect(() => { latest = layout; });
  return (
    <div ref={panelRef} style={panelStyle}>
      <div data-testid="edge" {...resizeDrag} onDoubleClick={cycleWidth} />
    </div>
  );
}

/** Drag the panel's left edge by `dx` (negative = wider) and release. */
function drag(edge: HTMLElement, dx: number) {
  fireEvent.pointerDown(edge, { clientX: 1000, pointerId: 1, button: 0 });
  fireEvent.pointerMove(edge, { clientX: 1000 + dx, pointerId: 1 });
  fireEvent.pointerUp(edge, { clientX: 1000 + dx, pointerId: 1 });
}

beforeEach(() => {
  // jsdom has no pointer capture; usePointerDrag calls it on every press.
  HTMLElement.prototype.setPointerCapture = vi.fn();
  localStorage.clear();
  localStorage.setItem('secretary-panel-mode', 'docked');
  localStorage.setItem('secretary-panel-width', '500');
  window.innerWidth = VIEWPORT;
});
afterEach(cleanup);

describe('panel width math (pure)', () => {
  it('the cap is 2/3 of the window', () => {
    expect(panelMaxWidth(VIEWPORT)).toBe(1200);
  });

  it('a width within the snap radius of a third or a half lands on it', () => {
    expect(snapPanelWidth(890, VIEWPORT)).toBe(900);
    expect(snapPanelWidth(615, VIEWPORT)).toBe(600);
    expect(snapPanelWidth(1185, VIEWPORT)).toBe(1200);
  });

  it('a width between snap points is left alone', () => {
    expect(snapPanelWidth(750, VIEWPORT)).toBe(750);
  });

  it('an extra snap point (the navigator-fits width) counts too', () => {
    expect(snapPanelWidth(630, VIEWPORT, [644])).toBe(644);
  });

  it('never past 2/3 and never under the minimum', () => {
    expect(snapPanelWidth(1500, VIEWPORT)).toBe(1200);
    expect(snapPanelWidth(100, VIEWPORT)).toBe(320);
  });

  it('the next preset steps up through the thirds and wraps to the smallest', () => {
    expect(nextPresetWidth(500, VIEWPORT)).toBe(600);
    expect(nextPresetWidth(600, VIEWPORT)).toBe(900);
    expect(nextPresetWidth(900, VIEWPORT)).toBe(1200);
    expect(nextPresetWidth(1200, VIEWPORT)).toBe(600);
  });
});

describe('usePanelLayout: dragging the edge', () => {
  it('snaps to 1/2 when released near it, and saves the snapped width', () => {
    const { getByTestId } = render(<Harness />);
    drag(getByTestId('edge'), -390); // 500 -> 890
    expect(dockedWidth()).toBe('900px');
    expect(localStorage.getItem('secretary-panel-width')).toBe('900');
  });

  it('can reach 2/3 of the window (was capped at 1/2)', () => {
    const { getByTestId } = render(<Harness />);
    drag(getByTestId('edge'), -1000);
    expect(localStorage.getItem('secretary-panel-width')).toBe('1200');
  });

  it('a free width between snap points stays where it was dropped', () => {
    const { getByTestId } = render(<Harness />);
    drag(getByTestId('edge'), -250); // 750
    expect(localStorage.getItem('secretary-panel-width')).toBe('750');
  });

  it('snaps to the extra width the caller supplies', () => {
    const { getByTestId } = render(<Harness extra={() => [644]} />);
    drag(getByTestId('edge'), -130); // 630
    expect(localStorage.getItem('secretary-panel-width')).toBe('644');
  });

  it('a tap on the edge (no movement) never moves the panel onto a snap point', () => {
    localStorage.setItem('secretary-panel-width', '610');
    const { getByTestId } = render(<Harness />);
    drag(getByTestId('edge'), 0);
    expect(localStorage.getItem('secretary-panel-width')).toBe('610');
  });

  it('a double-click on the edge steps 1/3 -> 1/2 -> 2/3 -> 1/3', () => {
    const { getByTestId } = render(<Harness />);
    const edge = getByTestId('edge');
    const seen: string[] = [];
    for (let i = 0; i < 4; i++) {
      fireEvent.doubleClick(edge);
      seen.push(localStorage.getItem('secretary-panel-width')!);
    }
    expect(seen).toEqual(['600', '900', '1200', '600']);
  });
});

describe('usePanelLayout: width presets', () => {
  it('picking 2/3 sets the width and reports it as the active preset', () => {
    render(<Harness />);
    expect(latest.widthPreset).toBeNull();
    const twoThirds = PANEL_WIDTH_PRESETS[2];
    act(() => latest.setWidthPreset(twoThirds));
    expect(dockedWidth()).toBe('1200px');
    expect(latest.widthPreset).toBe(twoThirds);
  });

  it('floating keeps its RIGHT edge where it was, as dragging the left edge does', () => {
    localStorage.setItem('secretary-panel-mode', 'floating');
    localStorage.setItem('secretary-panel-width', '400');
    localStorage.setItem('secretary-panel-float-pos', JSON.stringify({ x: 1000, y: 60 }));
    render(<Harness />);
    act(() => latest.setWidthPreset(PANEL_WIDTH_PRESETS[1])); // 400 -> 900
    expect(latest.panelStyle.left).toBe(500);
  });

  it('floating never moves its left edge off the window', () => {
    localStorage.setItem('secretary-panel-mode', 'floating');
    localStorage.setItem('secretary-panel-width', '400');
    localStorage.setItem('secretary-panel-float-pos', JSON.stringify({ x: 200, y: 60 }));
    render(<Harness />);
    act(() => latest.setWidthPreset(PANEL_WIDTH_PRESETS[2]));
    expect(latest.panelStyle.left).toBe(0);
  });
});
