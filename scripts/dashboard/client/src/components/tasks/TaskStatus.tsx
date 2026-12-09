/* eslint-disable react-refresh/only-export-components */
import {
  Ban, CheckCircle2, Circle, CircleAlert, CircleDot, CircleHelp, CirclePause,
  type LucideIcon,
} from 'lucide-react';
import { Icon } from '../ui/Icon';

/**
 * The calm status vocabulary (calm redesign 2026-10-27): a small icon AND the
 * word, in a status colour, so state is never carried by colour alone and never
 * by a coloured row border or tint. One definition for the task table, the
 * phone rows, the board, the schedule and StatusBadge.
 */
const STATUS: Record<string, { icon: LucideIcon; tone: string }> = {
  'Pending':     { icon: Circle, tone: 'text-fg-2' },
  'In Progress': { icon: CircleDot, tone: 'text-accent' },
  'Evaluating':  { icon: CircleDot, tone: 'text-info' },
  'Completed':   { icon: CheckCircle2, tone: 'text-ok' },
  'Failed':      { icon: CircleAlert, tone: 'text-err' },
  'Paused':      { icon: CirclePause, tone: 'text-fg-muted' },
  'Cancelled':   { icon: Ban, tone: 'text-fg-muted' },
};

// Other surfaces (workflows, ralph) pass lower-case states through StatusBadge.
const ALIAS: Record<string, string> = {
  pending: 'Pending', running: 'In Progress', 'in progress': 'In Progress', evaluating: 'Evaluating',
  complete: 'Completed', completed: 'Completed', done: 'Completed', passed: 'Completed',
  failed: 'Failed', error: 'Failed', paused: 'Paused', halted: 'Paused', stopped: 'Paused',
  cancelled: 'Cancelled', canceled: 'Cancelled',
};

export function statusLook(status: string): { icon: LucideIcon; tone: string } {
  const key = STATUS[status] ? status : ALIAS[(status || '').toLowerCase()];
  return (key && STATUS[key]) || { icon: status && status !== 'idle' ? CircleHelp : Circle, tone: 'text-fg-muted' };
}

/** Icon + word. `size="xs"` (12px icon) for dense metadata lines. */
export function StatusMark({ status, size = 'sm', className = '' }: {
  status: string;
  size?: 'xs' | 'sm';
  className?: string;
}) {
  const { icon, tone } = statusLook(status);
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap ${size === 'xs' ? 'text-mini' : 'text-cap'} ${tone} ${className}`}>
      <Icon icon={icon} size={size === 'xs' ? 'xs' : 'sm'} className="shrink-0" />
      {status || 'Unknown'}
    </span>
  );
}

/** Just the glyph, for a leading slot whose row already spells the status. */
export function StatusGlyph({ status }: { status: string }) {
  const { icon, tone } = statusLook(status);
  return <Icon icon={icon} size="sm" className={`shrink-0 ${tone}`} label={status || 'Unknown'} />;
}

/** Priority is a word: High is weight 600, Low is muted. */
export function priorityClass(priority?: string): string {
  if (priority === 'High') return 'font-semibold text-fg';
  if (priority === 'Low') return 'text-fg-muted';
  return 'text-fg-2';
}

export function PriorityText({ priority, className = '' }: { priority?: string; className?: string }) {
  if (!priority) return <span className={`text-fg-muted ${className}`}>--</span>;
  return <span className={`${priorityClass(priority)} ${className}`}>{priority}</span>;
}
