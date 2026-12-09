import { useCallback, useEffect, useRef } from 'react';

/**
 * The app's ONE drag primitive: Pointer Events, capture, grab offset, velocity.
 *
 * WHY THIS EXISTS
 * ---------------
 * Every draggable surface in the app was written against `mousedown` +
 * `document.mousemove`. That has three defects, and they are not stylistic:
 *
 *  1. It does not exist on touch. The chat panel could not be resized or moved,
 *     and Live Assist's three columns could not be resized, by finger or pen at
 *     all -- on a tablet those controls were decoration.
 *  2. A `mousemove` listener on `document` keeps firing over iframes and other
 *     documents but stops at the window edge, so a fast drag off-screen silently
 *     desynced. `setPointerCapture` retargets every subsequent event for that
 *     pointer id to the captured element instead, which is the supported way to
 *     say "this gesture is mine until I release it".
 *  3. It threw away velocity. Position at release tells you where a gesture
 *     stopped; it cannot tell you where it was GOING, so nothing downstream
 *     could project momentum or hand a starting speed to a spring.
 *
 * WHAT IT GUARANTEES
 * ------------------
 * - Tracking is 1:1 with the pointer and respects the offset from where the
 *   element was actually grabbed, so content never jumps to centre itself under
 *   the finger on contact.
 * - Velocity is measured over a short SAMPLE WINDOW, not from the last two
 *   events. Two adjacent pointermove events can be 2ms apart, which turns a
 *   1px jitter into a reported 500px/sec; and a finger that came to rest before
 *   lifting should report ~0, which only a windowed measurement gets right.
 * - A movement threshold must be crossed before `onMove` fires at all, so a tap
 *   that wobbles stays a tap. `onEnd` still reports `moved: false` for those, so
 *   the caller can treat it as a click.
 */

export interface DragState {
  /** Total movement from the grab point, px. */
  dx: number;
  dy: number;
  /** Current pointer position in client coordinates. */
  x: number;
  y: number;
  /** Release velocity, px/sec. Zero until `onEnd`. */
  vx: number;
  vy: number;
  /** False when the gesture never crossed the threshold -- i.e. it was a tap. */
  moved: boolean;
}

export interface PointerDragOptions {
  onStart?: (e: React.PointerEvent<HTMLElement>) => void;
  onMove?: (state: DragState, e: PointerEvent) => void;
  onEnd?: (state: DragState) => void;
  /** Px of slop before the gesture counts as a drag. ~10px is Apple's feel. */
  threshold?: number;
  /** Set the cursor on <body> for the duration, e.g. 'col-resize'. */
  cursor?: string;
}

/** Only samples inside this window count toward release velocity. */
const VELOCITY_WINDOW_MS = 100;

interface Sample { x: number; y: number; t: number }

export function usePointerDrag(options: PointerDragOptions) {
  // onMove/onEnd are deliberately NOT destructured: the pointer handlers below
  // read them from `optsRef` so that a caller re-creating its callbacks on
  // every render cannot tear down a gesture that is already in progress.
  const { onStart, threshold = 4, cursor } = options;

  // Held in a ref, never state: a drag updates on every frame and re-rendering
  // the owning component 120 times a second is how 1:1 tracking stops being 1:1.
  const drag = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    moved: boolean;
    samples: Sample[];
    target: HTMLElement;
  } | null>(null);

  /*
   * The live callbacks, held in a ref so that a caller re-creating its handlers
   * on every render cannot tear down a gesture that is already in flight.
   *
   * The assignment is in an effect, not in the render body. Writing a ref during
   * render is a real violation and not a lint technicality -- under concurrent
   * rendering a render can be thrown away and re-run, so a ref written there can
   * end up holding callbacks from a render that never committed. An effect runs
   * after commit, and every pointerdown that reads this ref is a user event that
   * by definition happens after a commit, so the ref is always current by the
   * time a gesture can start.
   */
  const optsRef = useRef(options);
  useEffect(() => { optsRef.current = options; });

  const onPointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => {
    // Secondary buttons open context menus; they are not drags.
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);

    drag.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
      samples: [{ x: e.clientX, y: e.clientY, t: e.timeStamp }],
      target,
    };

    const previousCursor = document.body.style.cursor;
    if (cursor) document.body.style.cursor = cursor;

    const handleMove = (ev: PointerEvent) => {
      const d = drag.current;
      if (!d || ev.pointerId !== d.pointerId) return;

      const dx = ev.clientX - d.startX;
      const dy = ev.clientY - d.startY;

      if (!d.moved && Math.hypot(dx, dy) < (optsRef.current.threshold ?? threshold)) {
        // Still inside the slop circle. Keep sampling so that if the gesture
        // does become a drag, its velocity history did not start late.
        d.samples.push({ x: ev.clientX, y: ev.clientY, t: ev.timeStamp });
        return;
      }
      d.moved = true;

      d.samples.push({ x: ev.clientX, y: ev.clientY, t: ev.timeStamp });
      // Keep only the trailing window; an unbounded array would also mean a long
      // slow drag reports the velocity it had a second ago.
      const cutoff = ev.timeStamp - VELOCITY_WINDOW_MS;
      while (d.samples.length > 2 && d.samples[0].t < cutoff) d.samples.shift();

      optsRef.current.onMove?.(
        { dx, dy, x: ev.clientX, y: ev.clientY, vx: 0, vy: 0, moved: true },
        ev,
      );
    };

    const finish = (ev: PointerEvent) => {
      const d = drag.current;
      if (!d || ev.pointerId !== d.pointerId) return;

      const first = d.samples[0];
      const last = { x: ev.clientX, y: ev.clientY, t: ev.timeStamp };
      const elapsed = last.t - first.t;
      // Guard the divide: a pointerup in the same millisecond as the last move
      // would otherwise report Infinity px/sec straight into a spring.
      const vx = elapsed > 0 ? ((last.x - first.x) / elapsed) * 1000 : 0;
      const vy = elapsed > 0 ? ((last.y - first.y) / elapsed) * 1000 : 0;

      optsRef.current.onEnd?.({
        dx: last.x - d.startX,
        dy: last.y - d.startY,
        x: last.x,
        y: last.y,
        vx,
        vy,
        moved: d.moved,
      });

      document.body.style.cursor = previousCursor;
      d.target.removeEventListener('pointermove', handleMove);
      d.target.removeEventListener('pointerup', finish);
      d.target.removeEventListener('pointercancel', finish);
      drag.current = null;
    };

    // Listeners go on the CAPTURED element, not on document: capture already
    // guarantees this element receives the whole gesture, and a document-level
    // listener would additionally see other pointers.
    target.addEventListener('pointermove', handleMove);
    target.addEventListener('pointerup', finish);
    target.addEventListener('pointercancel', finish);

    onStart?.(e);
  }, [cursor, threshold, onStart]);

  return { onPointerDown };
}
