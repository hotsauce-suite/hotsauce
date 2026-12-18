// Client for Hotsauce Send (docs/PLAN-send.md): tracked decks, per-link controls, and public
// branded viewing at `/d/<token>`.

import type { DeckPage, DeckVersion } from '@hotsauce/format'
import {
  apiUrl,
  getAuthHeaders,
  HotsauceApiError,
  request,
  requestBlob,
  toApiError,
} from './client'

export type { DeckPage, DeckVersion }

export interface DeckLinkView {
  id: string
  name: string
  token: string
  url: string
  active: boolean
  expired: boolean
  requireEmail: boolean
  hasPasscode: boolean
  expiresAt: string | null
  allowDownload: boolean
  created: string
  createdBy: string
  visits: number
  lastViewedAt: string | null
}

export interface VisitPageStat {
  page: number
  durationMs: number
}

export interface VisitSummary {
  id: string
  linkId: string
  linkName: string
  version: number
  viewerEmail: string | null
  startedAt: string
  lastSeenAt: string
  totalMs: number
  pagesViewed: number
  totalPages: number
  completion: number
  downloaded: boolean
  pages: VisitPageStat[]
}

export interface PageAggregate {
  page: number
  views: number
  totalMs: number
  avgMs: number
}

export interface DeckAnalytics {
  totalVisits: number
  uniqueViewers: number
  avgDurationMs: number
  avgCompletion: number
  downloads: number
  pages: PageAggregate[]
  visits: VisitSummary[]
}

export interface DeckSummary {
  space: string
  id: string
  title: string
  sourceName: string
  pageCount: number
  version: number
  linkCount: number
  activeLinkCount: number
  visits: number
  lastViewedAt: string | null
  created: string
  createdBy: string
  updated: string | null
}

export interface DeckDetail extends DeckSummary {
  versions: DeckVersion[]
  links: DeckLinkView[]
  analytics: DeckAnalytics
  blobOid: string
}

export interface PublicDeckView {
  status: 'locked' | 'ready'
  title: string
  orgName: string
  version: number
  pageCount: number
  pages: DeckPage[]
  allowDownload: boolean
  requireEmail: boolean
  requirePasscode: boolean
  viewerEmail: string | null
  visitId: string | null
}

export interface LinkCreateInput {
  name: string
  requireEmail?: boolean
  passcode?: string | null
  expiresAt?: string | null
  allowDownload?: boolean
}

export interface LinkUpdateInput {
  name?: string
  active?: boolean
  requireEmail?: boolean
  passcode?: string | null
  expiresAt?: string | null
  allowDownload?: boolean
}

const enc = (s: string) => encodeURIComponent(s)

export function absoluteSendUrl(tokenOrPath: string): string {
  const path = tokenOrPath.startsWith('/') ? tokenOrPath : `/d/${tokenOrPath}`
  return new URL(path, window.location.origin).toString()
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0s'
  const totalSec = Math.round(ms / 1000)
  if (totalSec < 1) return '< 1s'
  const hours = Math.floor(totalSec / 3600)
  const mins = Math.floor((totalSec % 3600) / 60)
  const secs = totalSec % 60
  if (hours > 0) return `${hours}h ${mins}m`
  if (mins > 0) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`
  return `${secs}s`
}

export const sendApi = {
  list: () => request<{ decks: DeckSummary[] }>('/api/send'),

  get: (space: string, id: string) =>
    request<{ deck: DeckDetail }>(`/api/send/${enc(space)}/${enc(id)}`).then((r) => r.deck),

  createFromFile: (body: { fileSpace: string; fileId: string; title?: string; space?: string }) =>
    request<{ deck: DeckDetail }>('/api/send', { method: 'POST', json: body }).then((r) => r.deck),

  upload: async (input: { file: File; title?: string; space?: string }): Promise<DeckDetail> => {
    const form = new FormData()
    form.append('file', input.file)
    if (input.title?.trim()) form.append('title', input.title.trim())
    if (input.space) form.append('space', input.space)
    const headers = await getAuthHeaders()
    const res = await fetch(apiUrl('/api/send/upload'), {
      method: 'POST',
      headers,
      body: form,
      credentials: 'same-origin',
    })
    if (!res.ok) throw await toApiError(res)
    const body = (await res.json()) as { deck: DeckDetail }
    return body.deck
  },

  rename: (space: string, id: string, title: string) =>
    request<{ deck: DeckDetail }>(`/api/send/${enc(space)}/${enc(id)}`, {
      method: 'PATCH',
      json: { title },
    }).then((r) => r.deck),

  move: (space: string, id: string, toSpace: string) =>
    request<{ deck: DeckDetail }>(`/api/send/${enc(space)}/${enc(id)}/move`, {
      method: 'POST',
      json: { toSpace },
    }).then((r) => r.deck),

  remove: (space: string, id: string) =>
    request<void>(`/api/send/${enc(space)}/${enc(id)}`, { method: 'DELETE' }),

  sourcePdf: async (space: string, id: string): Promise<ArrayBuffer> => {
    const blob = await requestBlob(`/api/send/${enc(space)}/${enc(id)}/source.pdf`)
    return blob.arrayBuffer()
  },

  createLink: (space: string, id: string, body: LinkCreateInput) =>
    request<{ deck: DeckDetail; link: DeckLinkView }>(`/api/send/${enc(space)}/${enc(id)}/links`, {
      method: 'POST',
      json: body,
    }),

  updateLink: (space: string, id: string, linkId: string, body: LinkUpdateInput) =>
    request<{ deck: DeckDetail }>(`/api/send/${enc(space)}/${enc(id)}/links/${enc(linkId)}`, {
      method: 'PATCH',
      json: body,
    }).then((r) => r.deck),

  deleteLink: (space: string, id: string, linkId: string) =>
    request<{ deck: DeckDetail }>(`/api/send/${enc(space)}/${enc(id)}/links/${enc(linkId)}`, {
      method: 'DELETE',
    }).then((r) => r.deck),
}

async function publicFetch(path: string, init?: RequestInit): Promise<Response> {
  let res: Response
  try {
    res = await fetch(apiUrl(path), { credentials: 'same-origin', ...init })
  } catch {
    throw new HotsauceApiError('network', 'Couldn’t reach the server', 0)
  }
  if (!res.ok) throw await toApiError(res)
  return res
}

/** Public `/d/<token>` viewer API (never sends Hotsauce member auth headers). */
export const sendViewApi = {
  info: async (token: string): Promise<PublicDeckView> => {
    const res = await publicFetch(`/api/send-view/${enc(token)}`)
    return (await res.json()) as PublicDeckView
  },

  unlock: async (
    token: string,
    body: { email?: string; passcode?: string },
  ): Promise<PublicDeckView> => {
    const res = await publicFetch(`/api/send-view/${enc(token)}/unlock`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return (await res.json()) as PublicDeckView
  },

  pdf: async (token: string): Promise<ArrayBuffer> => {
    const res = await publicFetch(`/api/send-view/${enc(token)}/pdf`)
    return res.arrayBuffer()
  },

  downloadUrl: (token: string): string =>
    apiUrl(`/api/send-view/${enc(token)}/pdf`, { download: 1 }),

  track: async (token: string, page: number, durationMs: number): Promise<void> => {
    await publicFetch(`/api/send-view/${enc(token)}/track`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ page, durationMs }),
      keepalive: true,
    }).catch(() => {})
  },

  trackBeacon: (token: string, page: number, durationMs: number): void => {
    const url = apiUrl(`/api/send-view/${enc(token)}/track`)
    const payload = JSON.stringify({ page, durationMs })
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const ok = navigator.sendBeacon(url, new Blob([payload], { type: 'text/plain' }))
      if (ok) return
    }
    void fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: payload,
      credentials: 'same-origin',
      keepalive: true,
    }).catch(() => {})
  },
}
