// The All apps panel and the phone's Apps sheet sort every app into four groups by what it's for
// (docs/PLAN-app-groups.md), each with its own icon colour, and filter them as the member types.

import { entryId, type RailEntry } from './pins'

export type GroupTone = 'day' | 'make' | 'talk' | 'organize'

export interface AppGroup {
  id: GroupTone
  /** The heading above the group. */
  name: string
  /** App and link ids, in the order they show. */
  ids: readonly string[]
}

export const APP_GROUPS: readonly AppGroup[] = [
  { id: 'day', name: 'Your day', ids: ['today', 'for-you', 'briefcast'] },
  { id: 'make', name: 'Make', ids: ['docs', 'notes', 'tables', 'boards', 'forms'] },
  {
    id: 'talk',
    name: 'Talk and record',
    ids: ['meetings', 'chat', 'checkins', 'clips', 'dictate'],
  },
  { id: 'organize', name: 'Organize', ids: ['tasks', 'people', 'files', 'links', 'sign', 'send'] },
]

/** The colour of a group's icons, as a CSS variable from tokens.css. */
export function toneColor(tone: GroupTone): string {
  return `var(--tone-${tone})`
}

/** The group an id belongs to; one missing from every list falls into the last group. */
export function groupOf(id: string): AppGroup {
  return APP_GROUPS.find((group) => group.ids.includes(id)) ?? (APP_GROUPS.at(-1) as AppGroup)
}

function words(entry: RailEntry): string[] {
  const text =
    entry.kind === 'app'
      ? `${entry.app.name} ${entry.app.label}`
      : `${entry.link.name} ${entry.link.label}`
  return text.toLowerCase().split(/[\s-]+/)
}

/** True when a word of the entry's name or label starts with `query` (case ignored). */
export function matchesQuery(entry: RailEntry, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  const name = (entry.kind === 'app' ? entry.app.name : entry.link.name).toLowerCase()
  return name.startsWith(q) || words(entry).some((word) => word.startsWith(q))
}

/** The entries sorted into groups (group order, then each group's own order), empty groups left out. */
export function groupEntries(
  entries: readonly RailEntry[],
  query = '',
): { group: AppGroup; entries: RailEntry[] }[] {
  const shown = entries.filter((entry) => matchesQuery(entry, query))
  return APP_GROUPS.map((group) => {
    const mine = shown.filter((entry) => groupOf(entryId(entry)).id === group.id)
    const rank = (entry: RailEntry) => {
      const at = group.ids.indexOf(entryId(entry))
      return at === -1 ? group.ids.length : at
    }
    return { group, entries: [...mine].sort((a, b) => rank(a) - rank(b)) }
  }).filter((row) => row.entries.length > 0)
}
