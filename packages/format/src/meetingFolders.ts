import { SPACE_LAYOUT } from './space.js'

/**
 * Folders in Meetings (docs/PLAN-meeting-folders.md): a folder is a directory `meetings/<name>/`
 * in one space, one level deep. Notes inside keep their `YYYY/MM/` path under it; an empty folder
 * holds a `.gitkeep`. The year directories are never folders.
 */

const ROOT = SPACE_LAYOUT.meetings
const YEAR = /^\d{4}$/
export const FOLDER_NAME_MAX = 60

/** Mail providers whose domain says nothing about where someone works. */
export const PERSONAL_MAIL_DOMAINS: ReadonlySet<string> = new Set([
  'aol.com',
  'fastmail.com',
  'gmail.com',
  'gmx.com',
  'gmx.de',
  'googlemail.com',
  'hey.com',
  'hotmail.com',
  'hotmail.co.uk',
  'icloud.com',
  'live.com',
  'mac.com',
  'me.com',
  'msn.com',
  'outlook.com',
  'pm.me',
  'proton.me',
  'protonmail.com',
  'qq.com',
  'yahoo.com',
  'yahoo.co.uk',
  'yandex.com',
  'zoho.com',
])

/** A folder name tidied (trimmed, single spaces), or what's wrong with it. */
export function checkFolderName(raw: string): { name: string } | { problem: string } {
  const name = raw.trim().replace(/\s+/g, ' ')
  if (name === '') return { problem: 'Give the folder a name' }
  if (name.length > FOLDER_NAME_MAX) {
    return { problem: `Keep folder names to ${FOLDER_NAME_MAX} characters` }
  }
  if (YEAR.test(name)) return { problem: 'A folder can’t be named like a year' }
  if (name.toLowerCase() === 'meetings') return { problem: 'Pick a name other than Meetings' }
  if (name.startsWith('.') || !/^[\p{L}\p{N} &'’(),.+_-]+$/u.test(name)) {
    return { problem: "Use letters, numbers, spaces and & ' ( ) , . + _ - in folder names" }
  }
  return { name }
}

/** The folder a meeting note is in, or null when it is unfiled (or not under `meetings/`). */
export function folderOf(path: string): string | null {
  const parts = path.split('/')
  if (parts[0] !== ROOT || parts.length < 3) return null
  const first = parts[1] ?? ''
  return YEAR.test(first) || first.startsWith('.') ? null : first
}

/**
 * Where a note goes when filed into `folder` (null: back to unfiled), keeping `YYYY/MM/`; null
 * for a path outside `meetings/`.
 */
export function filedPath(path: string, folder: string | null): string | null {
  if (!path.startsWith(`${ROOT}/`)) return null
  const current = folderOf(path)
  const rest = path.slice(ROOT.length + 1 + (current === null ? 0 : current.length + 1))
  return folder === null ? `${ROOT}/${rest}` : `${ROOT}/${folder}/${rest}`
}

export interface FolderSuggestion {
  space: string
  path: string
  folder: string
}

export interface SuggestNote {
  space: string
  path: string
  /** Frontmatter `id`, else the path: what a ✕ is kept against. */
  key: string
  attendees: string[]
  companies: string[]
  series: string | null
}

/** A meeting note's frontmatter as the suggestion rule reads it, or null if it isn't one. */
export function suggestNote(
  space: string,
  path: string,
  fm: Record<string, unknown> | null | undefined,
): SuggestNote | null {
  if (fm?.type !== 'meeting') return null
  const list = (v: unknown) =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  return {
    space,
    path,
    key: typeof fm.id === 'string' && fm.id ? fm.id : path,
    attendees: list(fm.attendees),
    companies: list(fm.companies),
    series: typeof fm.calendar_series_id === 'string' ? fm.calendar_series_id : null,
  }
}

/** The email of an attendee written `Name <email>` or bare, lowercased. */
function emailOf(attendee: string): string {
  const bracketed = /<([^<>]*)>\s*$/.exec(attendee)
  return (bracketed?.[1] ?? attendee).trim().toLowerCase()
}

/** How many filed meetings must agree before a folder is suggested. */
export const MIN_MATCHES = 2

/**
 * Two meetings are alike when they are the same calendar series, share a company, or share at
 * least half of the people in the bigger one (the member reading left out, by email).
 */
export function alike(a: SuggestNote, b: SuggestNote, viewer: string): boolean {
  if (a.series && a.series === b.series) return true
  // gmail.com and the like say nothing about who someone works for.
  const work = (n: SuggestNote) =>
    n.companies
      .map((c) => c.trim().toLowerCase())
      .filter((c) => c !== '' && !PERSONAL_MAIL_DOMAINS.has(c))
  const companies = new Set(work(a))
  if (work(b).some((c) => companies.has(c))) return true
  const me = viewer.trim().toLowerCase()
  const people = (n: SuggestNote) =>
    new Set(n.attendees.map(emailOf).filter((e) => e !== '' && e !== me))
  const pa = people(a)
  const pb = people(b)
  if (pa.size === 0 || pb.size === 0) return false
  let shared = 0
  for (const e of pa) if (pb.has(e)) shared++
  return shared > 0 && shared * 2 >= Math.max(pa.size, pb.size)
}

/**
 * For each unfiled meeting: the folder of its own space that at least MIN_MATCHES alike filed
 * meetings went to, and more than any other folder (a tie suggests nothing), unless that folder
 * was dismissed for that meeting (`dismissed` holds `space\tkey\tfolder`).
 */
export function suggestFolders(
  notes: SuggestNote[],
  viewer: string,
  dismissed: ReadonlySet<string>,
): FolderSuggestion[] {
  const out: FolderSuggestion[] = []
  const bySpace = new Map<string, SuggestNote[]>()
  for (const n of notes) bySpace.set(n.space, [...(bySpace.get(n.space) ?? []), n])
  for (const [space, list] of bySpace) {
    const filed = list
      .map((n) => ({ n, folder: folderOf(n.path) }))
      .filter((f): f is { n: SuggestNote; folder: string } => f.folder !== null)
    if (filed.length === 0) continue
    for (const note of list) {
      if (folderOf(note.path) !== null) continue
      const votes = new Map<string, number>()
      for (const f of filed) {
        if (alike(note, f.n, viewer)) votes.set(f.folder, (votes.get(f.folder) ?? 0) + 1)
      }
      const ranked = [...votes].sort((x, y) => y[1] - x[1])
      const [best, second] = ranked
      if (!best || best[1] < MIN_MATCHES || (second && second[1] === best[1])) continue
      if (dismissed.has(dismissKey(space, note.key, best[0]))) continue
      out.push({ space, path: note.path, folder: best[0] })
    }
  }
  return out
}

export function dismissKey(space: string, key: string, folder: string): string {
  return `${space}\t${key}\t${folder}`
}
