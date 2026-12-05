// Client for `/api/recap` (docs/PLAN-year-in-review.md): the member's year and the team's.

import { request } from './client'
import { memberTimeZone } from './tasks'

export interface MeetingRef {
  space: string
  path: string
  title: string
  date: string
  minutes: number | null
}

export interface MeetingTotals {
  meetings: number
  minutes: number
  people: number
  companies: number
  topCompanies: Array<{ domain: string; meetings: number }>
  busiestMonth: { month: number; meetings: number } | null
  busiestWeekday: { weekday: number; meetings: number } | null
  byMonth: number[]
}

export interface AppCounts {
  docs: number
  tasks: number
  clips: number
  words: number
}

export interface RecapQuote {
  text: string
  space: string
  path: string
  title: string
  date: string
}

export interface PersonalRecap {
  year: number
  years: number[]
  meetings: MeetingTotals & {
    topPeople: Array<{ name: string; email: string; meetings: number }>
    longest: MeetingRef | null
    first: MeetingRef | null
  }
  apps: AppCounts
  title: string | null
  quote: RecapQuote | null
  quoteHidden: boolean
  ai: boolean
}

export interface TeamRecap {
  year: number
  years: number[]
  org: string
  meetings: MeetingTotals
  members: number
  apps: AppCounts
  headline: string | null
  ai: boolean
}

const BASE = '/api/recap'
const query = (year?: number) =>
  `?tz=${encodeURIComponent(memberTimeZone())}${year ? `&year=${year}` : ''}`

export const recapApi = {
  personal: (year?: number) => request<PersonalRecap>(`${BASE}${query(year)}`),
  team: (year?: number) => request<TeamRecap>(`${BASE}/team${query(year)}`),
  quote: (year: number, action: 'shuffle' | 'hide' | 'show') =>
    request<PersonalRecap>(`${BASE}/quote`, {
      method: 'POST',
      json: { year, tz: memberTimeZone(), action },
    }),
}
