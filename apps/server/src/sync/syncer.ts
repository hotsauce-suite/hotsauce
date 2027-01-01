import { HotsauceError } from '../errors.js'
import type { ChangedFile, ConflictInfo, GitStore } from '../git/index.js'
import { KeyedMutex } from '../git/mutex.js'
import type { Index, Indexer } from '../index/index.js'
import type { SyncEvent } from './broadcaster.js'

export type SyncGit = Pick<
  GitStore,
  'sync' | 'headOid' | 'changedFiles' | 'listAll' | 'listConflicts' | 'conflictRefsVersion'
>

/**
 * The one path from "HEAD moved" to "the index and every open client know": after a sync with
 * the host (webhook or poll), and after every commit Hotsauce makes itself.
 */
export class Syncer {
  readonly #git: SyncGit
  readonly #index: Index
  readonly #indexer: Indexer
  readonly #broadcast: (event: SyncEvent) => void
  readonly #locks = new KeyedMutex()
  /**
   * Spaces whose indexed conflicts are their conflict refs, as of the last reconcile in this
   * process: the GitStore's conflict-ref version then. A fresh start (or a rebuilt index) trusts
   * nothing until the space's first sync.
   */
  readonly #conflictsMatch = new Map<string, number>()

  constructor(opts: {
    git: SyncGit
    index: Index
    indexer: Indexer
    broadcaster: { broadcast(event: SyncEvent): void }
  }) {
    this.#git = opts.git
    this.#index = opts.index
    this.#indexer = opts.indexer
    this.#broadcast = (event) => opts.broadcaster.broadcast(event)
  }

  /** Fetches and pushes the space, then indexes and announces whatever changed. */
  async syncSpace(space: string): Promise<void> {
    const { headOid } = await this.#git.sync(space)
    await this.afterHeadChanged(space, headOid)
    // Always, even when HEAD didn't move: conflict branches a save made are announced here.
    await this.#reconcileConflicts(space)
  }

  /**
   * Indexes everything that changed between the space's recorded sync point and HEAD, records
   * HEAD as the new sync point, and broadcasts `changed`. Indexing from the sync point rather
   * than from what one commit touched matters: a Hotsauce commit fast-forwards over outside pushes
   * first, and those files would otherwise never be indexed.
   *
   * `syncedHead` (what a sync just reported) only lets an idle poll stop early when it is already
   * the sync point. It is never recorded: a save's afterHeadChanged may have run since that sync
   * and moved the sync point past it, so anything else re-reads HEAD.
   */
  afterHeadChanged(space: string, syncedHead?: string): Promise<void> {
    return this.#locks.run(space, async () => {
      if (syncedHead && syncedHead === this.#index.getSyncState(space)?.headOid) return
      const head = await this.#headOrNull(space)
      if (head === null) return
      const last = this.#index.getSyncState(space)?.headOid ?? null
      if (last === head) return
      const { paths, kinds } = await this.#indexChanges(space, last, head)
      // HEAD as read before indexing, so the sync point is never ahead of what was indexed.
      this.#index.setSyncState(space, head)
      this.#broadcast({ type: 'changed', space, headOid: head, paths, ...(kinds && { kinds }) })
    })
  }

  /**
   * The space's conflict branches, sorted by ref. From the index while it matches the refs (no
   * git process); otherwise, until the next sync reconciles them, from git as before.
   */
  async listConflicts(space: string): Promise<ConflictInfo[]> {
    if (this.#conflictsMatch.get(space) !== this.#git.conflictRefsVersion(space)) {
      return this.#git.listConflicts(space)
    }
    return this.#index.listConflicts(space).sort((a, b) => a.ref.localeCompare(b.ref))
  }

  /**
   * A save or a resolution parked a version on a conflict branch. Its date is git's, read at the
   * next sync; until then the list comes from git.
   */
  conflictCreated(space: string, ref: string, path: string, createdAt?: string): void {
    this.#index.addConflict(space, ref, path, createdAt)
    this.#broadcast({ type: 'conflict', space, path, ref })
  }

  conflictResolved(space: string, ref: string): void {
    this.#index.removeConflict(space, ref)
  }

  /** The changed paths, and their kinds unless this fell back to a full reindex. */
  async #indexChanges(
    space: string,
    last: string | null,
    head: string,
  ): Promise<{ paths: string[]; kinds?: Record<string, string> }> {
    if (last !== null) {
      let files: ChangedFile[] | null = null
      try {
        files = await this.#git.changedFiles(space, last, head)
      } catch (err) {
        // The recorded commit is gone (say, a re-clone after a history rewrite): start over.
        if (!(err instanceof HotsauceError && err.code === 'not_found')) throw err
      }
      if (files !== null) {
        const paths = files.map((f) => f.path)
        const kinds = Object.fromEntries(files.map((f) => [f.path, f.kind]))
        // The diff already names each new blob, so the indexer reads them all in one process.
        await this.#indexer.incrementalChanges(space, files, head)
        return { paths, kinds }
      }
    }
    const paths = (await this.#git.listAll(space)).map((e) => e.path)
    await this.#indexer.full(space)
    return { paths }
  }

  /** Conflicts can also appear during a sync (a rebase of unpushed commits); announce new ones. */
  #reconcileConflicts(space: string): Promise<void> {
    return this.#locks.run(space, async () => {
      // Read before the refs: a ref added or deleted while they're listed leaves the list untrusted.
      const version = this.#git.conflictRefsVersion(space)
      const live = await this.#git.listConflicts(space)
      // If a concurrent save or resolution mutated conflict refs while git listed them, skip this
      // stale snapshot rather than resurrecting a resolved conflict or dropping a newly created one.
      if (this.#git.conflictRefsVersion(space) !== version) return
      const known = new Map(this.#index.listConflicts(space).map((c) => [c.ref, c]))
      for (const conflict of live) {
        const indexed = known.get(conflict.ref)
        if (!indexed) {
          this.conflictCreated(space, conflict.ref, conflict.path, conflict.createdAt)
        } else if (indexed.path !== conflict.path || indexed.createdAt !== conflict.createdAt) {
          // Saved with the time it was heard of (a save, or an earlier release): git's date instead.
          this.#index.removeConflict(space, conflict.ref)
          this.#index.addConflict(space, conflict.ref, conflict.path, conflict.createdAt)
        }
      }
      const liveRefs = new Set(live.map((c) => c.ref))
      for (const ref of known.keys()) {
        if (!liveRefs.has(ref)) this.conflictResolved(space, ref)
      }
      this.#conflictsMatch.set(space, version)
    })
  }

  async #headOrNull(space: string): Promise<string | null> {
    try {
      return await this.#git.headOid(space)
    } catch (err) {
      if (err instanceof HotsauceError && err.code === 'not_found') return null
      throw err
    }
  }
}
