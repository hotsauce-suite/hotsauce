// Client for double-bracket links and mentions (docs/PLAN-double-bracket-links.md).

import type { LinkResolution, LinkSuggestion } from '@hotsauce/format'
import { request } from './client'

export interface Mention {
  /** Where it is in the page's text and exactly what is there, to turn it into a link. */
  at: number
  words: string
  before: string
  match: string
  after: string
}

export interface MentionPage {
  space: string
  path: string
  title: string
  kind: string
  date: string
  mentions: Mention[]
  canLink: boolean
}

export interface MentionList {
  linked: MentionPage[]
  unlinked: MentionPage[]
}

/** A link as written: what it points at and its own words. */
export interface LinkRef {
  target: string
  text?: string | undefined
}

export const mentionsApi = {
  /** What to offer for `[[query`. No `space`: the page may be saved to either. */
  suggest: (query: string, space?: string) =>
    request<LinkSuggestion[]>('/api/wiki-links/targets', { query: { q: query, space } }),
  resolve: (space: string, links: LinkRef[]) =>
    request<LinkResolution[]>('/api/wiki-links/resolve', {
      method: 'POST',
      json: { space, links },
    }),
  list: (space: string, path: string) =>
    request<MentionList>('/api/mentions', { query: { space, path } }),
  link: (body: {
    item: { space: string; path: string }
    page: { space: string; path: string }
    at: number
    words: string
  }) => request<{ ok: true }>('/api/mentions/link', { method: 'POST', json: body }),
}
