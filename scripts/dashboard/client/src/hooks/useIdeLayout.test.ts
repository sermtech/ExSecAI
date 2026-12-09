// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useIdeLayout } from './useIdeLayout';
import { COLLAPSED_RAIL_PX } from '../components/ide/ide-layout';

function fakePanel(initial = { collapsed: false, size: 240 }) {
  const state = { ...initial };
  return {
    handle: {
      collapse: vi.fn(() => { state.collapsed = true; state.size = COLLAPSED_RAIL_PX; }),
      expand: vi.fn(() => { state.collapsed = false; }),
      getSize: vi.fn(() => ({ asPercentage: 20, inPixels: state.size })),
      isCollapsed: vi.fn(() => state.collapsed),
      resize: vi.fn((size: number | string) => { state.collapsed = false; state.size = Number(size); }),
    },
    state,
  };
}

beforeEach(() => localStorage.clear());

describe('useIdeLayout', () => {
  it('starts with the terminal below the editor and remembers a move', () => {
    const { result, unmount } = renderHook(() => useIdeLayout());
    expect(result.current.panelPos).toBe('bottom');
    act(() => result.current.togglePanelPos());
    expect(result.current.panelPos).toBe('right');
    unmount();

    const second = renderHook(() => useIdeLayout());
    expect(second.result.current.panelPos).toBe('right');
  });

  it('collapses a pane and expands it back to the width it had', () => {
    const { result } = renderHook(() => useIdeLayout());
    const panel = fakePanel();
    result.current.sidebar.ref.current = panel.handle;

    // The pane reports its size as the user drags it wider.
    act(() => result.current.sidebar.onResize({ asPercentage: 26, inPixels: 312 }));
    expect(result.current.sidebar.collapsed).toBe(false);

    act(() => result.current.sidebar.toggle());
    expect(panel.handle.collapse).toHaveBeenCalled();

    act(() => result.current.sidebar.onResize({ asPercentage: 4, inPixels: COLLAPSED_RAIL_PX }));
    expect(result.current.sidebar.collapsed).toBe(true);

    act(() => result.current.sidebar.toggle());
    expect(panel.handle.resize).toHaveBeenCalledWith(312);
  });

  it('restores the remembered width after a reload, not the minimum', () => {
    const first = renderHook(() => useIdeLayout());
    first.result.current.sidebar.ref.current = fakePanel().handle;
    act(() => first.result.current.sidebar.onResize({ asPercentage: 26, inPixels: 305 }));
    first.unmount();

    const second = renderHook(() => useIdeLayout());
    const panel = fakePanel({ collapsed: true, size: COLLAPSED_RAIL_PX });
    second.result.current.sidebar.ref.current = panel.handle;
    act(() => second.result.current.sidebar.toggle());
    expect(panel.handle.resize).toHaveBeenCalledWith(305);
  });

  it('never remembers the collapsed width as the width to come back to', () => {
    const { result } = renderHook(() => useIdeLayout());
    const panel = fakePanel({ collapsed: true, size: COLLAPSED_RAIL_PX });
    result.current.sidebar.ref.current = panel.handle;
    act(() => result.current.sidebar.onResize({ asPercentage: 4, inPixels: COLLAPSED_RAIL_PX }));
    act(() => result.current.sidebar.toggle());
    // Falls back to the default rather than re-expanding to the rail width.
    expect(panel.handle.resize).toHaveBeenCalledWith(240);
  });

  it('keeps a separate remembered size for the terminal in each position', () => {
    const { result } = renderHook(() => useIdeLayout());
    const panel = fakePanel();
    result.current.terminal.ref.current = panel.handle;

    act(() => result.current.terminal.onResize({ asPercentage: 30, inPixels: 260 }));
    act(() => result.current.togglePanelPos());          // bottom -> right
    act(() => result.current.terminal.onResize({ asPercentage: 30, inPixels: 420 }));
    act(() => result.current.togglePanelPos());          // right -> bottom

    act(() => result.current.terminal.ref.current!.collapse());
    act(() => result.current.terminal.toggle());
    expect(panel.handle.resize).toHaveBeenLastCalledWith(260);
  });

  it('binds Ctrl+B, Ctrl+Alt+B and Ctrl+J', () => {
    const { result } = renderHook(() => useIdeLayout());
    const side = fakePanel(); const tree = fakePanel(); const term = fakePanel();
    result.current.sidebar.ref.current = side.handle;
    result.current.tree.ref.current = tree.handle;
    result.current.terminal.ref.current = term.handle;

    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true })); });
    expect(side.handle.collapse).toHaveBeenCalled();

    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, altKey: true, bubbles: true })); });
    expect(tree.handle.collapse).toHaveBeenCalled();

    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', ctrlKey: true, bubbles: true })); });
    expect(term.handle.collapse).toHaveBeenCalled();
  });

  it('leaves the keys to the shell when focus is inside a terminal', () => {
    document.body.innerHTML = '<div class="xterm-container"><textarea id="t"></textarea></div>';
    const { result } = renderHook(() => useIdeLayout());
    const side = fakePanel();
    result.current.sidebar.ref.current = side.handle;

    const target = document.getElementById('t')!;
    act(() => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true }));
    });
    expect(side.handle.collapse).not.toHaveBeenCalled();
  });
});
