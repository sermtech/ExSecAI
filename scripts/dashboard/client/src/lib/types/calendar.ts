export interface CalendarLayer {
  id: string;
  type: 'internal' | 'google';
  label?: string;
  account?: string;
  calendarId?: string;
  calendarName?: string;
  color: string;
  visible: boolean;
  syncIntervalMinutes?: number;
}

export interface CalendarsConfig {
  layers: CalendarLayer[];
  autoSyncEnabled: boolean;
  defaultSyncIntervalMinutes: number;
}

export interface GoogleCalendarEvent {
  id: string;
  summary: string;
  start: string;
  end: string;
  location?: string;
  description?: string;
  htmlLink?: string;
  attendees?: Array<{ email: string; responseStatus: string }>;
  layerId?: string;
  account?: string;
  calendarId?: string;
}

export interface GoogleCalendarInfo {
  id: string;
  summary: string;
  primary: boolean;
}
