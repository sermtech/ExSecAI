import { Fragment, useCallback, useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { Play, Pause, Power, Edit3, X, ExternalLink, Trash2, MapPin, Users, Pencil, Plus } from 'lucide-react';
import StatusBadge from '../StatusBadge';
import { IconButton } from '../ui/IconButton';
import { Icon } from '../ui/Icon';
import { timeAgo, timeUntil, getTaskLink } from '../../lib/format';
import type { TaskEventPopoverData, GoogleEventPopoverData } from './CalendarView';

type TaskPopoverProps = {
  variant?: 'task';
  event: TaskEventPopoverData;
  position: { x: number; y: number };
  onClose: () => void;
  onRunNow?: (taskName: string) => void;
  onToggle?: (taskName: string, enabled: boolean) => void;
  onEditSchedule?: (taskName: string) => void;
  onDeleteGoogleEvent?: never;
};

type GooglePopoverProps = {
  variant: 'google';
  event: GoogleEventPopoverData;
  position: { x: number; y: number };
  onClose: () => void;
  onDeleteGoogleEvent?: (eventId: string, account: string, calendarId: string) => void;
  onEditGoogleEvent?: (event: GoogleEventPopoverData) => void;
  onCreateTaskFromEvent?: (event: GoogleEventPopoverData) => void;
  onRunNow?: never;
  onToggle?: never;
  onEditSchedule?: never;
};

type EventPopoverProps = TaskPopoverProps | GooglePopoverProps;

// One neutral action button (calm redesign): Delete alone is red, and the page
// confirms it before anything is deleted.
const POP_BTN = "active:scale-[0.97] relative flex-1 flex items-center justify-center gap-1.5 h-7 coarse:min-h-11 text-cap rounded-md before:absolute before:content-[''] before:-inset-px text-fg-2 hover:text-fg hover:bg-surface-2 transition-colors";

export default function EventPopover(props: EventPopoverProps) {
  const { position, onClose } = props;
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose();
      }
    }
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [onClose]);

  /*
   * Portalled to document.body and clamped to the viewport by its MEASURED
   * size. Rendered in place it sat inside the calendar card's .glass, whose
   * backdrop-filter makes that card the containing block of a fixed box, so
   * left/top were card coordinates: at 375 the popover's bottom measured 886px
   * in a 667px viewport. A fixed 280px height guess also stopped holding once
   * the action rows grew to 44px on a finger.
   */
  const { x, y } = position;
  const place = useCallback((el: HTMLDivElement | null) => {
    ref.current = el;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    el.style.left = `${Math.max(8, Math.min(x, window.innerWidth - width - 8))}px`;
    el.style.top = `${Math.max(8, Math.min(y, window.innerHeight - height - 8))}px`;
  }, [x, y]);

  const isGoogle = props.variant === 'google';
  const name = isGoogle ? (props.event.summary || '(No title)') : taskTitle(props.event);

  return createPortal(
    <div
      ref={place}
      role="dialog"
      aria-label={name}
      style={{ position: 'fixed' }}
      className="z-dropdown w-72 max-w-[calc(100vw-1rem)] bg-surface rounded-xl border border-line-strong shadow-lg"
    >
      {props.variant === 'google' ? (
        <GoogleEventContent event={props.event} onClose={onClose} onDelete={props.onDeleteGoogleEvent} onEdit={props.onEditGoogleEvent} onCreateTask={props.onCreateTaskFromEvent} />
      ) : (
        <TaskEventContent
          event={props.event}
          onClose={onClose}
          onRunNow={props.onRunNow}
          onToggle={props.onToggle}
          onEditSchedule={props.onEditSchedule}
        />
      )}
    </div>,
    document.body,
  );
}

/** A task event reads as its title, never as its path (TASKS-21). */
function taskTitle(event: TaskEventPopoverData): string {
  return event.title || event.taskName.split('/').pop()!.replace(/\.md$/, '');
}

export function TaskEventContent({
  event,
  onClose,
  onRunNow,
  onToggle,
  onEditSchedule,
}: {
  event: TaskEventPopoverData;
  onClose: () => void;
  onRunNow?: (name: string) => void;
  onToggle?: (name: string, enabled: boolean) => void;
  onEditSchedule?: (name: string) => void;
}) {
  return (
    <>
      <div className="p-3 border-b border-line flex items-center justify-between gap-2">
        <Link
          to={getTaskLink(event.taskName)}
          title={event.taskName.replace(/\.md$/, '')}
          className="min-w-0 text-body font-medium text-fg hover:underline underline-offset-2 truncate"
        >
          {taskTitle(event)}
        </Link>
        <IconButton icon={X} label="Close" size="sm" onClick={onClose} className="shrink-0" />
      </div>

      <div className="p-3 space-y-2">
        {/* Only present fields, joined: an empty one left a dangling separator (TASKS-35). */}
        <div data-meta className="flex items-center gap-2 flex-wrap text-cap text-fg-muted">
          {([
            <StatusBadge key="s" status={event.status} />,
            event.project ? <span key="p">{event.project}</span> : null,
            (event.humanLabel || event.schedule) ? <span key="r" className="font-mono">{event.humanLabel || event.schedule}</span> : null,
          ].filter(Boolean) as ReactNode[]).map((part, i) => (
            <Fragment key={i}>{i > 0 && <span aria-hidden="true">{'\u00b7'}</span>}{part}</Fragment>
          ))}
        </div>

        <dl className="grid grid-cols-[72px_minmax(0,1fr)] gap-x-3 gap-y-1 text-cap">
          <dt className="text-fg-muted">Last run</dt>
          <dd className="font-mono tabular-nums text-fg">{timeAgo(event.lastRun)}</dd>
          <dt className="text-fg-muted">Next run</dt>
          <dd className="font-mono tabular-nums text-fg">{event.enabled ? timeUntil(event.nextRun) : '--'}</dd>
        </dl>
      </div>

      <div className="p-2 border-t border-line flex gap-1 coarse:gap-2">
        <button
          onClick={() => onEditSchedule?.(event.taskName)}
          className={POP_BTN}
        >
          <Icon icon={Edit3} size="xs" /> Edit
        </button>
        <button
          onClick={() => onRunNow?.(event.taskName)}
          className={POP_BTN}
        >
          <Icon icon={Play} size="xs" /> Run now
        </button>
        <button
          onClick={() => onToggle?.(event.taskName, event.enabled)}
          className={POP_BTN}
        >
          <Icon icon={event.enabled ? Pause : Power} size="xs" /> {event.enabled ? 'Pause' : 'Enable'}
        </button>
      </div>
    </>
  );
}

export function GoogleEventContent({
  event,
  onClose,
  onDelete,
  onEdit,
  onCreateTask,
}: {
  event: GoogleEventPopoverData;
  onClose: () => void;
  onDelete?: (eventId: string, account: string, calendarId: string) => void;
  onEdit?: (event: GoogleEventPopoverData) => void;
  onCreateTask?: (event: GoogleEventPopoverData) => void;
}) {
  const startDate = new Date(event.start);
  const endDate = new Date(event.end);
  const isAllDay = !event.start.includes('T');
  const timeStr = isAllDay
    ? 'All day'
    : `${startDate.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} - ${endDate.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
  const dateStr = startDate.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  const attendeeCount = event.attendees?.length || 0;

  return (
    <>
      <div className="p-3 border-b border-line flex items-center justify-between gap-2">
        <span className="min-w-0 text-body font-medium text-fg truncate" title={event.summary || '(No title)'}>
          {event.summary || '(No title)'}
        </span>
        <IconButton icon={X} label="Close" size="sm" onClick={onClose} className="shrink-0" />
      </div>

      <div className="p-3 space-y-2">
        <div className="text-cap text-fg-2">
          {dateStr} -- {timeStr}
        </div>

        {event.location && (
          <div className="flex items-center gap-1.5 text-cap text-fg-2">
            <Icon icon={MapPin} size="xs" />
            <span className="truncate">{event.location}</span>
          </div>
        )}

        {event.description && (
          <div className="text-cap text-fg-muted line-clamp-3">
            {event.description}
          </div>
        )}

        {attendeeCount > 0 && (
          <div className="flex items-center gap-1.5 text-cap text-fg-2">
            <Icon icon={Users} size="xs" />
            {attendeeCount} attendee{attendeeCount !== 1 ? 's' : ''}
          </div>
        )}
      </div>

      <div className="p-2 border-t border-line flex gap-1 coarse:gap-2">
        {event.htmlLink && (
          <a
            href={event.htmlLink}
            target="_blank"
            rel="noopener noreferrer"
            className={POP_BTN}
          >
            <Icon icon={ExternalLink} size="xs" /> Open in Google
          </a>
        )}
        {onEdit && event.account && event.calendarId && (
          <button
            onClick={() => onEdit(event)}
            className={POP_BTN}
          >
            <Icon icon={Pencil} size="xs" /> Edit
          </button>
        )}
        {onDelete && event.account && event.calendarId && (
          <button
            onClick={() => onDelete(event.googleEventId, event.account!, event.calendarId!)}
            className={`${POP_BTN} !text-err hover:!bg-err/10`}
          >
            <Icon icon={Trash2} size="xs" /> Delete
          </button>
        )}
      </div>
      {onCreateTask && (
        <div className="px-2 pb-2">
          <button
            onClick={() => { onCreateTask(event); onClose(); }}
            className={`${POP_BTN} w-full border border-line`}
          >
            <Icon icon={Plus} size="xs" /> Create task
          </button>
        </div>
      )}
    </>
  );
}
