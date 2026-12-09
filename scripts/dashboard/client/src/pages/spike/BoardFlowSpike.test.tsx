// @vitest-environment jsdom
/**
 * Does the page actually mount, and does it seed the demo board?
 *
 * The three pure-logic suites next to the components prove the decisions; this
 * proves the wiring holds them together -- that the registry, the canvas, the
 * card node and the store agree well enough to produce a first paint. It is the
 * cheapest stand-in for the browser click-through the spike really wants, and it
 * is what catches "the page throws on load" before anyone opens it.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { demoBoard } from '../../components/spike/board-flow/demoBoard';

import BoardFlowSpike from './BoardFlowSpike';
import { STORAGE_KEY } from '../../components/spike/board-flow/boardStore';

// React Flow measures its pane with ResizeObserver, which jsdom does not have.
class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  window.localStorage.clear();
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = StubResizeObserver;
  if (!window.matchMedia) {
    window.matchMedia = ((q: string) => ({
      matches: false, media: q, onchange: null,
      addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false,
      addListener() {}, removeListener() {},
    })) as unknown as typeof window.matchMedia;
  }
});

afterEach(cleanup);

describe('BoardFlowSpike', () => {
  it('mounts with the demo board when localStorage is empty', () => {
    render(<BoardFlowSpike />);
    expect(screen.getByText('Vision board')).toBeDefined();
    // 8 demo cards, and the toolbar says so rather than the test guessing.
    expect(screen.getByText(/8 cards/)).toBeDefined();
    expect(screen.getByText(/8 still demo/)).toBeDefined();
  });

  it('renders the cards themselves through the registry', () => {
    render(<BoardFlowSpike />);
    // A note card's markdown, a quote card's attribution and a video card's
    // provider -- three different Renderers, so this is the registry path and
    // not one lucky component.
    expect(screen.getByText('The board is the inbox')).toBeDefined();
    expect(screen.getByText('the reason this has edges')).toBeDefined();
    expect(screen.getByText('YouTube')).toBeDefined();
  });

  it('sizes each node from its own card.size, so a resize can persist', () => {
    // React Flow only honours a per-node width/height if the node object
    // carries them; without this the cards all render at the CSS default and a
    // resize survives the drag but not the next render.
    const { container } = render(<BoardFlowSpike />);
    const nodes = container.querySelectorAll<HTMLElement>('.react-flow__node');
    const expected = demoBoard().cards;
    expect(nodes.length).toBe(expected.length);
    expect(nodes[0].style.width).toBe(`${expected[0].size.w}px`);
    expect(nodes[0].style.height).toBe(`${expected[0].size.h}px`);
  });

  it('reports a corrupt stored board instead of silently replacing it', () => {
    window.localStorage.setItem(STORAGE_KEY, '{"schemaVersion":99}');
    render(<BoardFlowSpike />);
    expect(screen.getByText(/not a v1 board/)).toBeDefined();
    // And it has NOT overwritten the blob on the way past.
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('{"schemaVersion":99}');
  });
});
