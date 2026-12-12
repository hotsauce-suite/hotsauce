// Client for `/api/catch-up` (docs/PLAN-catch-up.md): what changed in a doc since the member last
// opened it, its gist, recording the visit, and a summary of a long conversation.

import { request } from './client'

export interface CatchUpPerson {
  email: string
  name: string
  /** The AI tool behind the change, when one made it. */
  via?: string
}

export interface CatchUpChanges {
  since: string
  base: string | null
  head: string
  edits: number
  added: number
  removed: number
  people: CatchUpPerson[]
}

export interface CatchUpView {
  head: string | null
  visitedAt: string | null
  changes: CatchUpChanges | null
}

const BASE = '/api/catch-up'

export const catchUpApi = {
  get: (space: string, path: string) => request<CatchUpView>(BASE, { query: { space, path } }),
  gist: (space: string, path: string, base: string, head: string) =>
    request<{ gist: string | null }>(`${BASE}/gist`, { query: { space, path, base, head } }),
  diff: (space: string, path: string, base: string, head: string) =>
    request<{ diff: string }>(`${BASE}/diff`, { query: { space, path, base, head } }),
  seen: (space: string, path: string, head: string) =>
    request<{ recorded: boolean }>(`${BASE}/seen`, {
      method: 'POST',
      json: { space, path, head },
    }),
  thread: (space: string, path: string) =>
    request<{ summary: string | null; count: number }>(`${BASE}/thread`, {
      query: { space, path },
    }),
}
