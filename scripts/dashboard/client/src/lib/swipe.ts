import { useCallback, useEffect, useMemo, useRef } from 'react';
import type React from 'react';

/*
 * ONE RULE FOR EVERY SIDEWAYS SWIPE (the toast's dismiss, the chat header's
 * change-chat). A swipe is a FINGER move of at least SWIPE_MIN_PX where the
 * horizontal part dominates (more than twice the vertical), so a vertical scroll
 * never counts; a mouse drag is a text selection and is ignored. Judged on
 * release, so a caller needs no move tracking.
 *
 * THE ELEMENT MUST CARRY `touch-action: pan-y` (`useSwipe().className`): without
 * it the browser claims a sideways finger move as its own pan and sends
 * pointercancel, never pointerup, so the swipe never fires (found by
 * test/manual/chat-nav-gestures-walk.mjs on the chat header; the toast had it).
 */
export const SWIPE_CLASS = 'touch-pan-y';
export const SWIPE_MIN_PX = 60;

export type SwipeDir = 'left' | 'right';

export function swipeDirection(start: { x: number; y: number }, end: { x: number; y: number }): SwipeDir | null {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) <= 2 * Math.abs(dy)) return null;
  return dx < 0 ? 'left' : 'right';
}

export function useSwipe(onSwipe: (dir: SwipeDir) => void): {
  onPointerDown: (e: React.PointerEvent) => void;
  onPointerUp: (e: React.PointerEvent) => void;
  onPointerCancel: () => void;
  /** The touch-action class the swiped element needs (see above). */
  className: string;
} {
  const start = useRef<{ x: number; y: number } | null>(null);
  const latest = useRef(onSwipe);
  useEffect(() => { latest.current = onSwipe; }, [onSwipe]);

  const onPointerDown = useCallback((e: React.PointerEvent) => {
    // React bubbles a PORTAL child's events to its React parent (the header kebab's
    // bottom sheet is one): only a press that started on this element's own DOM counts.
    const own = (e.currentTarget as Node).contains(e.target as Node);
    start.current = own && e.pointerType !== 'mouse' ? { x: e.clientX, y: e.clientY } : null;
  }, []);
  const onPointerUp = useCallback((e: React.PointerEvent) => {
    const from = start.current;
    start.current = null;
    if (!from) return;
    const dir = swipeDirection(from, { x: e.clientX, y: e.clientY });
    if (dir) latest.current(dir);
  }, []);
  const onPointerCancel = useCallback(() => { start.current = null; }, []);

  return useMemo(() => ({ onPointerDown, onPointerUp, onPointerCancel, className: SWIPE_CLASS }), [onPointerDown, onPointerUp, onPointerCancel]);
}
