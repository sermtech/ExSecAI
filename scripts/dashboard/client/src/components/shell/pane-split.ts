/*
 * The divider between the sidebar's Pages and Workspaces panes, as numbers
 * (approved mock round 2, sidebar.html `room()` / `clampPx()` / `applySplit()`).
 *
 * `mid` is the measured height of the sidebar's middle (both panes, their
 * headings and the divider); `natural` is the Pages pane's content height. The
 * layout's `split` is the Pages BODY's share of `room` (the middle less the two
 * headings and the divider), so a saved position survives a window resize.
 *
 * Pages never grows past its content (no empty band above the divider), keeps
 * three rows at least, and always leaves Workspaces two rows. With no saved
 * split, Pages shows all it has while Workspaces keeps three rows.
 */
export const PANE_HEADING = 28;
/** The divider's 9px hit zone plus 3px above and below. */
export const DIVIDER_SPACE = 15;
const ROW = 34;
const MIN_PAGES = 3 * ROW;
const MIN_WORKSPACES = 2 * 32;
const WORKSPACES_KEEP = 110;
/** One arrow press moves the divider this far; Shift moves it four times as far. */
export const SPLIT_STEP = 16;

export interface PaneGeometry {
  mid: number;
  natural: number;
}

export const room = (g: PaneGeometry) => g.mid - 2 * PANE_HEADING - DIVIDER_SPACE;
const maxPx = (g: PaneGeometry) => Math.min(g.natural, room(g) - MIN_WORKSPACES);

export function clampPx(g: PaneGeometry, px: number): number {
  return Math.max(MIN_PAGES, Math.min(maxPx(g), px));
}

/** The Pages body height for a saved split (null = the default position). */
export function pagesPx(g: PaneGeometry, split: number | null): number {
  if (split === null) return Math.max(MIN_PAGES, Math.min(g.natural, room(g) - WORKSPACES_KEEP));
  return clampPx(g, Math.round(split * room(g)));
}

/** The split to save for a Pages body height (setSplit rounds and bounds it). */
export function toSplit(g: PaneGeometry, px: number): number {
  return clampPx(g, px) / room(g);
}

/** The separator's ARIA values, as percentages of the room. */
export function splitAria(g: PaneGeometry, px: number, isDefault: boolean) {
  const pct = (v: number) => Math.round((100 * v) / room(g));
  return {
    'aria-valuenow': pct(px),
    'aria-valuemin': pct(MIN_PAGES),
    'aria-valuemax': pct(Math.max(MIN_PAGES, maxPx(g))),
    'aria-valuetext': `Pages ${pct(px)} percent${isDefault ? ', default' : ''}`,
  };
}

/** True once the middle has been measured with room for both panes. */
export const measured = (g: PaneGeometry) => room(g) > MIN_PAGES;
