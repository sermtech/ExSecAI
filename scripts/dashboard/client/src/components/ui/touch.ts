/**
 * Touch rules shared by hand-rolled controls (docs/design/DESIGN-SYSTEM.md Rules
 * H2-H4). The P2 primitives carry the same mechanism in `CONTROL_BASE`; these are
 * for controls whose desktop size the primitives do not offer.
 *
 * TOUCH_HIT: on a finger (`pointer: coarse`, any width) the control's box is at
 * least 44x44, and a square `::before` layer covers its BORDER box, because WebKit
 * hit-tests the ROUNDED shape and a rounded 44px control loses its corners to the
 * parent (ui/AGENTS.md). A mouse keeps the control's own size.
 *
 * HOVER_REVEAL: hidden at rest ONLY for a fine pointer, shown there on hover or
 * keyboard focus within the row; always visible on touch, where there is no hover
 * to reveal it. The element's `group` ancestor supplies the hover. No transition
 * here: on a primitive `transition-press` already fades opacity, and a second
 * `transition-*` utility would fight it for `transition-property`. A hand-rolled
 * control adds `transition-opacity` itself.
 */
export const TOUCH_HIT =
  "relative before:absolute before:content-[''] before:-inset-px coarse:min-w-11 coarse:min-h-11";

/**
 * DENSE_HIT: the ONE sanctioned exception to Rule H2, for a control inside a
 * DENSE LIST ROW the owner keeps at desktop density on touch (2026-10-20: the
 * chat navigator's rows -- "I could tap it just fine"; 2026-10-22: the file
 * tree's rows, through `OverflowMenu dense`). The control keeps its
 * own size on every pointer, so the row is not stretched to 44px, and a square
 * `::before` layer 4px past its border box gives it a 26px tap area (Rule H1's
 * 24px floor) that never reaches into the next row. The row must carry
 * `data-touch-dense`, which is what tells touch-target-gate to skip ITS 44px
 * check (every other metric still applies). Do not use it anywhere else
 * without a new owner ruling recorded in ui/AGENTS.md.
 */
export const DENSE_HIT =
  "relative before:absolute before:content-[''] before:-inset-1";

export const HOVER_REVEAL =
  'fine:opacity-0 fine:group-hover:opacity-100 fine:group-focus-within:opacity-100';
