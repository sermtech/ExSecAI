import { Archive, FolderInput, FolderOpen, RotateCcw, Star, Trash2 } from 'lucide-react';
import type { ListRowAction } from '../ui/ListRow';
import type { TaskSummary } from '../../lib/types';
import { projectLabel } from './projects';

/** Everything a task row can do. The page owns the mutations and confirmations. */
export interface TaskRowHandlers {
  onOpen: () => void;
  onRun: () => void;
  onAbort: () => void;
  onReset: () => void;
  onArchive: () => void;
  onDeletePermanently: () => void;
  onMove: (targetProject: string) => void;
  onToggleFavorite: () => void;
}

/**
 * The SECONDARY actions of a task row, in menu order (design system section 9,
 * row-with-overflow). Run / Stop is the visible primary action and is never in
 * this list. One definition for the phone row and the desktop table, so the two
 * menus cannot drift.
 */
export function taskActions(
  task: TaskSummary,
  h: TaskRowHandlers,
  { favorited, moveTargets }: { favorited: boolean; moveTargets: string[] },
): ListRowAction[] {
  const actions: ListRowAction[] = [
    { label: 'View outputs', icon: FolderOpen, onSelect: h.onOpen },
    { label: favorited ? 'Remove from favorites' : 'Add to favorites', icon: Star, onSelect: h.onToggleFavorite },
    { label: 'Reset to Pending', icon: RotateCcw, onSelect: h.onReset },
  ];
  // Moving a running task's file out from under its session is not offered.
  if (task.status !== 'In Progress') {
    for (const p of moveTargets) {
      actions.push({ label: `Move to ${projectLabel(p)}`, icon: FolderInput, onSelect: () => h.onMove(p) });
    }
  }
  actions.push(
    { label: 'Archive', icon: Archive, onSelect: h.onArchive },
    { label: 'Delete permanently', icon: Trash2, onSelect: h.onDeletePermanently, danger: true },
  );
  return actions;
}

/**
 * What Archive actually does, for its confirm (TASKS-41). The server renames the
 * file to `<name>.md.archived` beside itself (task-service.js#archiveTask); no
 * page lists archived tasks, so the copy must not promise one.
 */
export function archiveMessage(count: number): string {
  return count === 1
    ? 'The task file is renamed to .md.archived in TASKS/, so it leaves every list. There is no archive view in the app: rename the file back to restore it.'
    : `The ${count} task files are renamed to .md.archived in TASKS/, so they leave every list. There is no archive view in the app: rename a file back to restore it.`;
}

/**
 * A task's `Last Run:` as a date, or undefined when it is absent or unreadable.
 * The example tasks ship `Last Run: null`, which arrives as the STRING "null"
 * and printed "NaNd ago" (TASKS-29).
 */
export function lastRunDate(lastRun: string | undefined | null): Date | undefined {
  if (!lastRun) return undefined;
  const d = new Date(lastRun);
  return Number.isNaN(d.getTime()) ? undefined : d;
}
