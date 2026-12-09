/* eslint-disable react-refresh/only-export-components */
import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Icon } from '../ui/Icon';

/**
 * The calm segmented control (prototype `.seg`): a neutral track, the active
 * segment lifted onto the surface -- never an accent or neon fill. 28px with a
 * mouse, 44 on a finger. Segments sit 2px apart and their square hit layer
 * reaches 1px out, so neighbours never overlap and WebKit's rounded hit test
 * never gives a segment's corner to the track (ui/AGENTS.md).
 *
 * Exported as classes too, so a segment that must be a router Link (Tasks'
 * "Board") reads exactly like its button siblings.
 */
export const SEG_TRACK = 'inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-surface-2 border border-line';
export const SEG_ITEM =
  "relative before:absolute before:content-[''] before:-inset-px inline-flex items-center justify-center gap-1.5 " +
  'h-7 coarse:min-h-11 px-2.5 coarse:px-3.5 rounded-md text-cap coarse:text-body font-medium whitespace-nowrap ' +
  'transition-press active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent';
export const segItemState = (on: boolean) =>
  on ? 'bg-surface text-fg border border-line' : 'text-fg-2 border border-transparent hover:text-fg';

export interface SegmentOption<T extends string> {
  value: T;
  label: ReactNode;
  icon?: LucideIcon;
  /** Accessible name when `label` is not plain text. */
  ariaLabel?: string;
}

export function Segmented<T extends string>({ label, options, value, onChange, full = false, className = '' }: {
  /** Accessible name of the group. */
  label: string;
  options: SegmentOption<T>[];
  value: T;
  onChange: (v: T) => void;
  /** Stretch to the row, each segment an equal share (phone). */
  full?: boolean;
  className?: string;
}) {
  return (
    <div role="group" aria-label={label} className={`${SEG_TRACK} ${full ? 'flex w-full' : ''} ${className}`}>
      {options.map(o => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          aria-label={o.ariaLabel}
          onClick={() => onChange(o.value)}
          className={`${SEG_ITEM} ${segItemState(value === o.value)} ${full ? 'flex-1' : ''}`}
        >
          {o.icon && <Icon icon={o.icon} size="sm" />}
          {o.label}
        </button>
      ))}
    </div>
  );
}
