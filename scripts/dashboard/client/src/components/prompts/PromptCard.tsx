import { useState, type ReactNode } from 'react';
import { Clock, Copy, CopyPlus, FileText, History, MoreHorizontal, Pin, PinOff, Power, Star, Trash2 } from 'lucide-react';
import FavoriteStar from '../FavoriteStar';
import PromptRunButton from '../PromptRunButton';
import SchedulePresetPicker from '../SchedulePresetPicker';
import { Icon } from '../ui/Icon';
import { OverflowMenu, type ListRowAction } from '../ui/OverflowMenu';
import { IconButton } from '../ui/IconButton';
import { timeUntil } from '../../lib/format';
import { isRRuleSchedule, rruleToHumanLabel } from '../../lib/schedule-utils';
import { useIsFavorited, useToggleFavorite } from '../../hooks/useFavorites';
import { useWorkspaces } from '../../hooks/useWorkspaces';
import type { PromptRunTarget } from '../../lib/prompt-run-target';
import type { Prompt } from '../../lib/types';

export interface PromptCardProps {
  prompt: Prompt;
  pinned: boolean;
  /** Keyboard-nav highlight (useKeyboardNav). */
  highlighted: boolean;
  navIndex: number;
  onOpen: () => void;
  onRun: (target: PromptRunTarget) => void;
  onCompose: () => void;
  onCopy: () => void;
  onRuns: () => void;
  onTogglePin: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onSchedule: (schedule: string) => void;
  onUnschedule: () => void;
  /** Pause a running schedule or resume a paused one. */
  onToggleSchedule: () => void;
  /**
   * Phone layout: the title gets the row. The leading icon goes and the
   * favorite star moves into the overflow, so the face is title + Run + "...".
   * With all four on a 393px row the title had 127px and wrapped mid-name.
   */
  compact?: boolean;
  /** Rendered at the bottom of the row (the {{variable}} fill form). */
  children?: ReactNode;
}

type ScheduleState = { text: string; tone: 'next' | 'overdue' | 'paused' };

/** What a schedule is doing, readable without opening the menu. */
function scheduleStatus(prompt: Prompt): ScheduleState | null {
  if (!prompt.schedule) return null;
  if (prompt.status === 'Paused') return { text: 'Paused', tone: 'paused' };
  if (!prompt.nextRun) return null;
  const until = timeUntil(prompt.nextRun);
  return until === 'Overdue'
    ? { text: 'overdue', tone: 'overdue' }
    : { text: `next ${until.toLowerCase()}`, tone: 'next' };
}

/** A schedule as a person reads it: an RRULE becomes "Weekly on Tue at 9:00 AM";
 *  a legacy string ("daily 9:00 AM") is already readable and stays as written. */
function scheduleLabel(schedule: string): string {
  return isRRuleSchedule(schedule) ? rruleToHumanLabel(schedule) : schedule;
}

const TONE: Record<ScheduleState['tone'], string> = {
  next: 'text-fg-2',
  overdue: 'text-warn',
  paused: 'text-fg-muted',
};

/**
 * One saved prompt as a list ROW (calm redesign), in the row-with-overflow
 * pattern (DESIGN-SYSTEM.md section 9): the face carries the title (opens the
 * editor), the favorite star, Copy and the split Run button; every other action
 * lives in ONE "..." menu. Copy is on the face at the owner's request
 * (2026-10-29): it is the action he uses most, and a menu made it two taps. State that moved into the menu stays readable on the face:
 * a pin glyph when pinned, and the schedule as words plus its status word
 * ("Weekly on Tue at 9:00 AM", "next in 3h", "Paused"). A scheduled prompt is no longer marked by a coloured corner
 * and a shimmer: the schedule text says it.
 */
export default function PromptCard({
  prompt, pinned, highlighted, navIndex,
  onOpen, onRun, onCompose, onCopy, onRuns, onTogglePin, onDuplicate, onDelete,
  onSchedule, onUnschedule, onToggleSchedule, compact = false, children,
}: PromptCardProps) {
  const favorite = useIsFavorited('prompt', prompt.id);
  const toggleFavorite = useToggleFavorite();
  const { data: workspaces } = useWorkspaces();
  const workspaceName = prompt.workspace
    ? workspaces?.find((w) => w.id === prompt.workspace)?.name ?? prompt.workspace
    : null;
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const hasSchedule = !!prompt.schedule;
  const status = scheduleStatus(prompt);
  const paused = prompt.status === 'Paused';

  const actions: ListRowAction[] = [
    ...(compact
      ? [{
          label: favorite ? 'Remove from favorites' : 'Add to favorites',
          icon: Star,
          onSelect: () => toggleFavorite({ type: 'prompt', ref: prompt.id, label: prompt.title }, favorite),
        }]
      : []),
    { label: 'Runs', icon: History, onSelect: onRuns },
    { label: hasSchedule ? 'Edit schedule' : 'Schedule', icon: Clock, onSelect: () => setScheduleOpen(true) },
    ...(hasSchedule
      ? [{ label: paused ? 'Resume schedule' : 'Pause schedule', icon: Power, onSelect: onToggleSchedule }]
      : []),
    { label: pinned ? 'Unpin' : 'Pin to top', icon: pinned ? PinOff : Pin, onSelect: onTogglePin },
    { label: 'Duplicate', icon: CopyPlus, onSelect: onDuplicate },
    { label: 'Delete', icon: Trash2, onSelect: onDelete, danger: true },
  ];

  return (
    <div
      data-nav-index={navIndex}
      className={`px-3 py-2 transition-colors hover:bg-surface-2 ${highlighted ? 'bg-surface-2' : ''}`}
    >
      <div className="flex items-start gap-3">
        {!compact && <Icon icon={FileText} size="sm" className="mt-1 coarse:mt-3.5 shrink-0 text-fg-muted" />}
        <div className="flex-1 min-w-0">
          {/* ROW 1: [pin glyph] title ... star, Copy, Run, more */}
          <div className="flex items-center gap-1 coarse:gap-0">
            {pinned && <Icon icon={Pin} size="xs" label="Pinned" className="shrink-0 text-fg-muted fill-current" />}
            <button
              type="button"
              onClick={onOpen}
              aria-label={`Edit ${prompt.title}`}
              title={prompt.title}
              className="relative flex-1 min-w-0 flex items-center text-left min-h-6 coarse:min-h-11 text-body font-medium text-fg hover:underline focus-visible:outline-2 focus-visible:outline-accent rounded-sm"
            >
              <span className="truncate coarse:whitespace-normal coarse:line-clamp-2 coarse:break-words">{prompt.title}</span>
            </button>
            {!compact && <FavoriteStar type="prompt" ref_={prompt.id} label={prompt.title} className="shrink-0" />}
            <IconButton icon={Copy} label={`Copy ${prompt.title}`} size="sm" className="shrink-0" onClick={onCopy} />
            <PromptRunButton promptTitle={prompt.title} onRun={onRun} onCompose={onCompose} workspace={prompt.workspace} workspaceName={workspaceName ?? undefined} />
            <OverflowMenu label={prompt.title} size="sm" panelClassName="w-52" icon={MoreHorizontal} actions={actions} />
          </div>

          {/* ROW 2: folder, tags, schedule and its status, as plain muted text.
              Wraps below lg and truncates, so nothing runs past the row (an
              RRULE schedule was 406px). */}
          <div className="flex items-baseline gap-x-2 gap-y-0.5 min-w-0 flex-wrap lg:flex-nowrap text-cap text-fg-muted">
            <span className="truncate max-w-full shrink-0" title={prompt.folder}>{prompt.folder}</span>
            {prompt.tags.length > 0 && (
              <span className="truncate min-w-0" title={prompt.tags.join(', ')}>
                {prompt.tags.map(t => `#${t}`).join(' ')}
              </span>
            )}
            {workspaceName && (
              <span className="truncate max-w-full shrink-0 text-fg-2" title={`Runs inside ${workspaceName} (${prompt.access})`}>
                {workspaceName}
              </span>
            )}
            {hasSchedule && (
              <span className="truncate max-w-full min-w-0 text-fg-2" title={prompt.schedule}>
                {scheduleLabel(prompt.schedule!)}
              </span>
            )}
            {status && (
              <span className={`whitespace-nowrap shrink-0 ${TONE[status.tone]}`}>
                {status.text}
              </span>
            )}
          </div>

          {/* ROW 3: the prompt's opening text, one muted line. Prose, so not
              mono: mono is for machine values (DESIGN.md). */}
          <p className="text-micro truncate text-fg-muted">
            {prompt.text}
          </p>
        </div>
      </div>

      {scheduleOpen && (
        <div className="mt-2 rounded-lg border border-line bg-bg">
          <SchedulePresetPicker
            currentSchedule={prompt.schedule}
            onSchedule={(s) => { onSchedule(s); setScheduleOpen(false); }}
            onUnschedule={() => { onUnschedule(); setScheduleOpen(false); }}
            onCancel={() => setScheduleOpen(false)}
          />
        </div>
      )}

      {children}
    </div>
  );
}
