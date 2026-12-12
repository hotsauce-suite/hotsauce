// Client for Tidy suggestions (docs/PLAN-tidy.md): `/api/tidy`.

import { request } from './client'

export type TidyApp = 'links' | 'tasks' | 'files'

export interface TidyItem {
  space: string
  id: string
  title: string
  /** "example.com · saved Oct 2, 2026". */
  detail: string
}

export interface TidySuggestion {
  app: TidyApp
  /** "14 pages unread for 2 months"; "" when there is nothing to tidy. */
  label: string
  /** "Archive" or "Move to Trash". */
  verb: string
  items: TidyItem[]
  /** Whether the quiet line shows at the top of the app. */
  show: boolean
}

export interface TidyRun {
  id: string
  app: TidyApp
  at: string
  /** "14 pages archived". */
  label: string
  count: number
  undone: boolean
}

export interface TidyResult {
  run: TidyRun
  skipped: number
}

export const tidyApi = {
  suggest: (app: TidyApp) => request<TidySuggestion>(`/api/tidy/${app}`),
  apply: (app: TidyApp, items: Array<{ space: string; id: string }>) =>
    request<TidyResult>(`/api/tidy/${app}`, { method: 'POST', json: { items } }),
  undo: (runId: string) =>
    request<TidyResult>(`/api/tidy/runs/${encodeURIComponent(runId)}/undo`, { method: 'POST' }),
  runs: (app: TidyApp) => request<{ runs: TidyRun[] }>('/api/tidy/runs', { query: { app } }),
  notNow: (app: TidyApp) =>
    request<{ until: string }>(`/api/tidy/${app}/not-now`, { method: 'POST' }),
}
