import { useState, useCallback, useRef, useMemo } from 'react';
import FullCalendar from '@fullcalendar/react';
import dayGridPlugin from '@fullcalendar/daygrid';
import timeGridPlugin from '@fullcalendar/timegrid';
import interactionPlugin from '@fullcalendar/interaction';
import listPlugin from '@fullcalendar/list';
import type { DatesSetArg, EventClickArg, DateSelectArg } from '@fullcalendar/core';
import type { GoogleCalendarEvent, CalendarLayer } from '../../lib/types/calendar';
import { useCalendarEvents, googleEventInputs, tasksLayerVisible, type CalendarEntry } from '../../hooks/useCalendarEvents';
import EventPopover from './EventPopover';
import './fullcalendar-theme.css';

type CalendarViewType = 'dayGridMonth' | 'timeGridWeek' | 'timeGridDay' | 'listWeek';

interface CalendarViewProps {
  entries: CalendarEntry[] | undefined;
  googleEvents?: GoogleCalendarEvent[];
  layers?: CalendarLayer[];
  initialView: string;
  onViewChange: (view: CalendarViewType) => void;
  onRunNow: (taskName: string) => void;
  onToggle: (taskName: string, enabled: boolean) => void;
  onEditSchedule: (taskName: string) => void;
  onCreateTask?: (date: Date) => void;
  onDeleteGoogleEvent?: (eventId: string, account: string, calendarId: string) => void;
  onEditGoogleEvent?: (event: GoogleEventPopoverData) => void;
  onCreateTaskFromEvent?: (event: GoogleEventPopoverData) => void;
  onDatesChange?: (start: Date, end: Date) => void;
}

export default function CalendarView({
  entries,
  googleEvents,
  layers,
  initialView,
  onViewChange,
  onRunNow,
  onToggle,
  onEditSchedule,
  onCreateTask,
  onDeleteGoogleEvent,
  onEditGoogleEvent,
  onCreateTaskFromEvent,
  onDatesChange,
}: CalendarViewProps) {
  const calendarRef = useRef<FullCalendar>(null);
  const [viewRange, setViewRange] = useState<{ start: Date; end: Date } | null>(null);
  const [popover, setPopover] = useState<{
    event: Record<string, unknown>;
    position: { x: number; y: number };
  } | null>(null);

  const taskEvents = useCalendarEvents(
    tasksLayerVisible(layers) ? entries : undefined,
    viewRange?.start ?? null,
    viewRange?.end ?? null,
  );
  const googleCalEvents = useMemo(() => googleEventInputs(googleEvents, layers), [googleEvents, layers]);

  const allEvents = useMemo(() => [...taskEvents, ...googleCalEvents], [taskEvents, googleCalEvents]);

  const handleDatesSet = useCallback((arg: DatesSetArg) => {
    setViewRange({ start: arg.start, end: arg.end });
    onViewChange(arg.view.type as CalendarViewType);
    onDatesChange?.(arg.start, arg.end);
  }, [onViewChange, onDatesChange]);

  const handleEventClick = useCallback((info: EventClickArg) => {
    info.jsEvent.preventDefault();
    const rect = (info.el as HTMLElement).getBoundingClientRect();
    setPopover({
      event: info.event.extendedProps,
      position: { x: rect.right + 8, y: rect.top },
    });
  }, []);

  const handleDateSelect = useCallback((info: DateSelectArg) => {
    // Don't trigger create when clicking on an existing event
    const target = info.jsEvent?.target as HTMLElement | null;
    if (target?.closest('.fc-event')) return;
    onCreateTask?.(info.start);
  }, [onCreateTask]);

  const closePopover = useCallback(() => setPopover(null), []);

  return (
    <div className="rounded-xl border border-line bg-surface p-2 sm:p-4">
      <FullCalendar
        ref={calendarRef}
        plugins={[dayGridPlugin, timeGridPlugin, interactionPlugin, listPlugin]}
        initialView={initialView}
        headerToolbar={{
          left: 'prev,next today',
          center: 'title',
          right: 'dayGridMonth,timeGridWeek,timeGridDay,listWeek',
        }}
        events={allEvents}
        datesSet={handleDatesSet}
        eventClick={handleEventClick}
        /* A month column is ~50px on a phone, so every chip's title is cut. The
           chip itself can carry the whole string for hover/long-press; the cut
           edge gets an ellipsis from fullcalendar-theme.css so it at least
           reads as truncated rather than as the event's actual name. */
        eventDidMount={info => { info.el.title = info.event.title; }}
        selectable
        select={handleDateSelect}
        editable={false}
        height="auto"
        nowIndicator
        dayMaxEvents={4}
        eventTimeFormat={{
          hour: 'numeric',
          minute: '2-digit',
          meridiem: 'short',
        }}
        slotMinTime="06:00:00"
        slotMaxTime="23:00:00"
        firstDay={1}
      />

      {popover && (
        popover.event.isGoogleEvent ? (
          <EventPopover
            event={popover.event as GoogleEventPopoverData}
            position={popover.position}
            onClose={closePopover}
            variant="google"
            onDeleteGoogleEvent={onDeleteGoogleEvent ? (id, account, calId) => {
              closePopover();
              onDeleteGoogleEvent(id, account, calId);
            } : undefined}
            onEditGoogleEvent={onEditGoogleEvent ? (ev) => {
              closePopover();
              onEditGoogleEvent(ev);
            } : undefined}
            onCreateTaskFromEvent={onCreateTaskFromEvent ? (ev) => {
              closePopover();
              onCreateTaskFromEvent(ev);
            } : undefined}
          />
        ) : (
          <EventPopover
            event={popover.event as TaskEventPopoverData}
            position={popover.position}
            onClose={closePopover}
            variant="task"
            onRunNow={(name) => { closePopover(); onRunNow(name); }}
            onToggle={(name, enabled) => { closePopover(); onToggle(name, enabled); }}
            onEditSchedule={(name) => { closePopover(); onEditSchedule(name); }}
          />
        )
      )}
    </div>
  );
}

// Type exports for EventPopover
export type TaskEventPopoverData = {
  taskName: string;
  /** The task's title; shown instead of its path. */
  title?: string;
  schedule: string;
  humanLabel?: string;
  status: string;
  enabled: boolean;
  project?: string;
  lastRun?: string;
  nextRun?: string;
};

export type GoogleEventPopoverData = {
  isGoogleEvent: true;
  googleEventId: string;
  summary: string;
  start: string;
  end: string;
  location?: string;
  description?: string;
  htmlLink?: string;
  attendees?: Array<{ email: string; responseStatus: string }>;
  account?: string;
  calendarId?: string;
};
