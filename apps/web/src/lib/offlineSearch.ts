// Search while offline: through what the device kept (docs/PLAN-offline.md, B9).
//
// Looks through the doc and meeting-note files kept on the device, and the tasks, notes and
// links in kept lists, for every word searched. Answers in the server's SearchResult shape so
// the search box shows it the same way, labelled "Searching what's on this device".

import type { SearchResult } from '../api/types'
import { type CopyRecord, copiesFor } from './deviceCopy'
import { displayName } from './paths'

interface Searchable {
  space: string
  path: string
  title: string
  text: string
}

const START = '\u0002'
const END = '\u0003'

function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

/** A kept task, note or link (any object with a space and a path), as searchable text. */
function item(value: unknown): Searchable | null {
  if (typeof value !== 'object' || value === null) return null
  const o = value as Record<string, unknown>
  const space = str(o.space)
  const path = str(o.path)
  if (!space || !path) return null
  const title = str(o.title) || str(o.name) || displayName(path)
  const text = [o.text, o.body, o.notes, o.description, o.url, o.excerpt]
    .map(str)
    .filter(Boolean)
    .join('\n')
  return { space, path, title, text }
}

/** Everything searchable in one kept answer. */
export function searchablesOf(record: CopyRecord): Searchable[] {
  const [path, qs = ''] = record.address.split('?')
  const file = /^\/api\/spaces\/([^/]+)\/file$/.exec(path ?? '')
  if (file) {
    const at = new URLSearchParams(qs).get('path') ?? ''
    const content = str((record.body as { content?: unknown } | null)?.content)
    if (!at || !/\.md$/i.test(at)) return []
    const heading = /^#\s+(.+)$/m.exec(content)?.[1]?.trim()
    return [
      {
        space: decodeURIComponent(file[1] ?? ''),
        path: at,
        title: heading || displayName(at),
        text: content,
      },
    ]
  }
  const body = record.body
  const out: Searchable[] = []
  const lists = Array.isArray(body)
    ? body
    : typeof body === 'object' && body !== null
      ? (['tasks', 'notes', 'links'] as const).flatMap((k) => {
          const list = (body as Record<string, unknown>)[k]
          return Array.isArray(list) ? list : []
        })
      : []
  for (const v of lists) {
    const one = item(v)
    if (one) out.push(one)
  }
  if (lists.length === 0) {
    const one = item(body)
    if (one) out.push(one)
  }
  return out
}

function snippet(text: string, words: string[]): string {
  const lower = text.toLowerCase()
  let at = -1
  for (const w of words) {
    const i = lower.indexOf(w)
    if (i >= 0 && (at < 0 || i < at)) at = i
  }
  if (at < 0) return text.slice(0, 160)
  const from = Math.max(0, at - 60)
  let piece = text.slice(from, from + 180).replace(/\s+/g, ' ')
  for (const w of words) {
    const re = new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')
    piece = piece.replace(re, (m) => `${START}${m}${END}`)
  }
  return (from > 0 ? '…' : '') + piece
}

/** Every kept thing with all the words in `q`, title matches first. */
export function searchKept(
  records: CopyRecord[],
  q: string,
  spaces: readonly string[],
): SearchResult[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  const allowed = new Set(spaces)
  const best = new Map<string, SearchResult>()
  for (const record of records) {
    for (const s of searchablesOf(record)) {
      if (allowed.size > 0 && !allowed.has(s.space)) continue
      const title = s.title.toLowerCase()
      const all = `${title}\n${s.text.toLowerCase()}`
      if (!words.every((w) => all.includes(w))) continue
      const score = words.filter((w) => title.includes(w)).length * 10 + 1
      const key = `${s.space}\n${s.path}`
      const prev = best.get(key)
      // The fuller copy (a file read beats a list row) wins for the snippet.
      if (prev && prev.score >= score && prev.snippet.length >= s.text.length) continue
      best.set(key, {
        space: s.space,
        path: s.path,
        title: s.title,
        snippet: snippet(s.text || s.title, words),
        score,
        match: 'words',
      })
    }
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, 50)
}

/** Search the device copy for `who`. */
export async function searchOnDevice(
  who: string | null,
  q: string,
  spaces: readonly string[],
): Promise<SearchResult[]> {
  if (!who) return []
  return searchKept(await copiesFor(who), q, spaces)
}
