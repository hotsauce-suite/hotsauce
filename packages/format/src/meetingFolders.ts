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
  const companies = workCompanies(a)
  for (const c of workCompanies(b)) if (companies.has(c)) return true
  const me = viewer.trim().toLowerCase()
  return peopleAlike(peopleOf(a, me), peopleOf(b, me))
}

/** A meeting's companies, tidied, without gmail.com and the like (they say nothing about work). */
function workCompanies(n: SuggestNote): Set<string> {
  const out = new Set<string>()
  for (const raw of n.companies) {
    const c = raw.trim().toLowerCase()
    if (c !== '' && !PERSONAL_MAIL_DOMAINS.has(c)) out.add(c)
  }
  return out
}

/** A meeting's people by email, without the member reading (`me`, already lowercased). */
function peopleOf(n: SuggestNote, me: string): Set<string> {
  const out = new Set<string>()
  for (const a of n.attendees) {
    const e = emailOf(a)
    if (e !== '' && e !== me) out.add(e)
  }
  return out
}

function peopleAlike(pa: ReadonlySet<string>, pb: ReadonlySet<string>): boolean {
  if (pa.size === 0 || pb.size === 0) return false
  let shared = 0
  for (const e of pa) if (pb.has(e)) shared++
  return sharesHalf(shared, pa.size, pb.size)
}

function sharesHalf(shared: number, a: number, b: number): boolean {
  return shared > 0 && shared * 2 >= Math.max(a, b)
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
  // Each note is parsed once, and an unfiled meeting finds the filed ones it is alike through
  // lookups by series, company and person instead of being compared with every filed meeting.
  const me = viewer.trim().toLowerCase()
  const out: FolderSuggestion[] = []
  const bySpace = new Map<string, SuggestNote[]>()
  for (const n of notes) {
    const list = bySpace.get(n.space)
    if (list) list.push(n)
    else bySpace.set(n.space, [n])
  }
  for (const [space, list] of bySpace) {
    const filedFolder: string[] = []
    const filedPeople: number[] = []
    const bySeries = new Map<string, number[]>()
    const byCompany = new Map<string, number[]>()
    const byPerson = new Map<string, number[]>()
    const index = (map: Map<string, number[]>, key: string, i: number) => {
      const at = map.get(key)
      if (at) at.push(i)
      else map.set(key, [i])
    }
    const unfiled: SuggestNote[] = []
    for (const n of list) {
      const folder = folderOf(n.path)
      if (folder === null) {
        unfiled.push(n)
        continue
      }
      const i = filedFolder.length
      filedFolder.push(folder)
      const people = peopleOf(n, me)
      filedPeople.push(people.size)
      if (n.series) index(bySeries, n.series, i)
      for (const c of workCompanies(n)) index(byCompany, c, i)
      for (const e of people) index(byPerson, e, i)
    }
    if (filedFolder.length === 0) continue
    // Per filed meeting, for the unfiled one being looked at: whether it already voted
    // (`voted[i] === round`) and how many people the two share (valid when `seen[i] === round`).
    const voted = new Int32Array(filedFolder.length)
    const seen = new Int32Array(filedFolder.length)
    const shared = new Int32Array(filedFolder.length)
    let round = 0
    for (const note of unfiled) {
      round++
      const votes = new Map<string, number>()
      const vote = (i: number) => {
        if (voted[i] === round) return
        voted[i] = round
        const folder = filedFolder[i] as string
        votes.set(folder, (votes.get(folder) ?? 0) + 1)
      }
      if (note.series) for (const i of bySeries.get(note.series) ?? []) vote(i)
      for (const c of workCompanies(note)) for (const i of byCompany.get(c) ?? []) vote(i)
      const people = peopleOf(note, me)
      const touched: number[] = []
      for (const e of people) {
        for (const i of byPerson.get(e) ?? []) {
          if (seen[i] !== round) {
            seen[i] = round
            shared[i] = 0
            touched.push(i)
          }
          shared[i] = (shared[i] as number) + 1
        }
      }
      for (const i of touched) {
        if (sharesHalf(shared[i] as number, people.size, filedPeople[i] as number)) vote(i)
      }
      // The folder with the most votes, unless another folder has as many.
      let best: string | null = null
      let bestVotes = 0
      let tied = false
      for (const [folder, count] of votes) {
        if (count > bestVotes) {
          best = folder
          bestVotes = count
          tied = false
        } else if (count === bestVotes) {
          tied = true
        }
      }
      if (best === null || bestVotes < MIN_MATCHES || tied) continue
      if (dismissed.has(dismissKey(space, note.key, best))) continue
      out.push({ space, path: note.path, folder: best })
    }
  }
  return out
}

export function dismissKey(space: string, key: string, folder: string): string {
  return `${space}\t${key}\t${folder}`
}
