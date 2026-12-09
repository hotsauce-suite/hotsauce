import { SPACE_LAYOUT } from '@hotsauce/format'
import { parse as parseYaml, stringify } from 'yaml'
import { HotsauceError } from '../errors.js'
import type { Author, GitStore } from '../git/index.js'
import type { FileRow } from '../index/db.js'
import { attendeeEmail, strings } from './list.js'

/**
 * Folders in Meetings (docs/PLAN-meeting-folders.md): a folder is a directory `meetings/<name>/`
 * in one space, one level deep. Notes inside keep their `YYYY/MM/` path under it; an empty folder
 * holds a `.gitkeep`. The year directories are never folders.
 */

const ROOT = SPACE_LAYOUT.meetings
const YEAR = /^\d{4}$/
const KEEP = '.gitkeep'
export const FOLDER_NAME_MAX = 60
/** Where a space keeps the suggestions someone answered ✕ to. */
export const DISMISSED_PATH = `${SPACE_LAYOUT.meta}/meetings/folder-suggestions.yaml`

export interface MeetingFolder {
  space: string
  name: string
  /** Meeting notes in it. */
  count: number
}

export interface FolderSuggestion {
  space: string
  path: string
  folder: string
}

/** A trimmed folder name, or a 400 saying what's wrong with it. */
export function checkFolderName(raw: string): string {
  const name = raw.trim().replace(/\s+/g, ' ')
  if (name === '') throw new HotsauceError('bad_request', 'Give the folder a name')
  if (name.length > FOLDER_NAME_MAX) {
    throw new HotsauceError('bad_request', `Keep folder names to ${FOLDER_NAME_MAX} characters`)
  }
  if (YEAR.test(name)) {
    throw new HotsauceError('bad_request', 'A folder can’t be named like a year')
  }
  if (name.startsWith('.') || !/^[\p{L}\p{N} &'’(),.+_-]+$/u.test(name)) {
    throw new HotsauceError(
      'bad_request',
      "Use letters, numbers, spaces and & ' ( ) , . + _ - in folder names",
    )
  }
  return name
}

/** The folder a meeting note is in, or null when it is unfiled (or not under `meetings/`). */
export function folderOf(path: string): string | null {
  const parts = path.split('/')
  if (parts[0] !== ROOT || parts.length < 3) return null
  const first = parts[1] ?? ''
  return YEAR.test(first) || first.startsWith('.') ? null : first
}

/** Where a note goes when it is filed into `folder` (null: back to unfiled), keeping `YYYY/MM/`. */
export function filedPath(path: string, folder: string | null): string {
  if (!path.startsWith(`${ROOT}/`)) {
    throw new HotsauceError('bad_request', `${path} isn’t a meeting note`)
  }
  const current = folderOf(path)
  const rest = path.slice(ROOT.length + 1 + (current === null ? 0 : current.length + 1))
  return folder === null ? `${ROOT}/${rest}` : `${ROOT}/${folder}/${rest}`
}

/** Every folder of these spaces, empty ones too, with their meeting counts; by space then name. */
export async function listFolders(
  deps: { git: Pick<GitStore, 'listTree'>; index: { listFiles: (o: ListOpts) => FileRow[] } },
  spaces: string[],
): Promise<MeetingFolder[]> {
  const out: MeetingFolder[] = []
  for (const space of spaces) {
    const entries = await deps.git.listTree(space, ROOT).catch(() => [])
    const counts = new Map<string, number>()
    for (const file of deps.index.listFiles({ space, kind: 'meeting', prefix: `${ROOT}/` })) {
      if (file.frontmatter?.type !== 'meeting') continue
      const folder = folderOf(file.path)
      if (folder !== null) counts.set(folder, (counts.get(folder) ?? 0) + 1)
    }
    for (const entry of entries) {
      if (entry.type !== 'dir') continue
      const name = entry.path.slice(ROOT.length + 1)
      if (YEAR.test(name) || name.startsWith('.')) continue
      out.push({ space, name, count: counts.get(name) ?? 0 })
    }
  }
  return out.sort((a, b) => a.space.localeCompare(b.space) || a.name.localeCompare(b.name))
}

interface ListOpts {
  space: string
  kind?: FileRow['kind']
  prefix?: string
}

/** True when `meetings/<name>/` exists in the space. */
async function folderExists(git: Pick<GitStore, 'listTree'>, space: string, name: string) {
  const entries = await git.listTree(space, ROOT).catch(() => [])
  return entries.some((e) => e.type === 'dir' && e.path === `${ROOT}/${name}`)
}

export interface FolderDeps {
  git: Pick<GitStore, 'listTree' | 'listAll' | 'commit' | 'readFile'>
  index: { getFile: (space: string, path: string) => FileRow | null }
  /** Moves one file in one commit; a meeting note's transcript and links into it follow. */
  move: (space: string, from: string, to: string) => Promise<void>
  afterChange: (space: string) => Promise<void>
}

export async function createFolder(
  deps: Pick<FolderDeps, 'git' | 'afterChange'>,
  space: string,
  rawName: string,
  author: Author,
): Promise<MeetingFolder> {
  const name = checkFolderName(rawName)
  if (await folderExists(deps.git, space, name)) {
    throw new HotsauceError('conflict', `There’s already a folder called ${name}`)
  }
  await deps.git.commit(space, {
    changes: [{ path: `${ROOT}/${name}/${KEEP}`, content: '' }],
    author,
    message: `meetings: create folder "${name}"`,
  })
  await deps.afterChange(space)
  return { space, name, count: 0 }
}

/** Files a meeting into `folder` of its own space, or back out with null. The new path. */
export async function moveMeeting(
  deps: FolderDeps,
  input: { space: string; path: string; folder: string | null },
): Promise<{ path: string }> {
  const file = deps.index.getFile(input.space, input.path)
  if (!file || file.frontmatter?.type !== 'meeting') {
    throw new HotsauceError('not_found', `${input.path} isn’t a meeting note in ${input.space}`)
  }
  const folder = input.folder === null ? null : checkFolderName(input.folder)
  if (folder !== null && !(await folderExists(deps.git, input.space, folder))) {
    throw new HotsauceError('not_found', `There’s no folder called ${folder} here`)
  }
  const to = filedPath(input.path, folder)
  if (to === input.path) return { path: to }
  await deps.move(input.space, input.path, to)
  await deps.afterChange(input.space)
  return { path: to }
}

export async function renameFolder(
  deps: Pick<FolderDeps, 'git' | 'move' | 'afterChange'>,
  input: { space: string; name: string; to: string },
): Promise<MeetingFolder> {
  const from = checkFolderName(input.name)
  const to = checkFolderName(input.to)
  if (!(await folderExists(deps.git, input.space, from))) {
    throw new HotsauceError('not_found', `There’s no folder called ${from} here`)
  }
  if (from !== to) {
    if (
      from.toLowerCase() !== to.toLowerCase() &&
      (await folderExists(deps.git, input.space, to))
    ) {
      throw new HotsauceError('conflict', `There’s already a folder called ${to}`)
    }
    await deps.move(input.space, `${ROOT}/${from}`, `${ROOT}/${to}`)
    await deps.afterChange(input.space)
  }
  return { space: input.space, name: to, count: 0 }
}

/**
 * Puts every meeting in the folder back unfiled, one move each (its transcript follows), then
 * removes what's left: the `.gitkeep`, and any other file moved out the same way. Nothing is lost.
 */
export async function removeFolder(
  deps: FolderDeps,
  input: { space: string; name: string },
  author: Author,
): Promise<{ moved: number }> {
  const name = checkFolderName(input.name)
  const prefix = `${ROOT}/${name}/`
  const under = async () =>
    (await deps.git.listAll(input.space)).filter((e) => e.path.startsWith(prefix))
  const files = await under()
  if (files.length === 0) {
    throw new HotsauceError('not_found', `There’s no folder called ${name} here`)
  }
  let moved = 0
  for (const f of files) {
    if (deps.index.getFile(input.space, f.path)?.frontmatter?.type !== 'meeting') continue
    await deps.move(input.space, f.path, filedPath(f.path, null))
    moved++
  }
  // Transcripts went with their notes; anything else in it moves out on its own.
  const removals: Array<{ path: string; content: null }> = []
  for (const f of await under()) {
    if (f.path === `${prefix}${KEEP}`) removals.push({ path: f.path, content: null })
    else await deps.move(input.space, f.path, `${ROOT}/${f.path.slice(prefix.length)}`)
  }
  if (removals.length > 0) {
    await deps.git.commit(input.space, {
      changes: removals,
      author,
      message: `meetings: remove folder "${name}"`,
    })
  }
  await deps.afterChange(input.space)
  return { moved }
}

// ---- Suggestions -------------------------------------------------------------------------------

export interface SuggestNote {
  space: string
  path: string
  /** Frontmatter `id`, else the path: what a ✕ is kept against. */
  key: string
  attendees: string[]
  companies: string[]
  series: string | null
}

/** A meeting note from the index as the suggestion rule reads it, or null if it isn't one. */
export function suggestNote(file: FileRow): SuggestNote | null {
  const fm = file.frontmatter
  if (fm?.type !== 'meeting') return null
  return {
    space: file.space,
    path: file.path,
    key: typeof fm.id === 'string' && fm.id ? fm.id : file.path,
    attendees: strings(fm.attendees),
    companies: strings(fm.companies),
    series: typeof fm.calendar_series_id === 'string' ? fm.calendar_series_id : null,
  }
}

/** How many filed meetings must agree before a folder is suggested. */
export const MIN_MATCHES = 2

/**
 * Two meetings are alike when they are the same calendar series, share a company, or share at
 * least half of the people in the bigger one (the member reading left out, by email).
 */
export function alike(a: SuggestNote, b: SuggestNote, viewer: string): boolean {
  if (a.series && a.series === b.series) return true
  const companies = new Set(a.companies.map((c) => c.trim().toLowerCase()).filter(Boolean))
  if (b.companies.some((c) => companies.has(c.trim().toLowerCase()))) return true
  const me = viewer.trim().toLowerCase()
  const people = (n: SuggestNote) =>
    new Set(n.attendees.map(attendeeEmail).filter((e) => e !== '' && e !== me))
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

interface DismissedFile {
  dismissed: Array<{ meeting: string; folder: string }>
}

function parseDismissed(text: string): DismissedFile['dismissed'] {
  try {
    const data = parseYaml(text) as Partial<DismissedFile> | null
    return Array.isArray(data?.dismissed)
      ? data.dismissed.filter(
          (d): d is { meeting: string; folder: string } =>
            typeof d?.meeting === 'string' && typeof d?.folder === 'string',
        )
      : []
  } catch {
    return []
  }
}

/** The ✕ answers kept in these spaces, as `dismissKey`s. A missing file is none. */
export async function readDismissed(
  git: Pick<GitStore, 'readFile'>,
  spaces: string[],
): Promise<Set<string>> {
  const out = new Set<string>()
  for (const space of spaces) {
    const file = await git.readFile(space, DISMISSED_PATH).catch(() => null)
    if (!file) continue
    for (const d of parseDismissed(file.content)) out.add(dismissKey(space, d.meeting, d.folder))
  }
  return out
}

/** Keeps a ✕: that folder isn't suggested for that meeting again, for anyone in the space. */
export async function dismissSuggestion(
  deps: Pick<FolderDeps, 'git' | 'index' | 'afterChange'>,
  input: { space: string; path: string; folder: string },
  author: Author,
): Promise<void> {
  const file = deps.index.getFile(input.space, input.path)
  const note = file ? suggestNote(file) : null
  if (!note) {
    throw new HotsauceError('not_found', `${input.path} isn’t a meeting note in ${input.space}`)
  }
  const existing = await deps.git.readFile(input.space, DISMISSED_PATH).catch(() => null)
  const list = existing ? parseDismissed(existing.content) : []
  if (list.some((d) => d.meeting === note.key && d.folder === input.folder)) return
  list.push({ meeting: note.key, folder: input.folder })
  const content =
    '# Folder suggestions answered ✕ in Meetings (docs/PLAN-meeting-folders.md).\n' +
    stringify({ dismissed: list })
  await deps.git.commit(input.space, {
    changes: [{ path: DISMISSED_PATH, content }],
    author,
    message: `meetings: don't suggest "${input.folder}" for ${note.path}`,
  })
  await deps.afterChange(input.space)
}
