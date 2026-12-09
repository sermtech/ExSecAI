// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import type React from 'react';
import { SWIPE_MIN_PX, swipeDirection, useSwipe } from './swipe';

const el = document.createElement('div');
const ev = (x: number, y: number, pointerType = 'touch', target: Node = el) =>
  ({ clientX: x, clientY: y, pointerType, currentTarget: el, target }) as unknown as React.PointerEvent;

describe('swipeDirection', () => {
  it('is left for a leftward horizontal move and right for a rightward one', () => {
    expect(swipeDirection({ x: 200, y: 0 }, { x: 100, y: 0 })).toBe('left');
    expect(swipeDirection({ x: 100, y: 0 }, { x: 200, y: 0 })).toBe('right');
  });
  it('is null when the move is shorter than the minimum', () => {
    expect(swipeDirection({ x: 100, y: 0 }, { x: 100 + SWIPE_MIN_PX - 1, y: 0 })).toBeNull();
  });
  it('counts exactly the minimum distance', () => {
    expect(swipeDirection({ x: 100, y: 0 }, { x: 100 + SWIPE_MIN_PX, y: 0 })).toBe('right');
  });
  it('is null when the move is vertical-dominant (a scroll)', () => {
    expect(swipeDirection({ x: 0, y: 0 }, { x: 80, y: 80 })).toBeNull();
    expect(swipeDirection({ x: 0, y: 0 }, { x: 80, y: 40 })).toBeNull();
    expect(swipeDirection({ x: 0, y: 0 }, { x: 80, y: 39 })).toBe('right');
  });
});

describe('useSwipe', () => {
  // Found by test/manual/chat-nav-gestures-walk.mjs: without touch-action pan-y the
  // browser claims a sideways finger move as its own pan and sends pointercancel,
  // never pointerup, so the swipe never fires. The hook names the class it needs.
  // Review 2026-11-09: React bubbles a PORTAL child's events to its React parent,
  // so a drag inside the header kebab's bottom sheet reached the header's swipe.
  it('ignores a pointer that started outside its element (a portal child)', () => {
    const onSwipe = vi.fn();
    const { result } = renderHook(() => useSwipe(onSwipe));
    const portalChild = document.createElement('div');
    result.current.onPointerDown(ev(200, 0, 'touch', portalChild));
    result.current.onPointerUp(ev(50, 0, 'touch', portalChild));
    expect(onSwipe).not.toHaveBeenCalled();
  });

  it('names the touch-action class its element must carry', () => {
    const { result } = renderHook(() => useSwipe(vi.fn()));
    expect(result.current.className).toBe('touch-pan-y');
  });

  it('a touch swipe calls onSwipe with the direction', () => {
    const onSwipe = vi.fn();
    const { result } = renderHook(() => useSwipe(onSwipe));
    result.current.onPointerDown(ev(200, 0));
    result.current.onPointerUp(ev(100, 0));
    expect(onSwipe).toHaveBeenCalledWith('left');
  });
  it('a mouse drag does not', () => {
    const onSwipe = vi.fn();
    const { result } = renderHook(() => useSwipe(onSwipe));
    result.current.onPointerDown(ev(100, 0, 'mouse'));
    result.current.onPointerUp(ev(300, 0, 'mouse'));
    expect(onSwipe).not.toHaveBeenCalled();
  });
  it('a short move does not, and the start is cleared afterwards', () => {
    const onSwipe = vi.fn();
    const { result } = renderHook(() => useSwipe(onSwipe));
    result.current.onPointerDown(ev(100, 0));
    result.current.onPointerUp(ev(120, 0));
    result.current.onPointerUp(ev(300, 0));
    expect(onSwipe).not.toHaveBeenCalled();
  });
  it('cancel clears the start', () => {
    const onSwipe = vi.fn();
    const { result } = renderHook(() => useSwipe(onSwipe));
    result.current.onPointerDown(ev(100, 0));
    result.current.onPointerCancel();
    result.current.onPointerUp(ev(300, 0));
    expect(onSwipe).not.toHaveBeenCalled();
  });
  it('keeps stable handlers and calls the latest onSwipe', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { result, rerender } = renderHook(({ cb }) => useSwipe(cb), { initialProps: { cb: first } });
    const before = result.current;
    rerender({ cb: second });
    expect(result.current).toBe(before);
    result.current.onPointerDown(ev(0, 0));
    result.current.onPointerUp(ev(100, 0));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith('right');
  });
});
