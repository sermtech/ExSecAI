import { useState, useCallback } from 'react';

type ViewMode = 'calendar' | 'list';
type CalendarView = 'dayGridMonth' | 'timeGridWeek' | 'timeGridDay' | 'listWeek';

const STORAGE_KEYS = {
  viewMode: 'schedule.viewMode',
  calendarView: 'schedule.calendarView',
} as const;

function readStorage<T extends string>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return (v as T) || fallback;
  } catch {
    return fallback;
  }
}

function writeStorage(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* quota */ }
}

export function useScheduleViewPrefs() {
  const [viewMode, setViewModeState] = useState<ViewMode>(
    () => readStorage<ViewMode>(STORAGE_KEYS.viewMode, 'calendar')
  );
  const [calendarView, setCalendarViewState] = useState<CalendarView>(
    () => readStorage<CalendarView>(STORAGE_KEYS.calendarView, 'dayGridMonth')
  );

  const setViewMode = useCallback((mode: ViewMode) => {
    setViewModeState(mode);
    writeStorage(STORAGE_KEYS.viewMode, mode);
  }, []);

  const setCalendarView = useCallback((view: CalendarView) => {
    setCalendarViewState(view);
    writeStorage(STORAGE_KEYS.calendarView, view);
  }, []);

  return { viewMode, calendarView, setViewMode, setCalendarView };
}
