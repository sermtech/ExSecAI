import { Link } from 'react-router-dom';
import { Power, Play, FolderOpen, CircleDot } from 'lucide-react';
import StatusBadge from '../StatusBadge';
import { BrokenScheduleBadge } from '../tasks/BrokenScheduleBadge';
import { IconButton } from '../ui/IconButton';
import { Icon } from '../ui/Icon';
import { CONTROL_BASE, VARIANT_CLASS } from '../ui/Button';
import { timeAgo, timeUntil, getTaskLink } from '../../lib/format';
import type { ScheduleEntry, SchedulerGateResult } from '../../lib/types';

export type ScheduleRowEntry = ScheduleEntry & {
  /** The task's title; the row shows it instead of the project path (TASKS-25). */
  title: string;
  lastFired?: string;
  isRunning: boolean;
  cronExpr?: string | null;
  jobState?: string;
  parseError?: string;
  gate?: string;
  lastGateAt?: string;
  lastGateResult?: SchedulerGateResult;
  gateError?: string;
};

const GATE_RESULT_TEXT: Record<SchedulerGateResult, string> = {
  skip: 'nothing new',
  fired: 'fired',
  error: 'error',
};

/** "gate x.py: checked 5m ago - nothing new" -- what the task's Gate last decided. */
function GateLine({ entry }: { entry: ScheduleRowEntry }) {
  if (!entry.gate) return null;
  const checked = entry.lastGateAt && entry.lastGateResult
    ? `checked ${timeAgo(entry.lastGateAt)} - ${GATE_RESULT_TEXT[entry.lastGateResult]}`
    : 'not checked yet';
  return (
    <div className="text-mini text-fg-muted mt-0.5 break-words">
      gate {entry.gate}: {checked}
      {entry.gateError && (
        <span className="block text-err" title={entry.gateError}>gate error: {entry.gateError}</span>
      )}
    </div>
  );
}

interface ScheduleEntryRowProps {
  entry: ScheduleRowEntry;
  navIndex: number;
  highlighted: boolean;
  runDisabled: boolean;
  onToggle: (taskName: string, enabled: boolean) => void;
  onRun: (taskName: string) => void;
}

// IconButton's box for a router Link, which IconButton cannot render.
const LINK_ICON_BUTTON = `${CONTROL_BASE} ${VARIANT_CLASS.ghost} w-8 h-8 coarse:min-w-11 coarse:min-h-11`;

function RunTimes({ entry, className }: { entry: ScheduleRowEntry; className: string }) {
  return (
    <div className={className}>
      <div className="text-cap text-fg-muted">
        Last <span className="font-mono tabular-nums text-fg-2">{entry.lastFired ? timeAgo(entry.lastFired) : timeAgo(entry.lastRun)}</span>
      </div>
      <div className="text-cap text-fg-muted">
        Next <span className={`font-mono tabular-nums ${entry.nextRun && entry.enabled ? 'text-fg' : 'text-fg-muted'}`}>{entry.enabled ? timeUntil(entry.nextRun) : '--'}</span>
      </div>
    </div>
  );
}

/**
 * One recurring task in the Schedule list view. Power (pressed = enabled),
 * the task, Outputs and Run now are all 44px on a finger. Below sm the run
 * times move under the name so the task name keeps its width at 375.
 */
export default function ScheduleEntryRow({ entry, navIndex, highlighted, runDisabled, onToggle, onRun }: ScheduleEntryRowProps) {
  const name = entry.title;
  return (
    <div
      data-nav-index={navIndex}
      className={`px-3 py-2.5 flex items-center gap-2 sm:gap-4 hover:bg-surface-2 transition-colors${highlighted ? ' ring-1 ring-inset ring-accent' : ''}`}
    >
      <IconButton
        icon={Power}
        label={`${entry.enabled ? 'Pause' : 'Enable'} ${name}`}
        pressed={entry.enabled}
        onClick={() => onToggle(entry.taskName, entry.enabled)}
      />
      <div className="flex-1 min-w-0">
        <div className="flex items-center flex-wrap gap-x-2 gap-y-1 mb-0.5">
          <Link
            to={getTaskLink(entry.taskName)}
            title={name}
            className={`inline-flex items-center min-w-0 max-w-full coarse:min-h-11 text-body font-medium hover:underline underline-offset-2 ${entry.enabled ? '' : 'text-fg-muted'}`}
          >
            <span className="truncate">{name}</span>
          </Link>
          {entry.project && <span className="text-cap text-fg-muted">{entry.project}</span>}
          <StatusBadge status={entry.status} />
          {entry.jobState === 'broken' && (
            <BrokenScheduleBadge parseError={entry.parseError || 'Schedule string failed to parse'} />
          )}
          {entry.isRunning && (
            <span className="inline-flex items-center gap-1 text-cap text-accent">
              <Icon icon={CircleDot} size="xs" />Running
            </span>
          )}
        </div>
        <div className="flex items-center flex-wrap gap-x-3">
          <span className="text-cap font-mono text-fg-muted">
            {entry.humanLabel || entry.schedule}
          </span>
          {entry.cronExpr && (
            <span className="text-mini font-mono text-fg-muted">({entry.cronExpr})</span>
          )}
        </div>
        <GateLine entry={entry} />
        <RunTimes entry={entry} className="sm:hidden mt-1 flex gap-3" />
      </div>
      <RunTimes entry={entry} className="hidden sm:block text-right flex-shrink-0" />
      {/* Outputs -- the task detail page already renders every run this
          schedule has produced; the row title linked there but never said
          so, which is why the output went unread. */}
      <Link
        to={getTaskLink(entry.taskName)}
        className={LINK_ICON_BUTTON}
        aria-label={`Outputs of ${name}`}
        title="Outputs -- what this task has produced"
      >
        <Icon icon={FolderOpen} />
      </Link>
      <IconButton
        icon={Play}
        label={`Run ${name} now`}
        onClick={() => onRun(entry.taskName)}
        disabled={runDisabled}
      />
    </div>
  );
}
