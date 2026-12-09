import { ListRow } from '../ui/ListRow';
import { OverflowMenu } from '../ui/OverflowMenu';
import { TaskMetaLine, TaskPrimaryAction } from '../tasks/TaskRow';
import { StatusGlyph } from '../tasks/TaskStatus';
import { getDisplayName } from '../../lib/format';
import type { TaskSummary } from '../../lib/types';
import { projectTaskActions, type ProjectTaskHandlers } from './project-actions';

interface Props {
  task: TaskSummary;
  /** Projects this task could move to (its own excluded). */
  moveTargets: string[];
  handlers: ProjectTaskHandlers;
}

/**
 * Phone row on a project tab: status glyph, tap opens the task, a quiet Run /
 * Stop, the rest behind "...". The status is spelled in the meta line; no
 * coloured border or tint (calm redesign).
 */
export function ProjectTaskRow({ task, moveTargets, handlers }: Props) {
  const name = task.title || getDisplayName(task.name);
  return (
    <ListRow
      title={name}
      subtitle={<TaskMetaLine task={task} showProject={false} />}
      onClick={handlers.onOpen}
      leading={<StatusGlyph status={task.status} />}
      primary={<TaskPrimaryAction task={task} name={name} handlers={handlers} />}
      actions={projectTaskActions(task, handlers, moveTargets)}
    />
  );
}

/**
 * The board's per-task controls (compact row and card): Run / Stop as a 28px
 * icon button (44 on a finger) plus the named overflow. Replaces the
 * hover-revealed icon cluster (Rule H4).
 */
export function ProjectTaskControls({ task, name, moveTargets, handlers }: Props & { name: string }) {
  return (
    <div className="flex items-center gap-0.5 shrink-0">
      <TaskPrimaryAction task={task} name={name} handlers={handlers} compact />
      <OverflowMenu label={name} size="sm" panelClassName="w-52" actions={projectTaskActions(task, handlers, moveTargets)} />
    </div>
  );
}
