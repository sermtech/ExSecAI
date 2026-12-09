import { BASE, fetchJSON, JSON_HEADERS } from './base';
import type { CalendarsConfig, GoogleCalendarEvent, GoogleCalendarInfo } from '../types/calendar';

export function fetchCalendarsConfig(): Promise<CalendarsConfig> {
  return fetchJSON(`${BASE}/calendars/config`);
}

export function updateCalendarsConfig(config: CalendarsConfig): Promise<{ ok: boolean }> {
  return fetchJSON(`${BASE}/calendars/config`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(config),
  });
}

export function fetchGoogleAccounts(): Promise<string[]> {
  return fetchJSON(`${BASE}/calendars/accounts`);
}

export function fetchAccountCalendars(account: string): Promise<GoogleCalendarInfo[]> {
  return fetchJSON(`${BASE}/calendars/google/${encodeURIComponent(account)}/calendars`);
}

export function fetchCalendarEvents(timeMin: string, timeMax: string): Promise<GoogleCalendarEvent[]> {
  const params = new URLSearchParams({ timeMin, timeMax });
  return fetchJSON(`${BASE}/calendars/events?${params}`);
}

export function createGoogleEvent(data: {
  account: string;
  calendarId: string;
  summary: string;
  start: string;
  end: string;
  description?: string;
  location?: string;
  timezone?: string;
}): Promise<{ id: string; summary: string; htmlLink: string }> {
  return fetchJSON(`${BASE}/calendars/events`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(data),
  });
}

export function updateGoogleEvent(
  eventId: string,
  data: {
    account: string;
    calendarId: string;
    summary?: string;
    start?: string;
    end?: string;
    description?: string;
    location?: string;
  },
): Promise<{ id: string; summary: string; htmlLink: string; start: string; end: string }> {
  return fetchJSON(`${BASE}/calendars/events/${encodeURIComponent(eventId)}`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(data),
  });
}

export function deleteGoogleEvent(
  eventId: string,
  account: string,
  calendarId: string,
): Promise<{ deleted: boolean }> {
  const params = new URLSearchParams({ account, calendarId });
  return fetchJSON(`${BASE}/calendars/events/${encodeURIComponent(eventId)}?${params}`, {
    method: 'DELETE',
  });
}

export function syncCalendars(timeMin?: string, timeMax?: string): Promise<{ synced: number }> {
  return fetchJSON(`${BASE}/calendars/sync`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ timeMin, timeMax }),
  });
}
