import { useEffect, useMemo, useState } from 'react';
import type { EventInput } from '@fullcalendar/core';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import BottomSheet from '../ui/BottomSheet';
import { IconButton } from '../ui/IconButton';
import { Icon } from '../ui/Icon';
import { useCalendarEvents, googleEventInputs, tasksLayerVisible, type CalendarEntry } from '../../hooks/useCalendarEvents';
import type { CalendarLayer, GoogleCalendarEvent } from '../../lib/types/calendar';
import { TaskEventContent, GoogleEventContent } from './EventPopover';
import type { TaskEventPopoverData, GoogleEventPopoverData } from './CalendarView';

const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Local midnight of `d`'s day. */
const dayOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
/** Monday 00:00 of the week holding `d` (the calendar's firstDay=1). */
const mondayOf = (d: Date) => { const m = dayOf(d); m.setDate(m.getDate() - ((m.getDay() + 6) % 7)); return m; };
const addDays = (d: Date, n: number) => { const r = new Date(d); r.setDate(r.getDate() + n); return r; };
const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

interface AgendaItem {
  key: string;
  start: Date;
  allDay: boolean;
  title: string;
  color: string;
  sub: string;
  props: Record<string, unknown>;
}

/** An event's start as a local Date; a Google all-day date ("2026-10-27") is LOCAL midnight, not UTC. */
function startOf(ev: EventInput): { start: Date; allDay: boolean } {
  const s = ev.start;
  if (typeof s === 'string' && !s.includes('T')) {
    const [y, m, d] = s.split('-').map(Number);
    return { start: new Date(y, m - 1, d), allDay: true };
  }
  return { start: new Date(s as string | Date), allDay: false };
}

function toItem(ev: EventInput, i: number): AgendaItem {
  const { start, allDay } = startOf(ev);
  const props = (ev.extendedProps ?? {}) as Record<string, unknown>;
  const sub = props.isGoogleEvent
    ? 'Google Calendar'
    : [props.project, props.humanLabel || props.schedule].filter(Boolean).join(' - ');
  return { key: `${i}-${start.getTime()}`, start, allDay, title: String(ev.title ?? ''), color: String(ev.borderColor ?? ''), sub, props };
}

interface ScheduleAgendaProps {
  entries: CalendarEntry[] | undefined;
  googleEvents?: GoogleCalendarEvent[];
  layers?: CalendarLayer[];
  onRunNow: (taskName: string) => void;
  onToggle: (taskName: string, enabled: boolean) => void;
  onEditSchedule: (taskName: string) => void;
  onDeleteGoogleEvent?: (eventId: string, account: string, calendarId: string) => void;
  onEditGoogleEvent?: (event: GoogleEventPopoverData) => void;
  onCreateTaskFromEvent?: (event: GoogleEventPopoverData) => void;
  /** The week in view, [Monday 00:00, next Monday 00:00), so the page fetches its Google events. */
  onDatesChange?: (start: Date, end: Date) => void;
}

/**
 * The Schedule below lg (decision D4, TASKS-10): a week strip and the chosen
 * day's agenda. The month grid gave each day ~50px, so its chips showed only a
 * time, measured 44x18, and a tap opened the neighbouring task. Every row here
 * is full width; its details open in a bottom sheet with the same actions the
 * desktop popover has. The occurrences come from the same `useCalendarEvents`
 * the desktop calendar uses, so both draw the same slots.
 */
export default function ScheduleAgenda({
  entries, googleEvents, layers, onRunNow, onToggle, onEditSchedule,
  onDeleteGoogleEvent, onEditGoogleEvent, onCreateTaskFromEvent, onDatesChange,
}: ScheduleAgendaProps) {
  const [selected, setSelected] = useState(() => dayOf(new Date()));
  const [open, setOpen] = useState<AgendaItem | null>(null);
  const weekStart = useMemo(() => mondayOf(selected), [selected]);
  const weekEnd = useMemo(() => addDays(weekStart, 7), [weekStart]);

  useEffect(() => { onDatesChange?.(weekStart, weekEnd); }, [weekStart, weekEnd, onDatesChange]);

  const taskEvents = useCalendarEvents(tasksLayerVisible(layers) ? entries : undefined, weekStart, new Date(weekEnd.getTime() - 1));
  const items = useMemo(
    () => [...taskEvents, ...googleEventInputs(googleEvents, layers)].map(toItem).sort((a, b) => a.start.getTime() - b.start.getTime()),
    [taskEvents, googleEvents, layers],
  );

  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  // An event is listed on the day it starts (a multi-day Google event too).
  const onDay = (item: AgendaItem, day: Date) => sameDay(item.start, day);
  const dayItems = items.filter(it => onDay(it, selected));
  const today = dayOf(new Date());

  const close = () => setOpen(null);

  return (
    <div className="space-y-3">
      {/* The seven days take the full width (>= 44px each at 375); the week
          arrows sit on the date row below, not beside the strip. */}
      <div>
        <div role="group" aria-label="Week" className="grid grid-cols-7 gap-1">
          {days.map(day => {
            const n = items.filter(it => onDay(it, day)).length;
            const on = sameDay(day, selected);
            return (
              <button
                key={day.getTime()}
                type="button"
                data-day={day.getDate()}
                aria-pressed={on}
                aria-label={`${DAY_SHORT[day.getDay()]} ${day.getDate()}, ${n} ${n === 1 ? 'event' : 'events'}${sameDay(day, today) ? ', today' : ''}`}
                onClick={() => setSelected(day)}
                className={`flex flex-col items-center gap-0.5 min-h-14 py-1.5 rounded-lg border transition-press active:scale-[0.97] ${on ? 'bg-surface-2 border-line-strong text-fg' : 'border-transparent text-fg-2'}`}
              >
                <span className="text-mini text-fg-muted">{DAY_SHORT[day.getDay()]}</span>
                <span className={`font-mono tabular-nums text-body ${sameDay(day, today) ? 'font-semibold text-fg' : ''}`}>{day.getDate()}</span>
                <span aria-hidden="true" className="flex gap-0.5 h-1">
                  {Array.from({ length: Math.min(n, 3) }, (_, i) => <span key={i} className="w-1 h-1 rounded-full bg-fg-muted" />)}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex items-center justify-between gap-2">
        <IconButton icon={ChevronLeft} label="Previous week" onClick={() => setSelected(s => addDays(s, -7))} />
        <h2 className="text-body font-semibold text-fg text-center">
          {selected.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}
        </h2>
        <IconButton icon={ChevronRight} label="Next week" onClick={() => setSelected(s => addDays(s, 7))} />
      </div>

      {dayItems.length === 0 ? (
        <p className="rounded-xl border border-line bg-surface p-6 text-center text-body text-fg-muted">Nothing scheduled</p>
      ) : (
        <ul aria-label="Agenda" className="rounded-xl border border-line bg-surface divide-y divide-line">
          {dayItems.map(item => (
            <li key={item.key}>
              <button
                type="button"
                onClick={() => setOpen(item)}
                className="w-full flex items-center gap-3 px-3 min-h-14 py-2 text-left active:bg-surface-2"
              >
                <span className="w-16 shrink-0 font-mono tabular-nums text-cap text-fg-muted">
                  {item.allDay ? 'All day' : item.start.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                </span>
                <span aria-hidden="true" className="w-2 h-2 shrink-0 rounded-full" style={{ backgroundColor: item.color }} />
                <span className="flex-1 min-w-0">
                  <span className={`block text-body font-medium truncate ${item.props.enabled === false ? 'text-fg-muted line-through' : 'text-fg'}`}>{item.title}</span>
                  {item.sub && <span className="block text-cap text-fg-muted truncate">{item.sub}</span>}
                </span>
                <Icon icon={ChevronRight} size="sm" className="text-fg-muted shrink-0" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {open && (
        <BottomSheet label={open.title} onClose={close}>
          {open.props.isGoogleEvent ? (
            <GoogleEventContent
              event={open.props as GoogleEventPopoverData}
              onClose={close}
              onDelete={onDeleteGoogleEvent ? (id, account, cal) => { close(); onDeleteGoogleEvent(id, account, cal); } : undefined}
              onEdit={onEditGoogleEvent ? (ev) => { close(); onEditGoogleEvent(ev); } : undefined}
              onCreateTask={onCreateTaskFromEvent ? (ev) => { close(); onCreateTaskFromEvent(ev); } : undefined}
            />
          ) : (
            <TaskEventContent
              event={open.props as TaskEventPopoverData}
              onClose={close}
              onRunNow={(name) => { close(); onRunNow(name); }}
              onToggle={(name, enabled) => { close(); onToggle(name, enabled); }}
              onEditSchedule={(name) => { close(); onEditSchedule(name); }}
            />
          )}
        </BottomSheet>
      )}
    </div>
  );
}
