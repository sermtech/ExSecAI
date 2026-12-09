import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  fetchCalendarsConfig,
  updateCalendarsConfig,
  fetchCalendarEvents,
  syncCalendars,
} from '../lib/api/calendars';
import type { CalendarsConfig } from '../lib/types/calendar';

export function useCalendarsConfig() {
  return useQuery({
    queryKey: ['calendars-config'],
    queryFn: fetchCalendarsConfig,
    staleTime: 60_000,
  });
}

export function useGoogleCalendarEvents(timeMin: string | null, timeMax: string | null) {
  return useQuery({
    queryKey: ['google-calendar-events', timeMin, timeMax],
    queryFn: () => fetchCalendarEvents(timeMin!, timeMax!),
    enabled: !!timeMin && !!timeMax,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
}

export function useUpdateCalendarsConfig() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (config: CalendarsConfig) => updateCalendarsConfig(config),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['calendars-config'] });
    },
  });
}

export function useSyncCalendars() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (params: { timeMin?: string; timeMax?: string } | void) => {
      const p = params || {};
      return syncCalendars(p.timeMin, p.timeMax);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['google-calendar-events'] });
    },
  });
}
