// @vitest-environment jsdom
/**
 * TASKS-40: the board had arrow buttons and wheel-to-horizontal code, and
 * neither ever worked. The hook wired its listeners in a mount-only effect,
 * but the scroller renders only AFTER the projects load, so at mount the ref
 * was null and nothing was ever attached.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { useState } from 'react';
import { useBoardScroll } from './useBoardScroll';

afterEach(cleanup);

/** jsdom has no layout: give the board a measured overflow. */
function sized(el: HTMLElement, { scrollWidth, clientWidth, scrollHeight = 0, clientHeight = 0 }: Record<string, number>) {
  Object.defineProperty(el, 'scrollWidth', { configurable: true, value: scrollWidth });
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: clientWidth });
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: scrollHeight });
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: clientHeight });
}

function Board({ loaded }: { loaded: boolean }) {
  const { scrollRef, canScrollRight } = useBoardScroll();
  if (!loaded) return <div>loading</div>;
  return (
    <div>
      <span>{canScrollRight ? 'arrow right' : 'no arrow'}</span>
      <div data-testid="board" ref={(el) => { if (el) sized(el, { scrollWidth: 1200, clientWidth: 600 }); scrollRef(el); }}>
        <div data-testid="column" className="overflow-y-auto" />
        <div data-testid="long-column" className="overflow-y-auto" ref={(el) => { if (el) sized(el, { scrollWidth: 0, clientWidth: 0, scrollHeight: 900, clientHeight: 300 }); }} />
      </div>
    </div>
  );
}

function Harness() {
  const [loaded, setLoaded] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setLoaded(true)}>load</button>
      <Board loaded={loaded} />
    </>
  );
}

describe('useBoardScroll', () => {
  it('wires the board that appears after loading: arrows show, the wheel pans', () => {
    render(<Harness />);
    act(() => { fireEvent.click(screen.getByText('load')); });
    expect(screen.getByText('arrow right')).toBeTruthy();
    const board = screen.getByTestId('board');
    fireEvent.wheel(screen.getByTestId('column'), { deltaY: 120 });
    expect(board.scrollLeft).toBe(120);
  });

  it('leaves the wheel to a column that can scroll its own list', () => {
    render(<Harness />);
    act(() => { fireEvent.click(screen.getByText('load')); });
    const board = screen.getByTestId('board');
    fireEvent.wheel(screen.getByTestId('long-column'), { deltaY: 120 });
    expect(board.scrollLeft).toBe(0);
  });
});
