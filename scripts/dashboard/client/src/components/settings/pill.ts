import { PILL_TOGGLE } from './controls';

/** A pressed pill (a heartbeat day, a priority): neutral fill and a check, never
 *  colour alone and never an accent fill (calm redesign, 2026-10-27). */
export function pillClass(active: boolean, disabled = false): string {
  return `${PILL_TOGGLE} inline-flex items-center justify-center gap-1 px-3 py-1 rounded-full text-xs font-medium ${
    active ? 'bg-surface-2 text-fg border-line-strong' : 'bg-transparent text-fg-muted border-line'
  } ${disabled ? 'opacity-40 cursor-not-allowed' : 'hover:bg-surface-2 cursor-pointer'}`;
}
