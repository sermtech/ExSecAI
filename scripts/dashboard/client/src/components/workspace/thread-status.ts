import { Check, CircleDashed, CircleDot, Flag, Loader, TriangleAlert, X, type LucideIcon } from 'lucide-react';

/**
 * How a thread's status reads in the calm UI (2026-10-27): a small icon plus a
 * sentence-case WORD in a status tone, so state is never carried by colour
 * alone. One definition for the task row, the spawned-task chip and the review
 * pane. `live` marks the in-flight statuses (the one place a row may pulse).
 */
export interface ThreadStatusMeta {
  label: string;
  icon: LucideIcon;
  tone: 'text-ok' | 'text-warn' | 'text-err' | 'text-info' | 'text-fg-muted';
  live: boolean;
}

const LIVE = new Set(['queued', 'planning', 'awaiting_approval', 'running']);

export function threadStatusMeta(status: string | undefined): ThreadStatusMeta {
  const s = status || 'queued';
  const label = s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ');
  const live = LIVE.has(s);
  if (s === 'needs_review') return { label, icon: Flag, tone: 'text-warn', live };
  if (s === 'merged' || s === 'done') return { label, icon: Check, tone: 'text-ok', live };
  if (s === 'conflict') return { label, icon: TriangleAlert, tone: 'text-err', live };
  if (s === 'failed' || s === 'stopped') return { label, icon: X, tone: 'text-err', live };
  if (s === 'running') return { label, icon: Loader, tone: 'text-info', live };
  if (live) return { label, icon: CircleDot, tone: 'text-info', live };
  return { label, icon: CircleDashed, tone: 'text-fg-muted', live };
}
