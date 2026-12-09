import { PILL_TOGGLE } from '../settings/controls';

/**
 * A toggle chip: 24px with a mouse, a real 44px box on a finger (PILL_TOGGLE owns
 * the min size and the square WebKit hit layer). Shared by the status filter, the
 * detail-view section buttons, so the two cannot drift. Calm (2026-10-27): the
 * active chip is a neutral segment (bg-surface-2 text-fg), never an accent fill.
 */
export const chipClass = (active: boolean) =>
  `${PILL_TOGGLE} rounded-md h-6 px-2.5 inline-flex items-center justify-center gap-1.5 text-cap font-medium whitespace-nowrap ${
    active
      ? 'bg-surface-2 text-fg border-line'
      : 'text-fg-2 border-transparent hover:text-fg hover:bg-[var(--nav-hover-bg)]'
  }`;
