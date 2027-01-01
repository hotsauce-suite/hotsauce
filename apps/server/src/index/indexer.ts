import { HotsauceError } from '../errors.js'
import { normalizeRepoPath } from '../git/validate.js'
import type { Index, IndexFile } from './db.js'
import { isIndexable } from './extract.js'

// Structural slice of GitStore (ARCHITECTURE §3.2), copied exactly so the real class satisfies it.
// Replace with an import from ../git once that module lands.
export interface Entry {
  path: string
  type: 'file' | 'dir'
  size?: number
  oid?: string
}

/** One path from `GitStore.changedFiles`: its status letter, and its mode and blob oid after. */
export interface ChangedFile {
  path: string
  kind: string
  mode: string
  oid: string
}

export interface GitReader {
  listAll(space: string): Promise<Entry[]>
  readFile(space: string, path: string, ref?: string): Promise<{ content: string; blobOid: string }>
  readBlobsBatch?(space: string, oids: readonly string[]): Promise<Map<string, string>>
  headOid(space: string): Promise<string>
}

// Bounds concurrent `git` processes during a full walk.
const READ_CONCURRENCY = 8
// From this many changed paths, one `ls-tree` of the whole space plus batched reads beat two `git`
// processes a path. An ordinary save changes a handful of paths, which stay on single reads.
const BATCH_FROM = 20
// Files per `git cat-file --batch`, so a big change never holds every blob in memory at once.
const BATCH_READ_SIZE = 500
// Modes `readFile` reads: regular files, executable or not.
const REGULAR_FILE_MODES = new Set(['100644', '100755'])
// Gone (deleted), a symlink, or a submodule: what `readFile` calls not_found.
const NOT_A_FILE_MODES = new Set(['000000', '120000', '160000'])
const BLOB_OID = /^[0-9a-f]{40}([0-9a-f]{24})?$/

export class Indexer {
  readonly #git: GitReader
  readonly #index: Index

  constructor(git: GitReader, index: Index) {
    this.#git = git
    this.#index = index
  }

  /** Rebuilds the space's index from the working tree. A space with no commits indexes as empty. */
  async full(space: string): Promise<void> {
    // Read HEAD first so the recorded sync point is never ahead of what was indexed.
    let head: string
    try {
      head = await this.#git.headOid(space)
    } catch (err) {
      if (!(err instanceof HotsauceError && err.code === 'not_found')) throw err
      this.#index.reindexSpace(space, [])
      return
    }
    const entries = (await this.#git.listAll(space)).filter(
      (e) => e.type === 'file' && isIndexable(e.path),
    )
    if (entries.length === 0) {
      this.#index.reindexSpace(space, [])
      this.#index.setSyncState(space, head)
      return
    }
    const existing = this.#index.listSpacePaths(space)
    const mtime = existing.length === 0 ? '1970-01-01T00:00:00.000Z' : new Date().toISOString()
    const keep = new Set<string>()
    const readBlobsBatch = this.#git.readBlobsBatch?.bind(this.#git)
    for (let i = 0; i < entries.length; i += BATCH_READ_SIZE) {
      const chunk = entries.slice(i, i + BATCH_READ_SIZE)
      let chunkFound: IndexFile[]
      if (readBlobsBatch && chunk.every((e) => typeof e.oid === 'string')) {
        const blobs = await readBlobsBatch(
          space,
          chunk.map((e) => e.oid as string),
        ).catch(() => new Map<string, string>())
        chunkFound = []
        const fallback: string[] = []
        for (const e of chunk) {
          const oid = e.oid as string
          const content = blobs.get(oid)
          if (content !== undefined) chunkFound.push({ path: e.path, content, blobOid: oid })
          else fallback.push(e.path)
        }
        if (fallback.length > 0) {
          chunkFound.push(...(await this.#readMany(space, fallback)).found)
        }
      } else {
        chunkFound = (
          await this.#readMany(
            space,
            chunk.map((e) => e.path),
          )
        ).found
      }
      for (const file of chunkFound) keep.add(file.path)
      if (chunkFound.length > 0) {
        this.#index.upsertFiles(space, chunkFound, { mtime })
      }
      if (i + BATCH_READ_SIZE < entries.length) {
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
    }
    const stale = existing.filter((p) => !keep.has(p))
    if (stale.length > 0) {
      this.#index.removeFiles(space, stale)
    }
    this.#index.setSyncState(space, head)
  }

  /**
   * Re-reads the given changed paths: upserts the ones that exist, removes the ones that don't.
   * `head` is HEAD as the syncer just read it under its lock, so it isn't read again; without
   * it, HEAD is read here.
   */
  async incremental(space: string, paths: string[], head?: string): Promise<void> {
    head ??= await this.#git.headOid(space)
    const wanted = [...new Set(paths)].filter(isIndexable)
    const { found, missing } =
      wanted.length >= BATCH_FROM && this.#git.readBlobsBatch
        ? await this.#readBatched(space, wanted, this.#git.readBlobsBatch.bind(this.#git))
        : await this.#readMany(space, wanted)
    this.#index.upsertFiles(space, found)
    this.#index.removeFiles(space, missing)
    this.#index.setSyncState(space, head)
  }

  /**
   * `incremental` for the changes a diff to `head` listed: the diff already says what each path is
   * at `head`, so regular files are read in one `git cat-file --batch` (per 500), and deleted
   * paths, symlinks and submodules are removed, as `readFile` would answer not_found for them.
   * Anything else, or anything the batch misses or that makes it throw, is read on its own at
   * `head`.
   */
  async incrementalChanges(
    space: string,
    changes: readonly ChangedFile[],
    head: string,
  ): Promise<void> {
    const byPath = new Map<string, ChangedFile>()
    for (const change of changes) if (isIndexable(change.path)) byPath.set(change.path, change)
    const readBlobsBatch = this.#git.readBlobsBatch?.bind(this.#git)
    const missing: string[] = []
    const batched: Array<[path: string, oid: string]> = []
    const fallback: string[] = []
    for (const [path, { mode, oid }] of byPath) {
      // A path `readFile` would refuse is still read by it, so it fails the same way.
      if (!isNormalizedPath(path)) fallback.push(path)
      else if (NOT_A_FILE_MODES.has(mode)) missing.push(path)
      else if (readBlobsBatch && REGULAR_FILE_MODES.has(mode) && BLOB_OID.test(oid))
        batched.push([path, oid])
      else fallback.push(path)
    }
    const found: IndexFile[] = []
    for (let i = 0; i < batched.length && readBlobsBatch; i += BATCH_READ_SIZE) {
      const chunk = batched.slice(i, i + BATCH_READ_SIZE)
      const blobs = await readBlobsBatch(
        space,
        chunk.map(([, oid]) => oid),
      ).catch(() => new Map<string, string>())
      for (const [path, oid] of chunk) {
        const content = blobs.get(oid)
        if (content !== undefined) found.push({ path, content, blobOid: oid })
        else fallback.push(path)
      }
    }
    const rest = await this.#readMany(space, fallback, head)
    this.#index.upsertFiles(space, [...found, ...rest.found])
    this.#index.removeFiles(space, [...missing, ...rest.missing])
    this.#index.setSyncState(space, head)
  }

  /** `#readMany` for many paths: their oids from one listing, their text in a few batched reads. */
  async #readBatched(
    space: string,
    paths: string[],
    readBlobsBatch: NonNullable<GitReader['readBlobsBatch']>,
  ): Promise<{ found: IndexFile[]; missing: string[] }> {
    const wanted = new Set(paths)
    const listed = new Map<string, string | undefined>()
    for (const e of await this.#git.listAll(space)) {
      if (e.type === 'file' && wanted.has(e.path)) listed.set(e.path, e.oid)
    }
    const found: IndexFile[] = []
    // Not listed at HEAD (deleted, or a symlink): what `readFile` calls not_found.
    const missing = paths.filter((path) => !listed.has(path))
    const fallback: string[] = []
    const present = [...listed]
    for (let i = 0; i < present.length; i += BATCH_READ_SIZE) {
      const chunk = present.slice(i, i + BATCH_READ_SIZE)
      // A batch too big for one read falls back to reading each file on its own, as before.
      const blobs = await readBlobsBatch(
        space,
        chunk.flatMap(([, oid]) => (oid ? [oid] : [])),
      ).catch(() => new Map<string, string>())
      for (const [path, oid] of chunk) {
        const content = oid ? blobs.get(oid) : undefined
        if (oid && content !== undefined) found.push({ path, content, blobOid: oid })
        else fallback.push(path)
      }
    }
    // Anything the batch missed is read on its own, as before.
    const rest = await this.#readMany(space, fallback)
    return { found: [...found, ...rest.found], missing: [...missing, ...rest.missing] }
  }

  async #readMany(
    space: string,
    paths: string[],
    ref?: string,
  ): Promise<{ found: IndexFile[]; missing: string[] }> {
    const found: IndexFile[] = []
    const missing: string[] = []
    for (let i = 0; i < paths.length; i += READ_CONCURRENCY) {
      await Promise.all(
        paths.slice(i, i + READ_CONCURRENCY).map(async (path) => {
          try {
            const { content, blobOid } = await this.#git.readFile(space, path, ref)
            found.push({ path, content, blobOid })
          } catch (err) {
            if (err instanceof HotsauceError && err.code === 'not_found') missing.push(path)
            else throw err
          }
        }),
      )
    }
    return { found, missing }
  }
}

/** True when `readFile` takes `path` as it is (a diff's paths are normally all like that). */
function isNormalizedPath(path: string): boolean {
  try {
    return normalizeRepoPath(path) === path
  } catch {
    return false
  }
}
