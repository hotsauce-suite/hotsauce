import {
  checkFolderName as check,
  dismissKey,
  filedPath as filed,
  folderOf,
  SPACE_LAYOUT,
  suggestNote,
} from '@hotsauce/format'
import { parse as parseYaml, stringify } from 'yaml'
import { HotsauceError } from '../errors.js'
import type { HeadFileCache } from '../git/head-file-cache.js'
import type { Author, GitStore } from '../git/index.js'
import type { FileRow } from '../index/db.js'

/**
 * Folders in Meetings (docs/PLAN-meeting-folders.md). The layout and the suggestion rule are in
 * `@hotsauce/format` (meetingFolders.ts), shared with the web app's demo; this is the Git side.
 */

const ROOT = SPACE_LAYOUT.meetings
const YEAR = /^\d{4}$/
const KEEP = '.gitkeep'
/** A tidied folder name, or a 400 saying what's wrong with it. */
export function checkFolderName(raw: string): string {
  const result = check(raw)
  if ('problem' in result) throw new HotsauceError('bad_request', result.problem)
  return result.name
}

/** Where a note goes when filed into `folder` (null: unfiled); a 400 outside `meetings/`. */
export function filedPath(path: string, folder: string | null): string {
  const to = filed(path, folder)
  if (to === null) throw new HotsauceError('bad_request', `${path} isn’t a meeting note`)
  return to
}

/** Where a space keeps the suggestions someone answered ✕ to. */
export const DISMISSED_PATH = `${SPACE_LAYOUT.meta}/meetings/folder-suggestions.yaml`

export interface MeetingFolder {
  space: string
  name: string
  /** Meeting notes in it. */
  count: number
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

/** The folders of a space, as listed: `meetings/<name>/`, minus years and dot-directories. */
async function folderNames(git: Pick<GitStore, 'listTree'>, space: string): Promise<string[]> {
  const entries = await git.listTree(space, ROOT).catch(() => [])
  return entries
    .filter((e) => e.type === 'dir')
    .map((e) => e.path.slice(ROOT.length + 1))
    .filter((name) => !YEAR.test(name) && !name.startsWith('.'))
}

/** True when a folder with this name, in any letter case, exists: Macs can't hold both. */
async function folderTaken(git: Pick<GitStore, 'listTree'>, space: string, name: string) {
  const lower = name.toLowerCase()
  return (await folderNames(git, space)).some((n) => n.toLowerCase() === lower)
}

/**
 * An existing folder by its exact name. Folders made before this feature, or through Docs, may
 * have names the new-name rules refuse; they can still be filed into, renamed and removed.
 */
async function existingFolder(
  git: Pick<GitStore, 'listTree'>,
  space: string,
  raw: string,
): Promise<string> {
  const name = raw.trim()
  if (!(await folderNames(git, space)).includes(name)) {
    throw new HotsauceError('not_found', `There’s no folder called ${name} here`)
  }
  return name
}

export interface FolderDeps {
  git: Pick<GitStore, 'listTree' | 'listAll' | 'commit' | 'readFile'>
  index: { getFile: (space: string, path: string) => FileRow | null }
  /** Moves one file in one commit; a meeting note's transcript and links into it follow. */
  move: (space: string, from: string, to: string) => Promise<void>
  afterChange: (space: string) => Promise<void>
  /** True while a finished meeting's transcript is still being cleaned up or enhanced. */
  busy?: (meetingId: string) => boolean
}

export async function createFolder(
  deps: Pick<FolderDeps, 'git' | 'afterChange'>,
  space: string,
  rawName: string,
  author: Author,
): Promise<MeetingFolder> {
  const name = checkFolderName(rawName)
  if (await folderTaken(deps.git, space, name)) {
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
  const id = file.frontmatter?.id
  if (typeof id === 'string' && deps.busy?.(id)) {
    throw new HotsauceError(
      'conflict',
      'This meeting is still being tidied up. Try again in a minute.',
    )
  }
  const folder =
    input.folder === null ? null : await existingFolder(deps.git, input.space, input.folder)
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
  const from = await existingFolder(deps.git, input.space, input.name)
  const to = checkFolderName(input.to)
  if (from !== to) {
    if (from.toLowerCase() !== to.toLowerCase() && (await folderTaken(deps.git, input.space, to))) {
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
  const name = await existingFolder(deps.git, input.space, input.name)
  const prefix = `${ROOT}/${name}/`
  const under = async () =>
    (await deps.git.listAll(input.space)).filter((e) => e.path.startsWith(prefix))
  const files = await under()
  // Refuse up front rather than stop half way: nothing may land on a note already there.
  const taken = new Set((await deps.git.listAll(input.space)).map((e) => e.path))
  for (const f of files) {
    const to = `${ROOT}/${f.path.slice(prefix.length)}`
    if (f.path !== `${prefix}${KEEP}` && taken.has(to)) {
      throw new HotsauceError('conflict', `${to} is already there; move it first`)
    }
  }
  let moved = 0
  try {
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
  } finally {
    // Reindex whatever moved, even if a later move failed.
    await deps.afterChange(input.space)
  }
  return { moved }
}

// ---- Suggestions ✕ ----------------------------------------------------------------------------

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

/** The kept-✕ file, or null when there is none yet. Any other read failure is thrown. */
async function readKept(git: Pick<GitStore, 'readFile'>, space: string) {
  try {
    return await git.readFile(space, DISMISSED_PATH)
  } catch (err) {
    if (err instanceof HotsauceError && err.code === 'not_found') return null
    throw err
  }
}

/**
 * The ✕ answers kept in these spaces, as `dismissKey`s. A missing file is none. A space whose file
 * couldn't be read is in `unreadable`: suggest nothing there rather than bring ✕'d ones back.
 * With `cache`, a file already read at the space's indexed HEAD spawns no git.
 */
export async function readDismissed(
  git: Pick<GitStore, 'readFile'>,
  spaces: string[],
  cache?: HeadFileCache,
): Promise<{ keys: Set<string>; unreadable: Set<string> }> {
  const keys = new Set<string>()
  const unreadable = new Set<string>()
  for (const space of spaces) {
    let content: string | null
    try {
      // Not found is none (the cache keeps it as null); any other failure leaves the space alone.
      content = cache
        ? await cache.readFile(git, space, DISMISSED_PATH)
        : (await git.readFile(space, DISMISSED_PATH)).content
    } catch (err) {
      if (!(err instanceof HotsauceError && err.code === 'not_found')) unreadable.add(space)
      continue
    }
    if (content === null) continue
    for (const d of parseDismissed(content)) keys.add(dismissKey(space, d.meeting, d.folder))
  }
  return { keys, unreadable }
}

/** Keeps a ✕: that folder isn't suggested for that meeting again, for anyone in the space. */
export async function dismissSuggestion(
  deps: Pick<FolderDeps, 'git' | 'index' | 'afterChange'> & { cache?: HeadFileCache },
  input: { space: string; path: string; folder: string },
  author: Author,
): Promise<void> {
  const file = deps.index.getFile(input.space, input.path)
  const note = file ? suggestNote(file.space, file.path, file.frontmatter) : null
  if (!note) {
    throw new HotsauceError('not_found', `${input.path} isn’t a meeting note in ${input.space}`)
  }
  const folder = input.folder.trim().replace(/\s+/g, ' ')
  // Two ✕ in quick succession both read the same list: the commit is guarded on the file being
  // unchanged, and the loser reads again and retries, so neither answer is dropped.
  for (let attempt = 0; ; attempt++) {
    const existing = await readKept(deps.git, input.space)
    const list = existing ? parseDismissed(existing.content) : []
    if (list.some((d) => d.meeting === note.key && d.folder === folder)) return
    list.push({ meeting: note.key, folder })
    const content =
      '# Folder suggestions answered ✕ in Meetings (docs/PLAN-meeting-folders.md).\n' +
      stringify({ dismissed: list })
    try {
      await deps.git.commit(input.space, {
        changes: [{ path: DISMISSED_PATH, content }],
        author,
        message: `meetings: don't suggest "${folder}" for ${note.path}`,
        unchanged: { path: DISMISSED_PATH, blobOid: existing?.blobOid ?? null },
      })
      deps.cache?.clear(input.space, DISMISSED_PATH)
      break
    } catch (err) {
      if (attempt < 4 && err instanceof HotsauceError && err.code === 'conflict') continue
      throw err
    }
  }
  await deps.afterChange(input.space)
}
