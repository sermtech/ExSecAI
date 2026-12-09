/**
 * Home's shared row and list classes (calm redesign, 2026-10-27), named once so
 * every section draws the same row.
 *
 * Desktop: rows sit on the page with no card, 44px tall, a hover band.
 * Phone (below lg): each list is a grouped card (`surface-2`, 12px radius) with
 * hairlines between 56px rows, like a native settings list.
 */
export const HOME_LIST =
  'flex flex-col max-lg:bg-surface-2 max-lg:rounded-xl max-lg:overflow-hidden max-lg:divide-y max-lg:divide-line';

const ROW_SHAPE = 'flex gap-3 min-h-11 px-2.5 py-2 rounded-lg max-lg:rounded-none max-lg:min-h-14 max-lg:px-3.5';
const ROW_PRESS = 'transition-press hover:bg-surface-2 active:scale-[0.99]';

export const HOME_ROW = `${ROW_SHAPE} items-center`;

/** A row that is a link or button: the same row plus the hover band and the press. */
export const HOME_ROW_LINK = `${HOME_ROW} ${ROW_PRESS}`;

/** The same, top-aligned, for rows whose leading column is a two-line time. */
export const HOME_ROW_LINK_TOP = `${ROW_SHAPE} items-start ${ROW_PRESS}`;

/**
 * A row that HOLDS controls (a tick, a link, an edit button) instead of being
 * one: top-aligned, with the hover band but no press (pressing the tick must
 * not scale the whole row). Today's Tasks and Todos rows.
 */
export const HOME_ROW_HOLDER = `${ROW_SHAPE} items-start hover:bg-surface-2`;

/** External links on Home open in a new tab and send no referrer (Gmail, Calendar, Tasks, weather). */
export const EXTERNAL_LINK = { target: '_blank', rel: 'noreferrer' } as const;

/** A link inside a section aside or a muted line: underline on hover, 44px tall on a finger. */
export const ASIDE_LINK =
  'text-fg-2 hover:text-fg underline-offset-2 hover:underline coarse:inline-flex coarse:items-center coarse:justify-center coarse:min-h-11 coarse:min-w-11';
