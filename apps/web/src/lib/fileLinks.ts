// What a file is called and where it opens, for search results and double-bracket links.

import type { LinkItem } from '@hotsauce/format'
import { personUrl } from '../api/people'
import { checkinFileUrl } from '../apps/checkins/manifest'
import { type AppId, appForFile } from '../apps/registry'
import {
  fileUrl,
  linkFileUrl,
  meetingFileKind,
  sendFileUrl,
  signFileUrl,
  tableFileUrl,
} from './paths'

/** What each app calls one of its files, on a search result. */
const KIND_LABEL: Partial<Record<AppId, string>> = {
  docs: 'Doc',
  meetings: 'Meeting',
  tasks: 'Task',
  notes: 'Note',
  boards: 'Board',
  files: 'File',
  forms: 'Form',
  tables: 'Table',
  links: 'Link',
  people: 'Person',
  checkins: 'Check-in',
}

/** A shared page, `pages/<ULID>.md`, lives at `/pages/<space>/<id>`. */
const PAGE_FILE = /^pages\/([0-9A-Z]{26})\.md$/i

export function kindLabel(path: string): string {
  if (PAGE_FILE.test(path)) return 'Page'
  if (meetingFileKind(path) === 'transcript') return 'Transcript'
  if (/^checkins\/[^/]+\/[^/]+\//.test(path)) return 'Check-in answer'
  if (/^forms\/[^/]+\/[^/]+\.md$/.test(path)) return 'Form answer'
  return KIND_LABEL[appForFile(path).id] ?? 'Doc'
}

/**
 * Where a search result opens: in the app that owns it. Only a file that app can show goes
 * there (`tasks/archive/x.md` is not a task); anything else opens in Docs, as `fileUrl` does.
 */
export function hitUrl(space: string, path: string): string {
  const page = PAGE_FILE.exec(path)
  if (page) return `/pages/${encodeURIComponent(space)}/${page[1]}`
  switch (appForFile(path).id) {
    case 'links':
      return linkFileUrl(space, path) ?? fileUrl(space, path)
    case 'tables':
      return tableFileUrl(space, path) ?? fileUrl(space, path)
    case 'people':
      return /^people\/[^/]+\.md$/i.test(path)
        ? personUrl(path.replace(/^people\//, '').replace(/\.md$/i, ''))
        : fileUrl(space, path)
    case 'checkins':
      return checkinFileUrl(path)
    case 'sign':
      return signFileUrl(space, path) ?? fileUrl(space, path)
    case 'send':
      return sendFileUrl(space, path) ?? fileUrl(space, path)
    default:
      return fileUrl(space, path)
  }
}

/** Where a double-bracket link opens. Clips and people aren't files; the rest open as search does. */
export function itemUrl(item: Pick<LinkItem, 'space' | 'path' | 'kind'>): string {
  if (item.kind === 'clip') return `/clips/${encodeURIComponent(item.path.replace(/^clips\//, ''))}`
  if (item.kind === 'person') return personUrl(item.path.replace(/^people\//, ''))
  return hitUrl(item.space, item.path)
}

const HEADING_HASH = '#heading='

/** Where a link opens: the item, at the heading it names. */
export function linkUrl(
  item: Pick<LinkItem, 'space' | 'path' | 'kind'>,
  heading?: string | null,
): string {
  return `${itemUrl(item)}${heading ? headingUrl(heading) : ''}`
}

/** A heading on the page already open. */
export const headingUrl = (heading: string) => `${HEADING_HASH}${encodeURIComponent(heading)}`

/** The heading an address opens at, or null. */
export function headingFromHash(hash: string): string | null {
  if (!hash.startsWith(HEADING_HASH)) return null
  try {
    return decodeURIComponent(hash.slice(HEADING_HASH.length)) || null
  } catch {
    return null
  }
}

export function itemKindLabel(item: Pick<LinkItem, 'path' | 'kind'>): string {
  return item.kind === 'clip' ? 'Clip' : kindLabel(item.path)
}

/** The graph around one item (docs/PLAN-double-bracket-links.md, R24). */
export const graphUrl = (item: Pick<LinkItem, 'space' | 'path'>): string =>
  `/docs/graph?around=${encodeURIComponent(`${item.space}:${item.path}`)}`
