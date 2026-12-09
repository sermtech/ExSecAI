// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useDockState, DEFAULT_DOCK_STATE } from './useDockState';

describe('useDockState', () => {
  it('defaults when storage is empty', () => {
    const { result } = renderHook(() => useDockState('ws-defaults'));
    expect(result.current.open).toBe(DEFAULT_DOCK_STATE.open);
    expect(result.current.collapsed).toBe(DEFAULT_DOCK_STATE.collapsed);
    expect(result.current.mode).toBe(DEFAULT_DOCK_STATE.mode);
    expect(result.current.width).toBe(DEFAULT_DOCK_STATE.width);
    expect(result.current.float).toEqual(DEFAULT_DOCK_STATE.float);
  });

  it('clamps setWidth to maxWidth (default 720)', () => {
    const { result } = renderHook(() => useDockState('ws-clamp-max'));
    act(() => result.current.setWidth(9999));
    expect(result.current.width).toBe(720);
  });

  it('clamps setWidth to minWidth (default 320)', () => {
    const { result } = renderHook(() => useDockState('ws-clamp-min'));
    act(() => result.current.setWidth(10));
    expect(result.current.width).toBe(320);
  });

  it('clamps setWidth to custom min/max options', () => {
    const { result } = renderHook(() => useDockState('ws-clamp-custom', { minWidth: 200, maxWidth: 400 }));
    act(() => result.current.setWidth(1000));
    expect(result.current.width).toBe(400);
    act(() => result.current.setWidth(1));
    expect(result.current.width).toBe(200);
  });

  it('persists changes and a fresh hook instance for the same workspaceId reads them back', () => {
    const first = renderHook(() => useDockState('ws-persist'));
    act(() => {
      first.result.current.setMode('floating');
      first.result.current.setWidth(500);
    });
    expect(first.result.current.mode).toBe('floating');
    expect(first.result.current.width).toBe(500);
    first.unmount();

    const second = renderHook(() => useDockState('ws-persist'));
    expect(second.result.current.mode).toBe('floating');
    expect(second.result.current.width).toBe(500);
  });

  it('open/close/toggleOpen mutate the open flag', () => {
    const { result } = renderHook(() => useDockState('ws-open'));
    expect(result.current.open).toBe(false);
    act(() => result.current.openDock());
    expect(result.current.open).toBe(true);
    act(() => result.current.closeDock());
    expect(result.current.open).toBe(false);
    act(() => result.current.toggleOpen());
    expect(result.current.open).toBe(true);
  });

  it('setCollapsed and setFloat update their slices', () => {
    const { result } = renderHook(() => useDockState('ws-collapse-float'));
    act(() => result.current.setCollapsed(true));
    expect(result.current.collapsed).toBe(true);
    act(() => result.current.setFloat({ x: 10, y: 20 }));
    expect(result.current.float).toEqual({ x: 10, y: 20, w: 420, h: 520 });
  });

  it('setMode switches between docked and floating', () => {
    const { result } = renderHook(() => useDockState('ws-mode'));
    expect(result.current.mode).toBe('docked');
    act(() => result.current.setMode('floating'));
    expect(result.current.mode).toBe('floating');
  });

  it('different workspaceIds persist under different storage keys', () => {
    const a = renderHook(() => useDockState('ws-a'));
    act(() => a.result.current.setWidth(600));
    a.unmount();

    const b = renderHook(() => useDockState('ws-b'));
    expect(b.result.current.width).toBe(DEFAULT_DOCK_STATE.width);

    const aAgain = renderHook(() => useDockState('ws-a'));
    expect(aAgain.result.current.width).toBe(600);

    expect(window.localStorage.getItem('agent-dock:ws-a')).not.toBeNull();
    expect(window.localStorage.getItem('agent-dock:ws-b')).not.toBeNull();
  });

  it('does not throw when window/localStorage is unavailable (SSR/headless safe)', () => {
    const originalLocalStorage = window.localStorage;
    // @ts-expect-error -- simulate an environment without localStorage
    delete window.localStorage;

    try {
      expect(() => {
        const { result } = renderHook(() => useDockState('ws-no-storage'));
        act(() => result.current.setWidth(500));
        expect(result.current.width).toBe(500);
      }).not.toThrow();
    } finally {
      Object.defineProperty(window, 'localStorage', {
        value: originalLocalStorage,
        writable: true,
        configurable: true,
      });
    }
  });
});
