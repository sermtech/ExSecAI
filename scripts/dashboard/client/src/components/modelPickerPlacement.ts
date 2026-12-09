/**
 * Where `ModelPicker`'s open list goes, given the trigger and the viewport.
 *
 * Its own module, not a second export from the component, for the reason
 * `council-cascade.ts` is: a pure decision is testable without mounting
 * anything (and `react-refresh/only-export-components` is a real lint error
 * here).
 */

/** Distance between the trigger and the list. */
const GAP = 4;
/** Breathing room kept against every viewport edge. */
const MARGIN = 8;
export const PREFERRED_WIDTH = 320;
/** What the list used to be at its tallest: `max-h-72` plus the search row. */
export const PREFERRED_MAX_HEIGHT = 325;

export interface DropdownPlacement {
  left: number;
  width: number;
  maxHeight: number;
  /** Set when the list hangs below the trigger. */
  top?: number;
  /**
   * Set when it flips above instead -- anchored by its BOTTOM edge, so a short
   * list still sits against the trigger rather than floating up the screen.
   */
  bottom?: number;
}

/**
 * The list is a `position: fixed` layer, which means a placement that lands past
 * the bottom edge is not merely awkward -- it cannot be scrolled to at all. That
 * is what the old `top: rect.bottom + 4` did on a phone: opened from the chat's
 * mobile bottom sheet on a 390x664 screen it sat at y=636 with height 323, and
 * none of the twenty model rows were reachable. Settings failed the same way
 * whenever the trigger had been scrolled into the lower half of the page.
 *
 * So: pick the side with more room, clamp the width to the screen, and hand back
 * a height the remaining space can actually hold.
 *
 * Pure on purpose -- jsdom has no layout, so this is the only half of the fix a
 * unit test can see. The browser half is `test/manual/model-picker-mobile.mjs`.
 */
export function placeDropdown(
  trigger: { top: number; bottom: number; left: number },
  viewport: { width: number; height: number },
): DropdownPlacement {
  const width = Math.min(PREFERRED_WIDTH, viewport.width - MARGIN * 2);
  const left = Math.max(MARGIN, Math.min(trigger.left, viewport.width - width - MARGIN));

  const spaceBelow = viewport.height - trigger.bottom - GAP - MARGIN;
  const spaceAbove = trigger.top - GAP - MARGIN;

  if (spaceBelow >= spaceAbove) {
    const top = Math.max(MARGIN, trigger.bottom + GAP);
    return { left, width, top, maxHeight: capHeight(viewport.height - top) };
  }
  const bottom = Math.max(MARGIN, viewport.height - trigger.top + GAP);
  return { left, width, bottom, maxHeight: capHeight(viewport.height - bottom) };
}

function capHeight(available: number): number {
  return Math.max(0, Math.min(PREFERRED_MAX_HEIGHT, available - MARGIN));
}
