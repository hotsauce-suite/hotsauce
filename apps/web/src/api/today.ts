// Client for `GET /api/today` (ARCHITECTURE §16): the Today page in one read.

import type { TodayLayout } from '@hotsauce/format'
import { request } from './client'
import type { TaskView } from './tasks'
import type { MeetingActionItems } from './types'

export interface TodayMeeting {
  id: string
  title: string
  start: string
  end: string
  attendees: Array<{ email: string; name?: string }>
  meetLink: string | null
  note: { space: string; path: string } | null
  prep: { space: string; path: string; title: string; date: string; line: string } | null
}

export interface TodayView {
  date: string
  /** `connected: false`: no calendar grant yet (an older server leaves it out). */
  meetings: { events: TodayMeeting[]; error: string | null; connected?: boolean }
  tasks: TaskView[]
  actionItems: MeetingActionItems[]
  notes: Array<{
    space: string
    id: string
    path: string
    title: string
    body: string
    created: string
  }>
  docs: Array<{ space: string; path: string; title: string; changed: string; team: boolean }>
  briefcast: null
}

/** The member's own day: local midnight to midnight, and its date. */
export function localDay(now = new Date()): { from: string; to: string; date: string } {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
  const pad = (n: number) => String(n).padStart(2, '0')
  return {
    from: start.toISOString(),
    to: end.toISOString(),
    date: `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`,
  }
}

/** The member's tile layout (ARCHITECTURE §16.4); `saved` is false while it's the default. */
export interface TodayLayoutView {
  layout: TodayLayout
  saved: boolean
}

/** The header's weather (ARCHITECTURE §16.5), in °C. */
export interface TodayWeather {
  temperature: number
  symbol: string
  high: number
  low: number
  updated: string
  credit: string
  /** The team default's name, when the weather is for that. */
  place?: string
  /** The forecast from the current hour on; missing from older servers. */
  series?: ForecastPoint[]
  /** Wind now (m/s, and compass degrees it blows from); missing from older servers. */
  wind?: { speed: number; from: number }
}

/** One point of the forecast: its symbol and precipitation cover the time until the next one. */
export interface ForecastPoint {
  time: string
  /** °C */
  temperature: number
  symbol: string
  /** mm */
  precipitation: number
}

/** A place found by name (`GET /api/today/places`), position rounded to about 1 km. */
export interface WeatherPlace {
  name: string
  /** Region and country, e.g. "Vermont, United States". */
  detail: string
  lat: number
  lon: number
}

/** A doc in the Team space, with its title as it reads now. */
export interface StartHereDoc {
  path: string
  title: string
}

export const todayApi = {
  get: (now = new Date()) => request<TodayView>('/api/today', { query: localDay(now) }),
  layout: () => request<TodayLayoutView>('/api/today/layout'),
  saveLayout: (layout: TodayLayout) =>
    request<TodayLayoutView>('/api/today/layout', { method: 'PUT', json: { layout } }),
  /** With no place: the team's default, or null when the team has none. */
  weather: (place?: { lat: number; lon: number }) =>
    request<TodayWeather | null>(
      '/api/today/weather',
      place ? { query: { lat: String(place.lat), lon: String(place.lon) } } : {},
    ),
  places: (q: string) => request<{ places: WeatherPlace[] }>('/api/today/places', { query: { q } }),
  /** The named place a shared location is in, or null where nothing is named. */
  placeAt: (lat: number, lon: number) =>
    request<{ place: WeatherPlace | null }>('/api/today/places/at', {
      query: { lat: String(lat), lon: String(lon) },
    }),
  /** The doc Getting started opens for its last step, or null (docs/PLAN-getting-started.md H1). */
  startHere: () => request<{ doc: StartHereDoc | null }>('/api/today/start-here'),
  /** `link` is a doc's link or address as pasted; null clears it. Admins only. */
  setStartHere: (link: string | null) =>
    request<{ doc: StartHereDoc | null }>('/api/today/start-here', {
      method: 'PUT',
      json: { link },
    }),
  defaultPlace: () => request<{ place: WeatherPlace | null }>('/api/today/default-place'),
  setDefaultPlace: (place: WeatherPlace | null) =>
    request<{ place: WeatherPlace | null }>('/api/today/default-place', {
      method: 'PUT',
      json: { place },
    }),
}
