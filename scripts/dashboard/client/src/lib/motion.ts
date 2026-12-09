/**
 * The app's motion vocabulary. ONE definition site.
 *
 * Before this file the app had no motion system: every moving thing was a CSS
 * `transition` or an `@keyframes` with a fixed duration. A fixed-duration
 * animation cannot be grabbed and reversed mid-flight, and it cannot inherit
 * the speed the finger was already travelling at, so a drag that ended and an
 * animation that began were always two separate events with a visible seam
 * between them.
 *
 * Springs fix both, because a spring has no timeline to be partway through --
 * it only has a current value, a velocity and a target. Re-pointing the target
 * mid-flight is therefore the normal case, not an interruption.
 *
 * APPLE'S TWO PARAMETERS, AND WHY THEY ARE NOT MOTION'S TWO
 * --------------------------------------------------------
 * Apple asks designers for `damping ratio` and `response`, deliberately hiding
 * mass/stiffness/damping. Motion asks for `bounce` and `duration`. They line up:
 *
 *   bounce   = 1 - dampingRatio     (dampingRatio 1.0 -> bounce 0, no overshoot)
 *   duration = response             (seconds to reach the target, NOT a runtime)
 *
 * `duration` is not how long the animation lasts. A spring's settle time falls
 * out of its parameters and its starting velocity; a hard flick genuinely takes
 * longer to come to rest than a nudge, which is the point.
 *
 * THE HOUSE RULE ON BOUNCE
 * ------------------------
 * Default to critically damped (`bounce: 0`). Overshoot is only honest when the
 * gesture that caused it carried momentum -- a flick, a throw, a drag release.
 * A menu that merely appeared has no momentum to express, so a menu that bounces
 * is lying about physics the user did not perform.
 */

import { animate, type AnimationPlaybackControls } from 'motion';

/** Apple's damping+response, in the units Motion actually takes. */
export interface SpringSpec {
  type: 'spring';
  bounce: number;
  duration: number;
}

/** damping ratio + response (seconds) -> Motion's bounce + duration. */
export function spring(dampingRatio: number, response: number): SpringSpec {
  return { type: 'spring', bounce: Math.max(0, 1 - dampingRatio), duration: response };
}

/**
 * The named springs. Values are Apple's own, from the Designing Fluid Interfaces
 * table -- not invented, and not tuned by eye afterwards.
 */
export const SPRINGS = {
  /** Default for anything a user can touch that has no momentum behind it. */
  ui: spring(1.0, 0.3),
  /** Moving or repositioning a whole surface (panel, floating window). */
  move: spring(1.0, 0.4),
  /** A drawer or sheet released by a finger -- momentum, so a little bounce. */
  sheet: spring(0.8, 0.3),
  /** Rotation. */
  rotate: spring(0.8, 0.4),
} as const;

/**
 * Momentum projection: where a flick is GOING, not where the finger left off.
 *
 * This is Apple's exponential-decay form from the Fluid Interfaces sample code,
 * and it is deliberately NOT the physics-textbook v^2/(2a). Snapping to the
 * nearest boundary from the release POINT is what makes a flick feel like it was
 * ignored; snapping to the nearest boundary from the projected RESTING point is
 * what makes it feel thrown.
 *
 * @param velocity px/sec at release
 * @param decelerationRate 0.998 is the normal scroll feel; 0.99 is snappier
 * @returns the distance in px the gesture would still travel on its own
 */
export function project(velocity: number, decelerationRate = 0.998): number {
  return (velocity / 1000) * decelerationRate / (1 - decelerationRate);
}

/** Pick the snap point nearest a projected endpoint. */
export function nearestSnapPoint(projectedEndpoint: number, snapPoints: number[]): number {
  return snapPoints.reduce((best, p) =>
    Math.abs(p - projectedEndpoint) < Math.abs(best - projectedEndpoint) ? p : best
  );
}

/**
 * Progressive resistance past a boundary. A hard stop reads as "frozen" -- the
 * user cannot tell a limit from a hang. Continuous resistance reads as
 * "responsive, but there is nothing more here", which is the true statement.
 *
 * @param overshoot how far past the bound the pointer is (px, signed)
 * @param dimension the size of the container, which sets how quickly it stiffens
 */
export function rubberband(overshoot: number, dimension: number, constant = 0.55): number {
  const abs = Math.abs(overshoot);
  return (overshoot * dimension * constant) / (dimension + constant * abs);
}

/** Whether the user has asked the OS for less motion. Read live, never cached. */
export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Spring an element to a target, honouring reduced motion.
 *
 * Reduced motion does NOT mean no feedback -- it means the non-vestibular
 * equivalent. The element still arrives, and it still arrives because of what
 * the user did; it just does not travel there. Overshoot is dropped outright,
 * because bounce is pure vestibular decoration.
 *
 * Always animates from the element's CURRENT rendered value (Motion reads the
 * live style), so calling this again mid-flight re-targets instead of jumping
 * back to a stale start value.
 *
 * @param velocity px/sec, handed straight from the gesture that preceded this.
 *   Passing it is what removes the seam between dragging and animating.
 */
export function springTo(
  element: Element,
  keyframes: Record<string, number | string>,
  options: { spring?: SpringSpec; velocity?: number } = {},
): AnimationPlaybackControls {
  const { spring: springSpec = SPRINGS.ui, velocity } = options;

  if (prefersReducedMotion()) {
    return animate(element, keyframes, { duration: 0.01, ease: 'linear' });
  }

  return animate(element, keyframes, {
    ...springSpec,
    ...(velocity !== undefined ? { velocity } : {}),
  });
}
