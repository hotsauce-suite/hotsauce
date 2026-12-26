import { HotsauceError } from '../errors.js'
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
    let found: IndexFile[]
    if (this.#git.readBlobsBatch && entries.every((e) => typeof e.oid === 'string')) {
      const oids = entries.map((e) => e.oid as string)
      const blobs = await this.#git.readBlobsBatch(space, oids)
      found = []
      const fallback: string[] = []
      for (const e of entries) {
        const oid = e.oid as string
        const content = blobs.get(oid)
        if (content !== undefined) found.push({ path: e.path, content, blobOid: oid })
        else fallback.push(e.path)
      }
      if (fallback.length > 0) {
        found.push(...(await this.#readMany(space, fallback)).found)
      }
    } else {
      found = (
        await this.#readMany(
          space,
          entries.map((e) => e.path),
        )
      ).found
    }
    this.#index.reindexSpace(space, found)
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
  ): Promise<{ found: IndexFile[]; missing: string[] }> {
    const found: IndexFile[] = []
    const missing: string[] = []
    for (let i = 0; i < paths.length; i += READ_CONCURRENCY) {
      await Promise.all(
        paths.slice(i, i + READ_CONCURRENCY).map(async (path) => {
          try {
            const { content, blobOid } = await this.#git.readFile(space, path)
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
