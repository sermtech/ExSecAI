import type { ReactNode } from 'react';
import { Play, Square } from 'lucide-react';
import { IconButton } from '../ui/IconButton';
import { ListRow } from '../ui/ListRow';
import { OverflowMenu } from '../ui/OverflowMenu';
import { TouchCheckbox } from '../ui/TouchCheckbox';
import { getDisplayName, timeAgo } from '../../lib/format';
import type { TaskSummary } from '../../lib/types';
import { taskActions, lastRunDate, type TaskRowHandlers } from './task-actions';
import { projectLabel } from './projects';
import { BrokenScheduleBadge } from './BrokenScheduleBadge';
import { StatusGlyph, priorityClass, statusLook } from './TaskStatus';

interface RowProps {
  task: TaskSummary;
  favorited: boolean;
  /** Projects this task could move to (its own excluded). */
  moveTargets: string[];
  handlers: TaskRowHandlers;
}

/**
 * The visible primary action: Run, or Stop while the task runs -- a QUIET icon
 * button in both forms (calm redesign: no red-outlined Stop on every row; the
 * Stop still confirms). `compact` is the desktop table's 28px size; the phone
 * row's is 32 with a mouse and 44 on a finger. Named after the task so a screen
 * reader hears which Run it is on.
 */
export function TaskPrimaryAction({ task, name, handlers, compact = false }: {
  task: TaskSummary;
  name: string;
  handlers: Pick<TaskRowHandlers, 'onRun' | 'onAbort'>;
  compact?: boolean;
}) {
  const running = task.status === 'In Progress';
  const label = `${running ? 'Stop' : 'Run'} ${name}`;
  const onClick = running ? handlers.onAbort : handlers.onRun;
  return <IconButton icon={running ? Square : Play} label={label} size={compact ? 'sm' : 'md'} onClick={onClick} className="shrink-0" />;
}

/** "Pending · GENERAL · High · daily · 2h ago": status spelled, the rest muted. */
export function TaskMetaLine({ task, showProject = true, brokenSchedule }: {
  task: TaskSummary;
  showProject?: boolean;
  /** The scheduler's parse error; flagged right after the status (TASKS-24). */
  brokenSchedule?: string;
}) {
  const parts: Array<{ key: string; node: ReactNode }> = [];
  if (brokenSchedule) parts.push({ key: 'b', node: <BrokenScheduleBadge parseError={brokenSchedule} /> });
  if (showProject && task.project) parts.push({ key: 'p', node: projectLabel(task.project) });
  if (task.priority) parts.push({ key: 'pr', node: <span className={priorityClass(task.priority)}>{task.priority}</span> });
  if (task.schedule) parts.push({ key: 's', node: <span className="font-mono">{task.schedule}</span> });
  if (task.agent) parts.push({ key: 'a', node: <span className="font-mono">{task.agent}</span> });
  if (lastRunDate(task.lastRun)) parts.push({ key: 'l', node: <span className="font-mono tabular-nums">{timeAgo(task.lastRun)}</span> });
  // ONE inline run: the subtitle box (ListRow) truncates it once, at the end,
  // so the status word and the project always survive on a 375px row.
  return (
    <span className="text-fg-muted">
      <span className={statusLook(task.status).tone}>{task.status || 'Unknown'}</span>
      {parts.map(p => <span key={p.key}>{' · '}{p.node}</span>)}
    </span>
  );
}

/**
 * Phone row: ListRow with the status glyph leading, Run / Stop visible and
 * everything else behind "...". No coloured left border and no tint -- the
 * status is the glyph plus the word in the meta line.
 *
 * In SELECTION MODE (the Tasks page "Select" chip) the glyph becomes a
 * checkbox, tapping the row toggles it, and the per-row actions step aside so
 * the floating bulk bar is the one place to act.
 */
export function TaskRow({ task, favorited, moveTargets, handlers, selecting = false, selected = false, onSelectedChange, brokenSchedule }: RowProps & {
  selecting?: boolean;
  selected?: boolean;
  onSelectedChange?: (on: boolean) => void;
  brokenSchedule?: string;
}) {
  const name = task.title || getDisplayName(task.name);
  if (selecting) {
    return (
      <ListRow
        title={name}
        subtitle={<TaskMetaLine task={task} brokenSchedule={brokenSchedule} />}
        onClick={() => onSelectedChange?.(!selected)}
        leading={<TouchCheckbox aria-label={`Select ${name}`} checked={selected} onChange={on => onSelectedChange?.(on)} />}
        className={selected ? 'bg-surface-2' : undefined}
      />
    );
  }
  return (
    <ListRow
      title={name}
      subtitle={<TaskMetaLine task={task} brokenSchedule={brokenSchedule} />}
      onClick={handlers.onOpen}
      leading={<StatusGlyph status={task.status} />}
      primary={<TaskPrimaryAction task={task} name={name} handlers={handlers} />}
      actions={taskActions(task, handlers, { favorited, moveTargets })}
    />
  );
}

/**
 * Desktop table: the same actions as the phone row's overflow, behind a named
 * "..." icon button. Replaces the hover-revealed icon cluster (Rule H4).
 */
export function TaskActionsMenu({ task, name, favorited, moveTargets, handlers }: RowProps & { name: string }) {
  return (
    <OverflowMenu
      label={name}
      size="sm"
      panelClassName="w-52"
      actions={taskActions(task, handlers, { favorited, moveTargets })}
    />
  );
}
