// Client for `/api/calendar` (ARCHITECTURE §7.2, §7.8): the member's Google Calendar, read-only,
// served from the server's cache.

import { request } from './client'
import type {
  CalendarChoice,
  CalendarEvent,
  CalendarMatch,
  CalendarStatus,
  CoverageItem,
  GuestBrief,
  MeetingPrep,
} from './types'

export const calendarApi = {
  /** Events overlapping `[from, to)`, ISO timestamps. */
  upcoming: (range: { from: string; to: string }) =>
    request<CalendarEvent[]>('/api/calendar/upcoming', { query: range }),
  status: () => request<CalendarStatus>('/api/calendar/status'),
  /** Syncs with Google unless the last attempt was under a minute ago. */
  refresh: () => request<CalendarStatus>('/api/calendar/refresh', { method: 'POST' }),
  /** The event a Meet call (`abc-defg-hij`) belongs to. */
  match: (meet: string) => request<CalendarMatch>('/api/calendar/match', { query: { meet } }),
  /** Past meetings with others and their notes; the server defaults to the last 14 days. */
  coverage: (range: { from?: string; to?: string } = {}) =>
    request<CoverageItem[]>('/api/calendar/coverage', { query: range }),
  /** Prep for one upcoming event; `at` is its start. */
  prep: (event: { id: string; start: string }) =>
    request<MeetingPrep>('/api/calendar/prep', { query: { event: event.id, at: event.start } }),
  research: (event: string, at: string, once: boolean, guest?: { email: string; name: string }) =>
    request<{ brief: GuestBrief | null }>('/api/calendar/prep/research', {
      method: 'POST',
      json: { event, at, once, guest },
    }),
  setResearch: (automatic: boolean) =>
    request<{ automatic: boolean }>('/api/calendar/prep/settings', {
      method: 'PUT',
      json: { automatic },
    }),
  calendars: () => request<{ calendars: CalendarChoice[] }>('/api/calendar/calendars'),
  /** The extra calendars to sync; primary is implied. */
  setCalendars: (ids: string[], personal?: string[]) =>
    request<{ calendars: CalendarChoice[] }>('/api/calendar/calendars', {
      method: 'PUT',
      json: { ids, personal },
    }),
}
