/**
 * Class strings shared by more than one flow component. Kept in one place so a
 * theme tweak (e.g. the focus ring) does not have to be found and repeated in
 * every file that draws a text input the same way.
 *
 * TOUCH (DESIGN-SYSTEM.md Rules H1-H3, Y3): with a mouse these stay dense but
 * never under 24px; on `pointer: coarse` every control is a 44px box and every
 * input 16px (iOS zooms the page on a smaller one). The buttons carry the square
 * `before:` hit layer the ui primitives use, because WebKit hit-tests the rounded
 * shape and a bordered control loses its corners.
 */

const FIELD =
  'w-full rounded-md border border-line bg-surface-2 px-2 py-1 ' +
  'text-mini text-fg outline-none focus:border-[var(--border-focus)] fine:min-h-6 coarse:min-h-11 coarse:text-lead';

/** A compact, monospace text/select input for MACHINE values (ids, paths, queries, times), as used in the inspector and the canvas's popovers. */
export const INPUT = `${FIELD} font-mono`;

/**
 * The same field in the UI font, for a choice a person reads as prose ("On a
 * schedule", "Every day at"): house rule C8 keeps monospace for machine values (BUILD-40).
 */
export const PROSE_INPUT = FIELD;

const TOUCH_BUTTON = "relative before:absolute before:-inset-px before:content-[''] fine:min-h-6 coarse:min-h-11";

/** The hit area an icon-only panel button adds: its own on a mouse, a 44px box on a finger. */
export const TOUCH_ICON = "relative before:absolute before:inset-0 before:content-[''] coarse:grid coarse:min-h-11 coarse:min-w-11 coarse:place-items-center";

/** A quiet bordered button, as the toolbar and the panels around the graph draw them. */
export const BUTTON =
  'inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-mini text-fg-2 hover:border-line-strong hover:text-fg disabled:opacity-40 ' +
  TOUCH_BUTTON;

/**
 * A QUIET TEXT BUTTON, no border (BUILD-20): the toolbar's actions around the graph.
 * The calm prototype draws them as text; a row of bordered boxes read as a control panel.
 */
export const QUIET_BUTTON =
  'inline-flex items-center gap-1 rounded-md px-2 py-1 text-mini text-fg-2 hover:bg-surface-2 hover:text-fg disabled:opacity-40 ' +
  TOUCH_BUTTON;

/** The one filled button of a panel: Save, Approve, Create. */
export const PRIMARY_BUTTON =
  'inline-flex items-center gap-1 rounded-md bg-accent px-2 py-1 text-mini font-semibold text-on-accent hover:bg-[var(--accent-primary-hover)] disabled:opacity-40 ' +
  TOUCH_BUTTON;
