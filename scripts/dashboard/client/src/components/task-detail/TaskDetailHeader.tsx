import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Play, Square, Copy, Trash2, ChevronLeft, ChevronRight, Archive } from 'lucide-react';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Icon } from '../ui/Icon';
import { OverflowMenu } from '../ui/OverflowMenu';
import type { Task, AgentSummary } from '../../lib/types';
import { useConfirm } from '../../contexts/confirm-context-value';
import { StatusMark, priorityClass } from '../tasks/TaskStatus';
import { BrokenScheduleBadge } from '../tasks/BrokenScheduleBadge';

interface TaskDetailHeaderProps {
  task: Task;
  /** Kept for callers; the agent picker lives in TaskDetailsPanel now. */
  agents?: AgentSummary[];
  onRun: () => void;
  onAbort: () => void;
  onArchive: () => void;
  onDeletePermanently: () => void;
  /** Kept for callers; see `agents`. */
  onAgentUpdate?: () => void;
  isRunPending: boolean;
  isAbortPending: boolean;
  isArchivePending: boolean;
  isDeletePermanentlyPending: boolean;
  prevLink?: string | null;
  nextLink?: string | null;
  navPosition?: { current: number; total: number } | null;
  /** Controls placed after Duplicate (Chat, favourite). */
  extraActions?: ReactNode;
  /** A Failed run's one-line reason, shown under the status (TASKS-12). */
  failureReason?: string;
  /** The scheduler's parse error when the `Schedule:` line is broken (TASKS-24). */
  brokenSchedule?: string;
}

/**
 * Calm task header (prototype task-detail, 2026-10-27): back link and n / total
 * on one line, the title as the page's large heading, one meta line (status as
 * icon + word, project, priority as a word, agent in mono), then the actions --
 * Run now is the page's single accent control; Stop is neutral (it still
 * confirms); Archive and Delete live in the overflow.
 */
export default function TaskDetailHeader({
  task,
  onRun,
  onAbort,
  onArchive,
  onDeletePermanently,
  isRunPending,
  isAbortPending,
  isArchivePending,
  isDeletePermanentlyPending,
  prevLink,
  nextLink,
  navPosition,
  extraActions,
  failureReason,
  brokenSchedule,
}: TaskDetailHeaderProps) {
  const navigate = useNavigate();
  const confirm = useConfirm();
  const taskTitle = task.title || (task.name.includes('/') ? task.name.split('/').pop() : task.name)?.replace('.md', '') || task.name;

  return (
    <div className="flex flex-col gap-2">
      {/* Line 1: back link, position and previous / next */}
      <div className="flex items-center justify-between gap-2">
        <Link
          to="/tasks"
          className="inline-flex items-center gap-1 min-h-7 coarse:min-h-11 -ml-1 pr-2 text-body text-fg-2 hover:text-fg transition-colors"
        >
          <Icon icon={ChevronLeft} size="sm" />
          {task.project && task.project !== 'General' ? task.project : 'Tasks'}
        </Link>
        {navPosition && navPosition.total > 0 && (
          <div className="flex items-center gap-1">
            <span className="text-cap font-mono text-fg-muted tabular-nums min-w-[3rem] text-center select-none">
              {navPosition.current} / {navPosition.total}
            </span>
            <IconButton
              icon={ChevronLeft}
              label="Previous task (Alt+Left)"
              size="sm"
              onClick={() => prevLink && navigate(prevLink)}
              disabled={!prevLink}
            />
            <IconButton
              icon={ChevronRight}
              label="Next task (Alt+Right)"
              size="sm"
              onClick={() => nextLink && navigate(nextLink)}
              disabled={!nextLink}
            />
          </div>
        )}
      </div>

      <h1 className="text-heading font-semibold break-words">{taskTitle}</h1>

      {/* Meta line */}
      <div className="flex items-center gap-x-2 gap-y-1 flex-wrap text-body text-fg-muted">
        <StatusMark status={task.status} />
        {task.project && <><span aria-hidden="true">·</span><span>{task.project}</span></>}
        {task.priority && <><span aria-hidden="true">·</span><span className={priorityClass(task.priority)}>{task.priority}</span></>}
        {task.agent && <><span aria-hidden="true">·</span><span className="font-mono">{task.agent}</span></>}
        {task.context && <><span aria-hidden="true">·</span><span className="font-mono">ctx:{task.context}</span></>}
        {brokenSchedule && <><span aria-hidden="true">·</span><BrokenScheduleBadge parseError={brokenSchedule} /></>}
      </div>

      {/* Why it failed, without a trip to Results (TASKS-12). One line; the
          full error card is on the Results tab, which a Failed task opens on. */}
      {failureReason && (
        <p className="text-body text-err line-clamp-2 break-words" title={failureReason}>
          {failureReason}
        </p>
      )}

      {/* Actions */}
      <div className="flex items-center gap-1.5 flex-wrap pt-1">
        {task.status === 'In Progress' ? (
          <Button
            icon={Square}
            loading={isAbortPending}
            onClick={async () => {
              if (await confirm({ title: 'Stop this task?', message: 'The running session is aborted.', confirmLabel: 'Stop' })) onAbort();
            }}
          >
            {isAbortPending ? 'Stopping...' : 'Stop'}
          </Button>
        ) : (
          <Button variant="primary" icon={Play} loading={isRunPending} onClick={onRun}>
            {isRunPending ? 'Starting...' : 'Run now'}
          </Button>
        )}
        <Button variant="ghost" icon={Copy} onClick={() => navigate(`/tasks/new?duplicate=${encodeURIComponent(task.name)}`)}>
          Duplicate
        </Button>
        {extraActions}
        <OverflowMenu
          label={taskTitle}
          panelClassName="w-48"
          actions={[
            { label: 'Archive', icon: Archive, onSelect: onArchive, disabled: isArchivePending },
            { label: 'Delete permanently', icon: Trash2, onSelect: onDeletePermanently, danger: true, disabled: isDeletePermanentlyPending },
          ]}
        />
      </div>
    </div>
  );
}
