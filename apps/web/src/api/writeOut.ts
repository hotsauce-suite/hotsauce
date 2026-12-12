// Client for `/api/write-out` (docs/PLAN-write-it-out.md): jotted points in, a reply in the
// member's voice out. Nothing is stored or sent.

import { request } from './client'

export type WriteOutPlace = 'comment' | 'checkin' | 'chat' | 'email'

export const writeOutApi = {
  write: (points: string, place: WriteOutPlace, context?: string) =>
    request<{ text: string }>('/api/write-out', {
      method: 'POST',
      json: { points, place, ...(context?.trim() ? { context: context.slice(0, 4_000) } : {}) },
    }),
}
