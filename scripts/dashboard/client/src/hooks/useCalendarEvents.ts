import { useMemo } from 'react';
import type { EventInput } from '@fullcalendar/core';
import type { ScheduleEntry } from '../lib/types';
import type { CalendarLayer, GoogleCalendarEvent } from '../lib/types/calendar';
import { generateOccurrences } from '../lib/schedule-utils';
import { getDisplayName } from '../lib/format';

// A project's MARK colour: the dot or left edge of a neutral event, never its
// fill (calm redesign, TASKS-21). Text is always the theme's primary text on a
// neutral surface, so no colour has to carry white text (CROSS-07: white on
// these fills measured 2.15-2.43:1).
const PROJECT_COLORS: Record<string, string> = {
  GENERAL: '#6366f1',   // indigo
  Work: '#0ea5e9',      // sky
  Personal: '#10b981',  // emerald
  SELF: '#f59e0b',      // amber
};
const DEFAULT_COLOR = '#8b5cf6'; // violet
const DISABLED_COLOR = '#4b5563'; // gray-600

function getProjectColor(project?: string): string {
  if (!project) return DEFAULT_COLOR;
  return PROJECT_COLORS[project] || DEFAULT_COLOR;
}

/** A schedule entry, optionally carrying its task's title (SchedulePage adds it). */
export type CalendarEntry = ScheduleEntry & { title?: string };

/**
 * FullCalendar events for the recurring tasks in view. Wall-clock schedules
 * are drawn at every slot (local time, `lib/schedule-utils#generateOccurrences`);
 * an elapsed-time schedule ("every 2 hours") is drawn once, at the server's
 * `nextRun`, because only the server knows the last run it counts from.
 */
export function useCalendarEvents(
  entries: CalendarEntry[] | undefined,
  viewStart: Date | null,
  viewEnd: Date | null
): EventInput[] {
  return useMemo(() => {
    if (!entries || !viewStart || !viewEnd) return [];

    const events: EventInput[] = [];
    for (const entry of entries) {
      let starts = generateOccurrences(entry.schedule, viewStart, viewEnd);
      if (starts.length === 0 && entry.nextRun) {
        const next = new Date(entry.nextRun);
        starts = next >= viewStart && next <= viewEnd ? [next] : [];
      }
      const title = entry.title || getDisplayName(entry.taskName);
      for (const start of starts) {
        events.push({
          title,
          start,
          allDay: false,
          borderColor: entry.enabled ? getProjectColor(entry.project) : DISABLED_COLOR,
          classNames: [
            'fc-event-calm',
            !entry.enabled ? 'fc-event-disabled' : '',
            entry.status === 'In Progress' ? 'fc-event-running' : '',
          ].filter(Boolean),
          extendedProps: {
            sourceId: 'exsecai-tasks',
            taskName: entry.taskName,
            title,
            schedule: entry.schedule,
            status: entry.status,
            enabled: entry.enabled,
            project: entry.project,
            lastRun: entry.lastRun,
            nextRun: entry.nextRun,
            humanLabel: entry.humanLabel,
            rrule: entry.rrule,
          },
        });
      }
    }
    return events;
  }, [entries, viewStart, viewEnd]);
}

/** The ExSecAI tasks layer is shown unless the user hid it in Layers. */
export function tasksLayerVisible(layers: CalendarLayer[] | undefined): boolean {
  const internal = layers?.find(l => l.id === 'exsecai-tasks');
  return !internal || internal.visible;
}

/** Google events of the visible layers, as neutral events marked with the layer colour. */
export function googleEventInputs(googleEvents: GoogleCalendarEvent[] | undefined, layers: CalendarLayer[] | undefined): EventInput[] {
  if (!googleEvents || !layers) return [];
  const out: EventInput[] = [];
  for (const ge of googleEvents) {
    const layer = layers.find(l => l.id === ge.layerId);
    if (layer && !layer.visible) continue;
    out.push({
      title: ge.summary || '(No title)',
      start: ge.start,
      end: ge.end,
      borderColor: layer?.color || '#ef4444',
      classNames: ['fc-event-calm'],
      extendedProps: {
        sourceId: 'google',
        isGoogleEvent: true,
        googleEventId: ge.id,
        summary: ge.summary,
        start: ge.start,
        end: ge.end,
        location: ge.location,
        description: ge.description,
        htmlLink: ge.htmlLink,
        attendees: ge.attendees,
        layerId: ge.layerId,
        account: ge.account,
        calendarId: ge.calendarId,
      },
    });
  }
  return out;
}
