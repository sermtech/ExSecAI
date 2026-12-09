import { Archive, Copy, Edit, FolderInput, Pause, Play, Power, PowerOff, RotateCcw, Trash2 } from 'lucide-react';
import type { ListRowAction } from '../ui/ListRow';
import type { Project, TaskSummary } from '../../lib/types';

/** Everything a task can do on /projects. The page owns the mutations and confirmations. */
export interface ProjectTaskHandlers {
  onOpen: () => void;
  onRun: () => void;
  onAbort: () => void;
  onPause: () => void;
  onArchive: () => void;
  onDeletePermanently: () => void;
  onDuplicate: () => void;
  onMove: (targetProject: string) => void;
}

/**
 * The SECONDARY actions of a /projects task (row-with-overflow, DESIGN-SYSTEM.md
 * section 9). Run / Stop is the visible primary and is never here; Run also
 * resumes a paused task. One list for the phone row, the board's compact row and
 * the board's card, which before this carried three hand-written copies.
 *
 * NOT the same list as `tasks/task-actions.ts` (/tasks has favourites, Reset and
 * View outputs; this page has Pause and Duplicate). Merging the two is a product
 * decision, not a migration one.
 */
export function projectTaskActions(task: TaskSummary, h: ProjectTaskHandlers, moveTargets: string[]): ListRowAction[] {
  const running = task.status === 'In Progress';
  const actions: ListRowAction[] = [{ label: 'Open task', icon: Edit, onSelect: h.onOpen }];
  if (!running && task.status !== 'Paused') actions.push({ label: 'Pause', icon: Pause, onSelect: h.onPause });
  actions.push({ label: 'Duplicate', icon: Copy, onSelect: h.onDuplicate });
  // Moving a running task's file out from under its session is not offered.
  if (!running) {
    for (const p of moveTargets) actions.push({ label: `Move to ${p}`, icon: FolderInput, onSelect: () => h.onMove(p) });
  }
  actions.push(
    { label: 'Archive', icon: Archive, onSelect: h.onArchive },
    { label: 'Delete permanently', icon: Trash2, onSelect: h.onDeletePermanently, danger: true },
  );
  return actions;
}

export interface ProjectHandlers {
  onRunAll: () => void;
  onPauseAll: () => void;
  onResumeAll: () => void;
  onToggle: () => void;
  /** Confirms first; the page owns the dialog. */
  onDelete: () => void;
}

/** A project's actions: the board column's menu and the phone tab's menu. */
export function projectActions(project: Project, h: ProjectHandlers): ListRowAction[] {
  const actions: ListRowAction[] = [
    { label: 'Run all tasks', icon: Play, onSelect: h.onRunAll },
    { label: 'Pause all tasks', icon: Pause, onSelect: h.onPauseAll },
    { label: 'Resume paused', icon: RotateCcw, onSelect: h.onResumeAll },
    { label: project.enabled ? 'Disable project' : 'Enable project', icon: project.enabled ? PowerOff : Power, onSelect: h.onToggle },
  ];
  if (!project.isDefault) actions.push({ label: 'Delete project', icon: Trash2, onSelect: h.onDelete, danger: true });
  return actions;
}
