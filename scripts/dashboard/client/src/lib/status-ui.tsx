/* eslint-disable react-refresh/only-export-components */
import type { ReactNode } from 'react';
import {
  PlayCircle, CheckCircle, AlertTriangle, Clock, PauseCircle, Ban,
} from 'lucide-react';

// --- Status / Priority visual constants ---
// Shared across TasksPage, ProjectsPage, and any page that renders task status.

export const STATUS_BORDER: Record<string, string> = {
  'In Progress': 'border-l-[var(--status-info)]',
  'Completed':   'border-l-[var(--status-success)]',
  'Pending':     'border-l-[var(--status-warning)]',
  'Failed':      'border-l-[var(--status-error)]',
  'Paused':      'border-l-[var(--status-neutral)]',
};

const ICON_SIZE = 'w-[18px] h-[18px]';

// "Filled" Lucide icons: use strokeWidth 2.5 for bold appearance.
// fill-current would obliterate inner details (check, play triangle, pause bars).
export const STATUS_ICON_EL: Record<string, ReactNode> = {
  'Pending':        <Clock className={`${ICON_SIZE} text-[var(--status-warning)]`} strokeWidth={2} />,
  'In Progress':    <PlayCircle className={`${ICON_SIZE} text-[var(--status-info)] animate-pulse`} strokeWidth={2.5} style={{ filter: 'drop-shadow(0 0 4px var(--status-info))' }} />,
  'Evaluating':     <PlayCircle className={`${ICON_SIZE} text-[var(--status-info)] animate-pulse`} strokeWidth={2.5} style={{ filter: 'drop-shadow(0 0 4px var(--status-info))' }} />,
  'Completed':      <CheckCircle className={`${ICON_SIZE} text-[var(--status-success)]`} strokeWidth={2.5} />,
  'Failed':         <AlertTriangle className={`${ICON_SIZE} text-[var(--status-error)]`} strokeWidth={2.5} style={{ filter: 'drop-shadow(0 0 4px var(--status-error))' }} />,
  'Paused':         <PauseCircle className={`${ICON_SIZE} text-[var(--status-neutral)]`} strokeWidth={2.5} />,
  'Cancelled':      <Ban className={`${ICON_SIZE} text-[var(--status-neutral)] opacity-50`} />,
};

export const PRIORITY_COLOR: Record<string, string> = {
  High:   'text-red-400',
  Medium: 'text-amber-400',
};

export const EVAL_STYLE: Record<string, string> = {
  'passed': 'bg-green-500/10 text-green-400 border border-green-500/20',
  'failed': 'bg-red-500/10 text-red-400 border border-red-500/20',
};

/*
 * These two are shared class strings, so a hardcoded white alpha in here was
 * not one bug but one bug multiplied by every call site -- on the four light
 * themes an overflow menu item highlighted white-on-white and the row action
 * buttons had no visible hover at all. They also had no pressed state, which
 * on touch means the most common action in a task row acknowledged a tap with
 * nothing.
 */
export const ACTION_BTN = 'p-1.5 rounded hover:bg-[var(--surface-strong)] text-[var(--text-secondary)] transition-colors active:opacity-70';

export const MENU_ITEM = 'w-full px-3 py-1.5 text-left text-body text-[var(--text-secondary)] hover:bg-[var(--nav-hover-bg)] hover:text-[var(--text-primary)] transition-colors active:opacity-70';

export const STATUS_FILTERS = ['All', 'Pending', 'In Progress', 'Completed', 'Failed', 'Paused', 'Cancelled'] as const;

export function statusRowBg(status: string): string {
  switch (status) {
    case 'In Progress':
    case 'Evaluating':  return ' bg-[var(--status-info)]/[0.07]';
    case 'Failed':      return ' bg-[var(--status-error)]/[0.08]';
    case 'Completed':   return ' bg-[var(--status-success)]/[0.05]';
    case 'Pending':     return ' bg-[var(--status-warning)]/[0.03]';
    default:            return '';
  }
}

export function statusNameClass(status: string): string {
  switch (status) {
    case 'Completed':   return ' text-[var(--text-secondary)]';
    case 'Paused':      return ' text-[var(--text-tertiary)]';
    case 'Cancelled':   return ' text-[var(--text-muted)] line-through';
    default:            return '';
  }
}
