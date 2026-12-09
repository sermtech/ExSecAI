/**
 * Pure geometry helpers for the Space chat dock's layout (Task 5: docked
 * resize handle, floating window drag/resize, mobile breakpoint). No React,
 * no DOM -- unit-tested directly.
 */

/** Below this Space-surface width, the side dock is not viable; the dock
 *  renders as a bottom sheet and undock/float is disabled. Mirrors the
 *  design brief's "< ~720px surface" mobile fallback (independent of the
 *  app-shell's own useIsMobile/useIsCompact breakpoints, which measure the
 *  viewport, not this specific surface). */
export const DOCK_MOBILE_BREAKPOINT = 720;

export function isMobileSurface(surfaceWidth: number): boolean {
  return surfaceWidth > 0 && surfaceWidth < DOCK_MOBILE_BREAKPOINT;
}

/**
 * Clamp the docked panel's width to [minWidth, min(maxWidth, 40% of the
 * surface)]. When the surface is too narrow for even minWidth (e.g. a
 * momentarily-0 measurement before layout), fall back to minWidth so the
 * caller never receives NaN or a negative width.
 */
export function clampDockWidth(
  width: number,
  surfaceWidth: number,
  minWidth: number,
  maxWidth: number,
): number {
  const surfaceCap = surfaceWidth > 0 ? surfaceWidth * 0.4 : maxWidth;
  const effectiveMax = Math.max(minWidth, Math.min(maxWidth, surfaceCap));
  return Math.min(effectiveMax, Math.max(minWidth, width));
}

export interface FloatRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SurfaceSize {
  width: number;
  height: number;
}

/**
 * Keep a floating dock window fully on-screen: clamp size to the surface
 * (with a small minimum) and clamp position so the window can't be dragged
 * fully out of view. Pure -- callers pass the current surface size.
 */
export function clampFloatRect(
  rect: FloatRect,
  surface: SurfaceSize,
  minW = 320,
  minH = 240,
): FloatRect {
  const w = Math.max(minW, Math.min(rect.w, Math.max(minW, surface.width)));
  const h = Math.max(minH, Math.min(rect.h, Math.max(minH, surface.height)));
  const maxX = Math.max(0, surface.width - w);
  const maxY = Math.max(0, surface.height - h);
  const x = Math.min(Math.max(0, rect.x), maxX);
  const y = Math.min(Math.max(0, rect.y), maxY);
  return { x, y, w, h };
}
