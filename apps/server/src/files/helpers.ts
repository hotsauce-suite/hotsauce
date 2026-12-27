import { readFile } from 'node:fs/promises'
import path from 'node:path'
import {
  cleanFolder,
  DELETE_AFTER,
  FileFrontmatter,
  fileStoreKey,
  newId,
  type PreviewKind,
  parseFrontmatter,
  previewKind,
  SPACE_LAYOUT,
} from '@hotsauce/format'
import { HotsauceError } from '../errors.js'
import type { HeadFileCache } from '../git/head-file-cache.js'
import type { Change, GitStore } from '../git/index.js'
import type { Index } from '../index/index.js'
import type { AudioStore } from '../meetings/audio/index.js'
import type { SpaceService } from '../spaces/index.js'
import type { Syncer } from '../sync/index.js'

export const MAX_FILE_BYTES = 2 * 1024 ** 3
/** Each upload chunk; under the API's 12 MB body limit. */
export const CHUNK_BYTES = 8 * 1024 * 1024
/** The biggest PDF that PDF tools open: the browser holds a few copies of it while it works. */
export const MAX_PDF_TOOL_BYTES = 300 * 1024 * 1024
export const MAX_CHUNKS = Math.ceil(MAX_FILE_BYTES / CHUNK_BYTES)
export const MAX_LIST = 5000
/** An upload nobody finished in this long was abandoned; its chunks are removed. */
export const ABANDONED_MS = 24 * 3_600_000
/** Free space the data volume keeps for git and SQLite: uploads stop below it. */
export const MIN_FREE_BYTES = 1024 ** 3
export const MAX_OPEN_UPLOADS = 20
export const URL_WINDOW_SECONDS = 3600
export const WRITE_ATTEMPTS = 3
export const FILE_ID = /^[0-9A-Z]{26}$/
/** The longest a file may ask to live before it deletes itself. */
export const MAX_DELETE_AFTER_DAYS = 365
export const EXPIRE_EVERY_MS = 3_600_000
/** The first pass waits a moment, so a server that starts with a wrong clock isn't trusted at once. */
export const FIRST_EXPIRE_MS = 60_000

export interface FileView {
  id: string
  space: string
  path: string
  name: string
  folder: string
  size: number
  mime: string
  sha256: string
  preview: PreviewKind
  createdAt: string
  createdBy: string
  updatedAt: string
  textStatus: FileFrontmatter['text']
  /** The share link's token while sharing is on. */
  shareToken: string | null
  /** When the server deletes the file by itself (ISO), or null for a file that stays. */
  deleteAfter: string | null
  blobOid: string
  /** Where the bytes are in the object store. */
  key: string
}

export interface FolderListing {
  space: string
  folder: string
  /** Direct subfolders of `folder`, as full paths. */
  folders: string[]
  files: FileView[]
}

export interface UploadMeta {
  id: string
  owner: string
  space: string
  folder: string
  name: string
  mime: string
  size: number
  createdAt: number
  deleteAfterDays?: number
}

export interface FilesDeps {
  git: GitStore
  index: Pick<Index, 'listFiles' | 'search' | 'listSpaces'>
  spaces: Pick<SpaceService, 'visibleSpaces' | 'canAccess'>
  syncer: Pick<Syncer, 'afterHeadChanged'>
  /** Where the bytes go; null means Files isn't available on this server. */
  store: AudioStore | null
  dataDir: string
  now?: () => Date
  freeBytes?: () => Promise<number>
  /** Told about each file the server deleted because its time was up (its link goes too). */
  onExpired?: (file: FileView) => void
  /** Keeps the saved folders file (folders.json) per indexed HEAD, so listing spawns no git. */
  cache?: HeadFileCache
}

/** Hotsauce Files' locally stored bytes: the path every signed request to them starts with. */
export const FILE_MEDIA_PREFIX = '/api/files/media/'

export interface LocalMedia {
  path: string
  size: number
  mime: string
  name: string
  inline: boolean
}

export async function readMeta(dir: string): Promise<UploadMeta | null> {
  try {
    return JSON.parse(await readFile(path.join(dir, 'meta.json'), 'utf8')) as UploadMeta
  } catch {
    return null
  }
}

export function chunkCount(size: number): number {
  return Math.max(1, Math.ceil(size / CHUNK_BYTES))
}

export function notShared(): HotsauceError {
  return new HotsauceError('not_found', 'This link has been turned off, or the file was deleted')
}

export function isoNow(d: Date): string {
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

export function isDue(deleteAfter: string | null, now: number): boolean {
  if (deleteAfter === null || !DELETE_AFTER.test(deleteAfter)) return false
  const at = Date.parse(deleteAfter)
  return Number.isFinite(at) && at <= now
}

export function foldersJson(folders: string[]): string {
  const unique = [...new Set(folders.map(cleanFolder).filter(Boolean))].sort()
  return `${JSON.stringify({ folders: unique }, null, 2)}\n`
}

export function nameIn(content: string): string | null {
  try {
    const fm = FileFrontmatter.safeParse(parseFrontmatter(content).data)
    return fm.success ? fm.data.title : null
  } catch {
    return null
  }
}

export function trashChanges(p: string, content: string, now: Date): Change[] {
  const day = now.toISOString().slice(0, 10)
  return [
    { path: p, content: null },
    { path: `${SPACE_LAYOUT.trash}/${day}-${newId().slice(-8)}/${p}`, content },
  ]
}

export function toView(
  space: string,
  p: string,
  blobOid: string,
  frontmatter: Record<string, unknown> | null,
): FileView | null {
  const parsed = FileFrontmatter.safeParse(frontmatter ?? {})
  if (!parsed.success) return null
  const fm = parsed.data
  const id = p.slice('files/'.length, -'.md'.length)
  if (fm.id !== id) return null
  return {
    id,
    space,
    path: p,
    name: fm.title,
    folder: fm.folder,
    size: fm.size,
    mime: fm.mime,
    sha256: fm.sha256,
    preview: previewKind(fm.mime),
    createdAt: fm.created,
    createdBy: fm.created_by,
    updatedAt: fm.updated ?? fm.created,
    textStatus: fm.text,
    shareToken: fm.share ?? null,
    deleteAfter: fm.delete_after ?? null,
    blobOid,
    // Always from the id: a pointer's own `key` is never trusted to name what it reads.
    key: fileStoreKey(fm.id),
  }
}
