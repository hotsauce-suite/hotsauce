// Client for `/api/needs-you` (docs/PLAN-needs-you.md): what waits on the member to act, at the top
// of Today, and their marks on it.

import { request } from './client'
import { localDay } from './today'

export type NeedsYouKind = 'sign' | 'checkin' | 'due' | 'form' | 'mention'

export interface NeedsYouItem {
  /** What its marks are kept under: a mention's item id, or a Needs you key. */
  key: string
  kind: NeedsYouKind
  title: string
  /** One plain line saying why it is here. */
  why: string
  /** The page that deals with it; null when it's done elsewhere (a link in an email). */
  url: string | null
  at: string
  /** A repeating due task: Done moves it to its next date, so there is no Undo. */
  repeats?: boolean
}

export interface NeedsYouUpdate {
  title: string
  by: string
  at: string
  url: string
}

export interface NeedsYouView {
  items: NeedsYouItem[]
  count: number
  updates: { docs: NeedsYouUpdate[]; clips: NeedsYouUpdate[]; links: NeedsYouUpdate[] }
  canMark: boolean
}

export type NeedsYouMark =
  | { action: 'seen' | 'done' | 'undone' }
  | { action: 'later'; when: 'tomorrow' | 'monday' }

const BASE = '/api/needs-you'

function zone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

export const needsYouApi = {
  list: () => request<NeedsYouView>(`${BASE}?date=${localDay().date}`),
  mark: (key: string, mark: NeedsYouMark) =>
    request<NeedsYouView>(`${BASE}/${encodeURIComponent(key)}`, {
      method: 'POST',
      json: { ...mark, zone: zone(), date: localDay().date },
    }),
  clearUpdates: () =>
    request<NeedsYouView>(`${BASE}/updates/clear`, {
      method: 'POST',
      json: { date: localDay().date },
    }),
}
