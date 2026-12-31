import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import * as sqliteVec from 'sqlite-vec'
import type { LegacyMemberLists } from '../account/store.js'
import { type ExtractedDoc, extractDoc, type FileKind } from './extract.js'
import { LINKABLE_KINDS, MENTIONING_KINDS, type PageLink, pageLinks } from './page-links.js'
import { type Passage, passagesOf } from './passages.js'
import { toFtsAnyQuery, toFtsQuery } from './query.js'
import { migrate } from './schema.js'
import { VectorStore } from './vectors.js'

export interface IndexFile {
  path: string
  content: string
  blobOid: string
}

/** The `mtime` of a file first seen in a full index: when it changed is unknown. */
export const NEVER_CHANGED = '1970-01-01T00:00:00.000Z'

export interface FileRow {
  space: string
  path: string
  id: string | null
  kind: FileKind
  title: string
  blobOid: string
  size: number
  mtime: string
  /** The parsed frontmatter, or null when the file has none (or it isn't a YAML mapping). */
  frontmatter: Record<string, unknown> | null
}

/** A file as double-bracket links know it. */
export interface LinkableRow {
  space: string
  path: string
  kind: FileKind
  title: string
  aliases: string[]
  /** The meeting's own date, else when the file last changed. */
  date: string
}

/** A page people wrote, as mentions show it. */
export interface PageRow {
  space: string
  path: string
  kind: FileKind
  title: string
  date: string
  body: string
}

/** A link and the page it is in. */
export interface LinkRow extends PageRow {
  relative: boolean
  target: string
  label: string | null
  from: number
  to: number
}

export interface SearchOptions {
  spaces: string[]
  limit?: number
  /** Only files of these kinds. Without it, every kind but comments (found only when asked for). */
  kinds?: FileKind[]
  /** Only paths starting with this string (give a folder with its trailing slash). */
  prefix?: string | undefined
  /** Match files containing any of the words, minus common stop words, instead of all of them. */
  anyTerm?: boolean
}

export interface ListFilesOptions {
  space: string
  kind?: FileKind | undefined
  /** Only paths starting with this string (give a folder with its trailing slash). */
  prefix?: string | undefined
  limit?: number
  /** `path` (default) ascending, or frontmatter `date` newest first, then path. */
  order?: 'path' | 'date_desc'
}

export interface SearchHit {
  space: string
  path: string
  title: string
  /** Body excerpt; matched terms are wrapped in SNIPPET_OPEN / SNIPPET_CLOSE. */
  snippet: string
  /** Higher is better (negated bm25). */
  score: number
}

export interface SpaceRecord {
  name: string
  kind: 'team' | 'personal'
  ownerEmail: string | null
  createdAt: string
}

export interface MeaningOptions extends Omit<SearchOptions, 'anyTerm'> {
  /** The model the vectors came from: only its vectors are compared. */
  model: string
  /** Hits less similar than this (cosine, 0 to 1) are left out. */
  minSimilarity: number
}

export interface MeaningHit extends Omit<SearchHit, 'score'> {
  /** Cosine similarity of the file's closest passage, 0 to 1. */
  similarity: number
}

/** A passage still waiting for its vector. */
export interface PendingPassage {
  hash: string
  context: string
  text: string
}

export interface IndexOptions {
  /** Keep passages for search by meaning (docs/PLAN-search-by-meaning.md). Off: none are kept. */
  passages?: boolean
}

/**
 * Control characters rather than `<mark>` so a snippet never carries markup: the client splits on
 * them and renders highlights as elements, and document text is always rendered as text.
 */
export const SNIPPET_OPEN = '\u0002'
export const SNIPPET_CLOSE = '\u0003'

const TITLE_WEIGHT = 4
const BODY_WEIGHT = 1
const DEFAULT_LIMIT = 20
const MAX_LIMIT = 100
// Passages written since the worker last looked, kept so it embeds fresh edits first without
// scanning every passage. Past this many it scans instead.
const MAX_FRESH = 512
// Passages close enough to a query are looked up in SQLite this many at a time.
const CANDIDATE_CHUNK = 2000

export class Index {
  readonly #db: Database.Database
  readonly #q: ReturnType<typeof prepareStatements>
  readonly #passages: boolean
  readonly #changeListeners = new Set<() => void>()
  /** Passages written lately, by hash, until they have a vector. */
  readonly #fresh = new Map<string, PendingPassage>()
  /** Models for which a full scan found nothing waiting, and nothing has overflowed `#fresh` since. */
  readonly #scanned = new Set<string>()
  /** Where the last scan for waiting passages stopped, so the next one carries on from there. */
  #cursor = { fileRowid: -1, seq: -1 }
  /** Set when a passage went away, so the next prune has something to do. */
  #pruneNeeded = true
  /** The current model's vectors in memory, loaded at the first search by meaning. */
  #vectors: { model: string; store: VectorStore } | null = null
  /** Per space, moved by every write to its files (see changeCount). */
  readonly #changes = new Map<string, number>()
  /** Moves when another connection (the reindex command) has committed to the index file. */
  #outsideWrites = 0
  #dataVersion: number | null = null

  /** `file` is a path, or ':memory:'. */
  constructor(file: string, opts: IndexOptions = {}) {
    this.#passages = opts.passages ?? false
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true })
    this.#db = new Database(file)
    this.#db.pragma('journal_mode = WAL')
    this.#db.pragma('synchronous = NORMAL')
    this.#db.pragma('busy_timeout = 5000')
    sqliteVec.load(this.#db)
    migrate(this.#db)
    this.#q = prepareStatements(this.#db)
    this.#rememberPassages()
  }

  /**
   * Turning search by meaning on over an index built with it off: files indexed meanwhile have no
   * passages, and a restart skips spaces whose head hasn't moved, so every space is read again.
   */
  #rememberPassages(): void {
    const now = this.#passages ? 'on' : 'off'
    const was = this.#q.getMeta.get('passages')?.value
    if (was === now) return
    if (this.#passages) this.#db.exec('DELETE FROM sync_state')
    this.#q.setMeta.run('passages', now)
  }

  close(): void {
    this.#db.close()
  }

  vecVersion(): string {
    return this.#q.vecVersion.get()?.v ?? ''
  }

  /**
   * How SQLite runs one of the index's own prepared statements, a line per step, so tests can pin
   * its plan. Only plans (EXPLAIN QUERY PLAN runs nothing), and only statements named here.
   */
  queryPlan(statement: string, ...params: unknown[]): string[] {
    const named = Object.hasOwn(this.#q, statement)
      ? (this.#q as Record<string, Database.Statement>)[statement]
      : undefined
    if (!named) throw new Error(`No index statement named ${statement}`)
    return this.#db
      .prepare<unknown[], { detail: string }>(`EXPLAIN QUERY PLAN ${named.source}`)
      .all(...params)
      .map((row) => row.detail)
  }

  /**
   * Replaces everything indexed for `space`, atomically. A file whose content is unchanged keeps
   * its `mtime`, so a restart's reindex doesn't make every file look just changed.
   */
  reindexSpace(space: string, files: IndexFile[]): void {
    const keep = new Set(files.map((f) => f.path))
    this.#db.transaction(() => {
      const had = this.#q.spacePaths.all(space)
      // A space indexed for the first time (a new volume, a deleted index) has no idea when its
      // files last changed: they get the epoch, not "just now", so Today doesn't list them all.
      const mtime = had.length === 0 ? NEVER_CHANGED : new Date().toISOString()
      for (const { path } of had) if (!keep.has(path)) this.#deleteFile(space, path)
      for (const file of files) this.#writeFile(space, file, mtime)
    })()
    this.#bump(space)
    this.#changed()
  }

  listSpacePaths(space: string): string[] {
    return this.#q.spacePaths.all(space).map((r) => r.path)
  }

  upsertFiles(space: string, files: IndexFile[], opts?: { mtime?: string }): void {
    const mtime = opts?.mtime ?? new Date().toISOString()
    this.#db.transaction(() => {
      for (const file of files) this.#writeFile(space, file, mtime)
    })()
    this.#bump(space)
    this.#changed()
  }

  removeFiles(space: string, paths: string[]): void {
    let deleted = false
    this.#db.transaction(() => {
      for (const p of paths) {
        if (this.#deleteFile(space, p)) deleted = true
      }
    })()
    this.#bump(space)
    if (deleted) this.#changed()
  }

  /**
   * A number that moves whenever `space`'s indexed files may have changed (an upsert, a removal
   * or a reindex), so a reader can keep what it built from them until it does. A commit by
   * another connection to the same file (the `reindex` command run while the server is up)
   * moves every space's count, seen through SQLite's `data_version`.
   */
  changeCount(space: string): number {
    const version = this.#db.pragma('data_version', { simple: true }) as number
    if (this.#dataVersion !== null && version !== this.#dataVersion) this.#outsideWrites++
    this.#dataVersion = version
    return (this.#changes.get(space) ?? 0) + this.#outsideWrites
  }

  #bump(space: string): void {
    this.#changes.set(space, (this.#changes.get(space) ?? 0) + 1)
  }

  /** Called after files change, so search by meaning can embed what's new. Returns an unsubscribe. */
  onChange(listener: () => void): () => void {
    this.#changeListeners.add(listener)
    return () => this.#changeListeners.delete(listener)
  }

  #changed(): void {
    if (!this.#passages) return
    for (const listener of this.#changeListeners) listener()
  }

  #deleteFile(space: string, path: string): boolean {
    // The files_ad_passages trigger takes its passages with it.
    if (this.#q.deleteFile.run(space, path).changes > 0) {
      this.#pruneNeeded = true
      return true
    }
    return false
  }

  /**
   * Upserts one file, and its passages when its row changed or it has none yet. With passages off,
   * a changed file drops the ones it had, so turning meaning back on never shows old text.
   */
  #writeFile(space: string, file: IndexFile, mtime: string): void {
    const doc = extractDoc(file.path, file.content)
    const changed = this.#q.upsertFile.run(toRow(space, file, doc, mtime)).changes > 0
    this.#writeLinks(space, file.path, doc, changed)
    if (!this.#passages && !changed) return
    const rowid = this.#q.rowidOf.get(space, file.path)?.rowid
    if (rowid === undefined) return
    if (this.#passages && !changed && this.#q.hasPassages.get(rowid)) return
    if (this.#q.deletePassages.run(rowid).changes > 0) this.#pruneNeeded = true
    if (!this.#passages) return
    passagesOf(doc.kind, doc.title, doc.body).forEach((p: Passage, seq) => {
      this.#q.insertPassage.run({ fileRowid: rowid, seq, ...p })
      if (this.#fresh.size < MAX_FRESH) this.#fresh.set(p.hash, p)
      else if (!this.#fresh.has(p.hash)) this.#scanned.clear()
    })
  }

  /** A page's links, read when it changed or never was (an index from before links were kept). */
  #writeLinks(space: string, path: string, doc: ExtractedDoc, changed: boolean): void {
    const row = this.#q.linkedOf.get(space, path)
    if (!row || (row.linked === 1 && !changed)) return
    this.#q.deleteLinks.run(row.rowid)
    pageLinks(doc.kind, path, doc.body, doc.frontmatter?.title).forEach((link, seq) => {
      this.#q.insertLink.run({
        ...link,
        fileRowid: row.rowid,
        seq,
        relative: link.relative ? 1 : 0,
      })
    })
    this.#q.markLinked.run(row.rowid)
  }

  /** Every file in `space` a link can open, with only what naming it needs. */
  linkables(space: string): LinkableRow[] {
    return this.#q.linkables
      .all({ space, kinds: JSON.stringify(LINKABLE_KINDS) })
      .map(({ aliases, ...row }) => ({ ...row, aliases: aliasList(aliases) }))
  }

  /**
   * Links in pages of `spaces` that could point at an item with these keys (`keysOf`), newest page
   * first. What each really points at is for the reader's catalog to say.
   */
  linksTo(keys: string[], spaces: string[], limit: number): LinkRow[] {
    return this.#q.linksTo
      .all({ keys: JSON.stringify(keys), spaces: JSON.stringify(spaces), limit })
      .map((row) => ({ ...row, relative: row.relative === 1 }))
  }

  /** Every link in pages of `spaces`, newest page first. */
  allLinks(spaces: string[], limit: number): Array<Omit<LinkRow, 'body' | 'from' | 'to'>> {
    return this.#q.allLinks
      .all({ spaces: JSON.stringify(spaces), limit })
      .map((row) => ({ ...row, relative: row.relative === 1 }))
  }

  /** Pages of `spaces` holding any of `phrases`, newest first, with their bodies. */
  pagesWith(phrases: string[], spaces: string[], limit: number): PageRow[] {
    const terms = phrases.filter((p) => /[\p{L}\p{N}]/u.test(p))
    if (terms.length === 0) return []
    return this.#q.pagesWith.all({
      match: `body : (${terms.map((t) => `"${t.replaceAll('"', '""')}"`).join(' OR ')})`,
      spaces: JSON.stringify(spaces),
      kinds: JSON.stringify(MENTIONING_KINDS),
      limit,
    })
  }

  /**
   * Passages with no vector from `model` yet, one per text: lately written ones first, then any
   * others a scan finds. The scan runs only until it once finds none.
   */
  passagesToEmbed(model: string, limit: number): PendingPassage[] {
    const max = Math.max(Math.trunc(limit), 1)
    const out: PendingPassage[] = []
    for (const [hash, p] of this.#fresh) {
      if (out.length >= max) break
      if (this.#q.hasEmbedding.get(hash, model)) this.#fresh.delete(hash)
      else out.push(p)
    }
    if (out.length > 0 || this.#scanned.has(model)) return out
    // Carry on from where the last scan stopped, so a long fill reads each passage once; from the
    // start again once it reaches the end, and done when a scan from the start finds none.
    let rows = this.#q.passagesToEmbed.all({ model, limit: max, ...this.#cursor })
    if (rows.length === 0 && this.#cursor.fileRowid >= 0) {
      this.#cursor = { fileRowid: -1, seq: -1 }
      rows = this.#q.passagesToEmbed.all({ model, limit: max, ...this.#cursor })
    }
    const last = rows[rows.length - 1]
    if (!last) {
      this.#scanned.add(model)
      return out
    }
    this.#cursor = { fileRowid: last.fileRowid, seq: last.seq }
    const seen = new Set<string>()
    for (const { fileRowid: _f, seq: _s, ...p } of rows) {
      if (!seen.has(p.hash)) out.push(p)
      seen.add(p.hash)
    }
    return out
  }

  /** How many distinct passage texts still wait for a vector from `model`. */
  pendingPassages(model: string): number {
    if (!this.#scanned.has(model)) return this.#q.pendingCount.get({ model })?.n ?? 0
    let n = 0
    for (const hash of this.#fresh.keys()) if (!this.#q.hasEmbedding.get(hash, model)) n++
    return n
  }

  storeEmbeddings(model: string, rows: Array<{ hash: string; vector: Float32Array }>): void {
    this.#db.transaction(() => {
      for (const row of rows) {
        this.#q.insertEmbedding.run({ hash: row.hash, model, vector: toBlob(row.vector) })
      }
    })()
    const vectors = this.#vectors?.model === model ? this.#vectors.store : null
    for (const row of rows) {
      this.#fresh.delete(row.hash)
      vectors?.set(row.hash, row.vector)
    }
  }

  /**
   * Deletes vectors of other models, and of texts no passage has any more, when a passage has gone
   * since the last prune. Returns how many.
   */
  pruneEmbeddings(model: string): number {
    if (!this.#pruneNeeded) return 0
    this.#pruneNeeded = false
    const removed = this.#q.pruneEmbeddings.all({ model })
    if (removed.length > 0 && this.#vectors) {
      if (this.#vectors.model !== model) {
        this.#vectors = null
      } else {
        for (const row of removed) {
          if (row.model === model) this.#vectors.store.delete(row.hash)
        }
      }
    }
    return removed.length
  }

  #vectorStore(model: string, dims: number): VectorStore {
    if (this.#vectors?.model === model) return this.#vectors.store
    const store = new VectorStore(dims, this.#q.embeddingCount.get(model)?.n ?? 0)
    for (const row of this.#q.embeddingsOf.iterate(model)) {
      store.set(row.hash, fromBlob(row.vector))
    }
    this.#vectors = { model, store }
    return store
  }

  /**
   * Files whose closest passage is nearest `vector` (cosine), best first, each with that passage
   * as its snippet. Limited like `search`: spaces, kinds (default every kind but comments), prefix.
   */
  searchByMeaning(vector: Float32Array, opts: MeaningOptions): MeaningHit[] {
    if (opts.spaces.length === 0) return []
    const limit = Math.min(Math.max(Math.trunc(opts.limit ?? DEFAULT_LIMIT), 1), MAX_LIMIT)
    const store = this.#vectorStore(opts.model, vector.length)
    const near = store.nearest(unit(vector), opts.minSimilarity, Number.POSITIVE_INFINITY)
    const similarity = new Map(near.map((n) => [n.hash, n.similarity]))
    const best = new Map<number, MeaningHit>()
    // Closest first, a chunk at a time, scoped in SQL: texts in spaces, kinds or folders not asked
    // for never crowd out ones that are. Each chunk is less similar than the last, so once `limit`
    // files are found the rest can't beat them.
    for (let at = 0; at < near.length && best.size < limit; at += CANDIDATE_CHUNK) {
      for (const row of this.#q.passagesOfHashes.iterate({
        hashes: JSON.stringify(near.slice(at, at + CANDIDATE_CHUNK).map((n) => n.hash)),
        spaces: JSON.stringify(opts.spaces),
        kinds: opts.kinds ? JSON.stringify(opts.kinds) : null,
        prefix: opts.prefix ?? null,
      })) {
        const sim = similarity.get(row.hash) ?? 0
        const had = best.get(row.fileRowid)
        if (!had || sim > had.similarity) {
          best.set(row.fileRowid, {
            space: row.space,
            path: row.path,
            title: row.title,
            snippet: row.snippet,
            similarity: sim,
          })
        }
      }
    }
    return [...best.values()]
      .sort(
        (a, b) =>
          b.similarity - a.similarity ||
          a.space.localeCompare(b.space) ||
          a.path.localeCompare(b.path),
      )
      .slice(0, limit)
  }

  getFile(space: string, path: string): FileRow | null {
    const row = this.#q.getFile.get(space, path)
    return row ? toFileRow(row) : null
  }

  /** The file in `space` whose frontmatter `id` is this, comments aside; the first by path. */
  fileById(space: string, id: string): FileRow | null {
    return this.filesById(space, id)[0] ?? null
  }

  /** Every file in `space` carrying this frontmatter `id` (a copied doc shares one), by path. */
  filesById(space: string, id: string): FileRow[] {
    return this.#q.fileById.all(space, id).map(toFileRow)
  }

  /**
   * Files (any space) whose frontmatter `share` is this read-only link token (ARCHITECTURE §20).
   * Hotsauce Files pointers keep their own links (§18.3) and are left out.
   */
  filesByShareToken(token: string): FileRow[] {
    return this.#q.byShareToken.all(token).map(toFileRow)
  }

  /** Sent envelopes across all spaces, served directly from the `files_envelopes_sent` index. */
  listSentEnvelopes(): FileRow[] {
    return this.#q.sentEnvelopes.all().map(toFileRow)
  }

  /** Send decks across all spaces containing a link with `token`. */
  findDecksByToken(token: string): FileRow[] {
    return this.#q.decksByToken.all(token).map(toFileRow)
  }

  /** Indexed files of one space; no limit unless given. */
  listFiles(opts: ListFilesOptions): FileRow[] {
    const limit = opts.limit === undefined ? -1 : Math.max(Math.trunc(opts.limit), 0)
    const params = {
      space: opts.space,
      prefix: opts.prefix ?? null,
      order: opts.order ?? 'path',
      limit,
    }
    // A kind has its own statement: `@kind IS NULL OR kind = @kind` can't use the kind index.
    const rows =
      opts.kind == null
        ? this.#q.listFiles.all(params)
        : this.#q.listFilesOfKind.all({ ...params, kind: opts.kind })
    return rows.map(toFileRow)
  }

  /** Paths of one kind of file in `space`, by path, read from the index alone (no bodies). */
  listPaths(space: string, kind: FileKind): string[] {
    return this.#q.kindPaths.all(space, kind).map((row) => row.path)
  }

  /**
   * Comment files in `space` whose frontmatter `mentions` holds `email` (any case), each with its
   * body: what For you lists (ARCHITECTURE §27.5). One query over the index, no Git reads.
   */
  commentsMentioning(space: string, email: string): Array<FileRow & { body: string }> {
    return this.#q.commentsMentioning
      .all({ space, email: email.toLowerCase() })
      .map((row) => ({ ...toFileRow(row), body: row.body }))
  }

  /**
   * Every comment in `space` on an item where `email` wrote a comment or was named in one, each with
   * its body: what Who's waiting works out both directions from (docs/PLAN-waiting.md R11). One
   * query over the index, no Git reads.
   */
  commentsAround(space: string, email: string): Array<FileRow & { body: string }> {
    return this.#q.commentsAround
      .all({ space, email: email.toLowerCase() })
      .map((row) => ({ ...toFileRow(row), body: row.body }))
  }

  /**
   * The indexed body (the text after the frontmatter) of each of `paths` in `space` that is
   * indexed, keyed by path. One query, so a list of tasks shows its notes without a Git read each.
   */
  bodies(space: string, paths: string[]): Map<string, string> {
    if (paths.length === 0) return new Map()
    const rows = this.#q.bodies.all({ space, paths: JSON.stringify(paths) })
    return new Map(rows.map((r) => [r.path, r.body]))
  }

  /**
   * `bodies` with the line of the file each body starts on, keyed by path: one query for many
   * files whose passages must cite file lines.
   */
  bodiesAt(space: string, paths: string[]): Map<string, { body: string; line: number }> {
    if (paths.length === 0) return new Map()
    const rows = this.#q.bodiesAt.all({ space, paths: JSON.stringify(paths) })
    return new Map(rows.map((r) => [r.path, { body: r.body, line: r.bodyLine }]))
  }

  /** One file's indexed body and the line of the file it starts on, or null. */
  bodyAt(space: string, path: string): { body: string; line: number } | null {
    const row = this.#q.bodyAt.get(space, path)
    return row ? { body: row.body, line: row.bodyLine } : null
  }

  /** Full-text search limited to `spaces`. Any user string is safe; nothing searchable → []. */
  search(q: string, opts: SearchOptions): SearchHit[] {
    const match = opts.anyTerm ? toFtsAnyQuery(q) : toFtsQuery(q)
    if (match === null || opts.spaces.length === 0) return []
    const limit = Math.min(Math.max(Math.trunc(opts.limit ?? DEFAULT_LIMIT), 1), MAX_LIMIT)
    return this.#q.search.all({
      match,
      spaces: JSON.stringify(opts.spaces),
      kinds: opts.kinds ? JSON.stringify(opts.kinds) : null,
      prefix: opts.prefix ?? null,
      limit,
    })
  }

  /**
   * Ranks short passages against a question with the same tokenizer and bm25 as `search`, any
   * word matching (`anyTerm`). Returns the indexes of matching passages, best first.
   */
  rankPassages(
    q: string,
    passages: string[],
    limit: number,
  ): Array<{ index: number; score: number }> {
    const match = toFtsAnyQuery(q)
    if (match === null || passages.length === 0) return []
    return this.#db.transaction(() => {
      passages.forEach((text, i) => {
        this.#q.addPassage.run(i + 1, text)
      })
      const ranked = this.#q.rankPassages.all({ match, limit: Math.max(Math.trunc(limit), 1) })
      this.#q.clearPassages.run()
      return ranked.map((r) => ({ index: r.rowid - 1, score: r.score }))
    })()
  }

  getSyncState(space: string): { headOid: string; syncedAt: string } | null {
    return this.#q.getSyncState.get(space) ?? null
  }

  setSyncState(space: string, headOid: string): void {
    this.#q.setSyncState.run(space, headOid, new Date().toISOString())
  }

  /** `createdAt` is the conflict commit's date as git gives it, when the caller has read it. */
  addConflict(space: string, ref: string, path: string, createdAt?: string): void {
    this.#q.addConflict.run(space, ref, path, createdAt ?? new Date().toISOString())
  }

  removeConflict(space: string, ref: string): void {
    this.#q.removeConflict.run(space, ref)
  }

  listConflicts(space: string): Array<{ ref: string; path: string; createdAt: string }> {
    return this.#q.listConflicts.all(space)
  }

  /** The title a file is indexed under, or null when it isn't indexed. */
  titleOf(space: string, path: string): string | null {
    return this.#q.titleOf.get(space, path)?.title ?? null
  }

  /** The title and blob id a file is indexed under, in one lookup; nulls when it isn't indexed. */
  titleAndBlobOf(space: string, path: string): { title: string | null; blobOid: string | null } {
    const row = this.#q.titleOf.get(space, path)
    return { title: row?.title ?? null, blobOid: row?.blobOid ?? null }
  }

  /**
   * Recents, stars and rail pins as releases before the account store kept them here. Read on each
   * start (AccountStore.syncFromIndex), in a stable order. The tables stay, so a rollback to an
   * older release still finds them, and what members change there comes back on the next upgrade.
   */
  legacyMemberLists(): LegacyMemberLists {
    return {
      recents: this.#q.legacyRecents.all(),
      stars: this.#q.legacyStars.all(),
      pins: this.#q.legacyPins.all(),
    }
  }

  getSpace(name: string): SpaceRecord | null {
    return this.#q.getSpace.get(name) ?? null
  }

  /** Inserts or updates; `createdAt` is kept from the first insert. */
  upsertSpace(space: Omit<SpaceRecord, 'createdAt'>): void {
    this.#q.upsertSpace.run({ ...space, createdAt: new Date().toISOString() })
  }

  listSpaces(): SpaceRecord[] {
    return this.#q.listSpaces.all()
  }
}

interface FileParams {
  space: string
  path: string
  id: string | null
  kind: FileKind
  title: string
  body: string
  blobOid: string
  size: number
  mtime: string
  frontmatter: string | null
  bodyLine: number
}

type RawFileRow = Omit<FileRow, 'frontmatter'> & { frontmatter: string | null }

function toFileRow(row: RawFileRow): FileRow {
  return { ...row, frontmatter: row.frontmatter === null ? null : JSON.parse(row.frontmatter) }
}

/** Frontmatter `aliases` as names: a list, or one name. `json` is SQLite's text of it. */
function aliasList(json: string | null): string[] {
  if (json === null) return []
  const value: unknown = JSON.parse(json)
  return (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === 'string')
}

function toBlob(vector: Float32Array): Buffer {
  return Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength)
}

function fromBlob(blob: Buffer): Float32Array {
  const copy = new Uint8Array(blob.byteLength)
  copy.set(blob)
  return new Float32Array(copy.buffer)
}

function unit(vector: Float32Array): Float32Array {
  let norm = 0
  for (const x of vector) norm += x * x
  if (norm === 0) return vector
  const scale = 1 / Math.sqrt(norm)
  return vector.map((x) => x * scale)
}

function toRow(
  space: string,
  file: IndexFile,
  doc: ReturnType<typeof extractDoc>,
  mtime: string,
): FileParams {
  return {
    space,
    path: file.path,
    id: doc.id,
    kind: doc.kind,
    title: doc.title,
    body: doc.body,
    blobOid: file.blobOid,
    size: Buffer.byteLength(file.content),
    mtime,
    frontmatter: doc.frontmatter === null ? null : JSON.stringify(doc.frontmatter),
    bodyLine: doc.bodyLine,
  }
}

// A date in the frontmatter is only trusted as text; anything else falls back to the change time.
const PAGE_DATE = `CASE WHEN f.kind = 'meeting' AND json_type(f.frontmatter, '$.date') = 'text'
  THEN json_extract(f.frontmatter, '$.date') ELSE f.mtime END AS date`

const FILE_COLUMNS = 'space, path, id, kind, title, blob_oid AS blobOid, size, mtime, frontmatter'

function prepareStatements(db: Database.Database) {
  // Scratch table for rankPassages. Temp tables belong to this connection and vanish with it.
  db.exec("CREATE VIRTUAL TABLE temp.passages USING fts5(text, tokenize = 'porter unicode61')")
  return {
    vecVersion: db.prepare<[], { v: string }>('SELECT vec_version() AS v'),

    upsertFile: db.prepare<FileParams>(`
      INSERT INTO files (space, path, id, kind, title, body, blob_oid, size, mtime, frontmatter, body_line)
      VALUES (@space, @path, @id, @kind, @title, @body, @blobOid, @size, @mtime, @frontmatter, @bodyLine)
      ON CONFLICT (space, path) DO UPDATE SET
        id = excluded.id, kind = excluded.kind, title = excluded.title, body = excluded.body,
        mtime = CASE WHEN files.blob_oid = excluded.blob_oid THEN files.mtime ELSE excluded.mtime END,
        blob_oid = excluded.blob_oid, size = excluded.size,
        frontmatter = excluded.frontmatter, body_line = excluded.body_line
      WHERE files.blob_oid <> excluded.blob_oid
         OR files.kind <> excluded.kind
         OR files.title <> excluded.title
         OR files.id IS NOT excluded.id
         OR files.frontmatter IS NOT excluded.frontmatter
         OR files.body_line <> excluded.body_line`),
    deleteFile: db.prepare<[string, string]>('DELETE FROM files WHERE space = ? AND path = ?'),
    rowidOf: db.prepare<[string, string], { rowid: number }>(
      'SELECT rowid FROM files WHERE space = ? AND path = ?',
    ),
    linkedOf: db.prepare<[string, string], { rowid: number; linked: number }>(
      'SELECT rowid, linked FROM files WHERE space = ? AND path = ?',
    ),
    markLinked: db.prepare<[number]>('UPDATE files SET linked = 1 WHERE rowid = ?'),
    deleteLinks: db.prepare<[number]>('DELETE FROM file_links WHERE file_rowid = ?'),
    insertLink: db.prepare<
      Omit<PageLink, 'relative'> & { fileRowid: number; seq: number; relative: number }
    >(`
      INSERT INTO file_links
        (file_rowid, seq, relative, target, label, pos_from, pos_to, key_target, key_slug, key_label)
      VALUES
        (@fileRowid, @seq, @relative, @target, @label, @from, @to, @keyTarget, @keySlug, @keyLabel)`),
    linkables: db.prepare<
      { space: string; kinds: string },
      Omit<LinkableRow, 'aliases'> & { aliases: string | null }
    >(`
      SELECT f.space, f.path, f.kind, f.title, ${PAGE_DATE},
        f.frontmatter -> '$.aliases' AS aliases
      FROM files f
      WHERE f.space = @space AND f.kind IN (SELECT value FROM json_each(@kinds))`),
    linksTo: db.prepare<
      { keys: string; spaces: string; limit: number },
      Omit<LinkRow, 'relative'> & { relative: number }
    >(`
      WITH k AS (SELECT value FROM json_each(@keys)),
      hit AS (
        SELECT file_rowid, seq FROM file_links WHERE key_target IN (SELECT value FROM k)
        UNION SELECT file_rowid, seq FROM file_links WHERE key_slug IN (SELECT value FROM k)
        UNION SELECT file_rowid, seq FROM file_links WHERE key_label IN (SELECT value FROM k)
      )
      SELECT f.space, f.path, f.kind, f.title, ${PAGE_DATE}, f.body,
        l.relative, l.target, l.label, l.pos_from AS "from", l.pos_to AS "to"
      FROM hit JOIN file_links l USING (file_rowid, seq) JOIN files f ON f.rowid = l.file_rowid
      WHERE f.space IN (SELECT value FROM json_each(@spaces))
      ORDER BY date DESC, f.space, f.path, l.seq
      LIMIT @limit`),
    allLinks: db.prepare<
      { spaces: string; limit: number },
      Omit<LinkRow, 'relative' | 'body' | 'from' | 'to'> & { relative: number }
    >(`
      SELECT f.space, f.path, f.kind, f.title, ${PAGE_DATE}, l.relative, l.target, l.label
      FROM file_links l JOIN files f ON f.rowid = l.file_rowid
      WHERE f.space IN (SELECT value FROM json_each(@spaces))
      ORDER BY date DESC
      LIMIT @limit`),
    pagesWith: db.prepare<
      { match: string; spaces: string; kinds: string; limit: number },
      PageRow
    >(`
      SELECT f.space, f.path, f.kind, f.title, ${PAGE_DATE}, f.body
      FROM files_fts JOIN files f ON f.rowid = files_fts.rowid
      WHERE files_fts MATCH @match
        AND f.space IN (SELECT value FROM json_each(@spaces))
        AND f.kind IN (SELECT value FROM json_each(@kinds))
      ORDER BY date DESC, f.space, f.path
      LIMIT @limit`),
    hasPassages: db.prepare<[number], { one: number }>(
      'SELECT 1 AS one FROM file_passages WHERE file_rowid = ? LIMIT 1',
    ),
    deletePassages: db.prepare<[number]>('DELETE FROM file_passages WHERE file_rowid = ?'),
    insertPassage: db.prepare<{
      fileRowid: number
      seq: number
      hash: string
      context: string
      text: string
    }>(`
      INSERT INTO file_passages (file_rowid, seq, hash, context, text)
      VALUES (@fileRowid, @seq, @hash, @context, @text)`),
    passagesToEmbed: db.prepare<
      { model: string; limit: number; fileRowid: number; seq: number },
      PendingPassage & { fileRowid: number; seq: number }
    >(`
      SELECT p.file_rowid AS fileRowid, p.seq, p.hash, p.context, p.text FROM file_passages p
      WHERE (p.file_rowid, p.seq) > (@fileRowid, @seq)
        AND NOT EXISTS (SELECT 1 FROM embeddings e WHERE e.hash = p.hash AND e.model = @model)
      ORDER BY p.file_rowid, p.seq
      LIMIT @limit`),
    getMeta: db.prepare<[string], { value: string }>('SELECT value FROM index_meta WHERE key = ?'),
    setMeta: db.prepare<[string, string]>(
      'INSERT INTO index_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
    ),
    hasEmbedding: db.prepare<[string, string], { one: number }>(
      'SELECT 1 AS one FROM embeddings WHERE hash = ? AND model = ?',
    ),
    embeddingCount: db.prepare<[string], { n: number }>(
      'SELECT count(*) AS n FROM embeddings WHERE model = ?',
    ),
    embeddingsOf: db.prepare<[string], { hash: string; vector: Buffer }>(
      'SELECT hash, vector FROM embeddings WHERE model = ?',
    ),
    pendingCount: db.prepare<{ model: string }, { n: number }>(`
      SELECT count(DISTINCT p.hash) AS n FROM file_passages p
      WHERE NOT EXISTS (SELECT 1 FROM embeddings e WHERE e.hash = p.hash AND e.model = @model)`),
    insertEmbedding: db.prepare<{ hash: string; model: string; vector: Buffer }>(`
      INSERT INTO embeddings (hash, model, vector) VALUES (@hash, @model, @vector)
      ON CONFLICT (hash, model) DO UPDATE SET vector = excluded.vector`),
    pruneEmbeddings: db.prepare<{ model: string }, { hash: string; model: string }>(`
      DELETE FROM embeddings
      WHERE model != @model OR NOT EXISTS (SELECT 1 FROM file_passages p WHERE p.hash = embeddings.hash)
      RETURNING hash, model`),
    passagesOfHashes: db.prepare<
      { hashes: string; spaces: string; kinds: string | null; prefix: string | null },
      {
        fileRowid: number
        hash: string
        space: string
        path: string
        title: string
        snippet: string
      }
    >(`
      SELECT p.file_rowid AS fileRowid, p.hash, f.space, f.path, f.title, p.text AS snippet
      FROM file_passages p JOIN files f ON f.rowid = p.file_rowid
      WHERE p.hash IN (SELECT value FROM json_each(@hashes))
        AND f.space IN (SELECT value FROM json_each(@spaces))
        AND (CASE WHEN @kinds IS NULL THEN f.kind != 'comment'
             ELSE f.kind IN (SELECT value FROM json_each(@kinds)) END)
        AND (@prefix IS NULL OR substr(f.path, 1, length(@prefix)) = @prefix)`),
    deleteSpace: db.prepare<[string]>('DELETE FROM files WHERE space = ?'),
    spacePaths: db.prepare<[string], { path: string }>('SELECT path FROM files WHERE space = ?'),
    getFile: db.prepare<[string, string], RawFileRow>(
      `SELECT ${FILE_COLUMNS} FROM files WHERE space = ? AND path = ?`,
    ),
    // `+path` keeps the order but stops the planner sorting by the (space, path) index: without
    // ANALYZE stats it would walk the whole space to skip a sort of the few rows sharing an id.
    fileById: db.prepare<[string, string], RawFileRow>(
      `SELECT ${FILE_COLUMNS} FROM files
       WHERE space = ? AND id = ? AND kind != 'comment' ORDER BY +path LIMIT 20`,
    ),
    byShareToken: db.prepare<[string], RawFileRow>(
      `SELECT ${FILE_COLUMNS} FROM files
       WHERE json_extract(frontmatter, '$.share') = ? AND kind != 'file' LIMIT 5`,
    ),
    sentEnvelopes: db.prepare<[], RawFileRow>(
      `SELECT ${FILE_COLUMNS} FROM files
       WHERE kind = 'envelope' AND json_extract(frontmatter, '$.status') = 'sent'`,
    ),
    decksByToken: db.prepare<[string], RawFileRow>(
      `SELECT ${FILE_COLUMNS} FROM files
       WHERE kind = 'deck'
         AND json_type(files.frontmatter, '$.links') = 'array'
         AND EXISTS (
           SELECT 1 FROM json_each(files.frontmatter, '$.links') l
           WHERE l.type = 'object' AND json_extract(l.value, '$.token') = ?
         )
       LIMIT 5`,
    ),
    listFiles: db.prepare<
      { space: string; prefix: string | null; order: string; limit: number },
      RawFileRow
    >(`
      SELECT ${FILE_COLUMNS} FROM files
      WHERE space = @space
        AND (@prefix IS NULL OR substr(path, 1, length(@prefix)) = @prefix)
      ORDER BY CASE WHEN @order = 'date_desc' THEN json_extract(frontmatter, '$.date') END DESC,
        path
      LIMIT @limit`),
    listFilesOfKind: db.prepare<
      { space: string; kind: string; prefix: string | null; order: string; limit: number },
      RawFileRow
    >(`
      SELECT ${FILE_COLUMNS} FROM files
      WHERE space = @space AND kind = @kind
        AND (@prefix IS NULL OR substr(path, 1, length(@prefix)) = @prefix)
      ORDER BY CASE WHEN @order = 'date_desc' THEN json_extract(frontmatter, '$.date') END DESC,
        path
      LIMIT @limit`),
    kindPaths: db.prepare<[string, string], { path: string }>(
      'SELECT path FROM files WHERE space = ? AND kind = ? ORDER BY path',
    ),

    commentsMentioning: db.prepare<
      { space: string; email: string },
      RawFileRow & { body: string }
    >(`
      SELECT ${FILE_COLUMNS}, body FROM files
      WHERE space = @space AND kind = 'comment'
        AND EXISTS (
          SELECT 1 FROM json_each(files.frontmatter, '$.mentions') m
          WHERE m.type = 'text' AND lower(m.value) = @email
        )`),

    commentsAround: db.prepare<{ space: string; email: string }, RawFileRow & { body: string }>(`
      SELECT ${FILE_COLUMNS}, body FROM files
      WHERE space = @space AND kind = 'comment'
        AND json_extract(frontmatter, '$.item') IN (
          SELECT json_extract(c.frontmatter, '$.item') FROM files c
          WHERE c.space = @space AND c.kind = 'comment'
            AND (
              lower(json_extract(c.frontmatter, '$.author')) = @email
              OR EXISTS (
                SELECT 1 FROM json_each(c.frontmatter, '$.mentions') m
                WHERE m.type = 'text' AND lower(m.value) = @email
              )
            )
        )`),

    bodyAt: db.prepare<[string, string], { body: string; bodyLine: number }>(
      'SELECT body, body_line AS bodyLine FROM files WHERE space = ? AND path = ?',
    ),
    bodies: db.prepare<{ space: string; paths: string }, { path: string; body: string }>(`
      SELECT path, body FROM files
      WHERE space = @space AND path IN (SELECT value FROM json_each(@paths))`),
    bodiesAt: db.prepare<
      { space: string; paths: string },
      { path: string; body: string; bodyLine: number }
    >(`
      SELECT path, body, body_line AS bodyLine FROM files
      WHERE space = @space AND path IN (SELECT value FROM json_each(@paths))`),

    search: db.prepare<
      {
        match: string
        spaces: string
        kinds: string | null
        prefix: string | null
        limit: number
      },
      SearchHit
    >(`
      SELECT f.space, f.path, f.title,
        snippet(files_fts, 1, char(2), char(3), '…', 16) AS snippet,
        -bm25(files_fts, ${TITLE_WEIGHT}, ${BODY_WEIGHT}) AS score
      FROM files_fts JOIN files f ON f.rowid = files_fts.rowid
      WHERE files_fts MATCH @match
        AND f.space IN (SELECT value FROM json_each(@spaces))
        AND (CASE WHEN @kinds IS NULL THEN f.kind != 'comment'
             ELSE f.kind IN (SELECT value FROM json_each(@kinds)) END)
        AND (@prefix IS NULL OR substr(f.path, 1, length(@prefix)) = @prefix)
      ORDER BY score DESC, f.space, f.path
      LIMIT @limit`),

    addPassage: db.prepare<[number, string]>(
      'INSERT INTO temp.passages (rowid, text) VALUES (?, ?)',
    ),
    rankPassages: db.prepare<{ match: string; limit: number }, { rowid: number; score: number }>(`
      SELECT rowid, -bm25(passages) AS score FROM temp.passages
      WHERE passages MATCH @match
      ORDER BY score DESC, rowid
      LIMIT @limit`),
    clearPassages: db.prepare('DELETE FROM temp.passages'),

    getSyncState: db.prepare<[string], { headOid: string; syncedAt: string }>(
      'SELECT head_oid AS headOid, synced_at AS syncedAt FROM sync_state WHERE space = ?',
    ),
    setSyncState: db.prepare<[string, string, string]>(`
      INSERT INTO sync_state (space, head_oid, synced_at) VALUES (?, ?, ?)
      ON CONFLICT (space) DO UPDATE SET head_oid = excluded.head_oid, synced_at = excluded.synced_at`),

    addConflict: db.prepare<[string, string, string, string]>(
      'INSERT OR IGNORE INTO conflicts (space, ref, path, created_at) VALUES (?, ?, ?, ?)',
    ),
    removeConflict: db.prepare<[string, string]>(
      'DELETE FROM conflicts WHERE space = ? AND ref = ?',
    ),
    listConflicts: db.prepare<[string], { ref: string; path: string; createdAt: string }>(
      'SELECT ref, path, created_at AS createdAt FROM conflicts WHERE space = ? ORDER BY created_at, ref',
    ),

    titleOf: db.prepare<[string, string], { title: string; blobOid: string }>(
      'SELECT title, blob_oid AS blobOid FROM files WHERE space = ? AND path = ?',
    ),
    legacyRecents: db.prepare<[], LegacyMemberLists['recents'][number]>(
      'SELECT user, space, path, opened_at AS openedAt FROM recents ORDER BY user, space, path',
    ),
    legacyStars: db.prepare<[], LegacyMemberLists['stars'][number]>(
      'SELECT user, space, path FROM stars ORDER BY user, space, path',
    ),
    legacyPins: db.prepare<[], LegacyMemberLists['pins'][number]>(
      'SELECT user, apps FROM pins ORDER BY user',
    ),

    getSpace: db.prepare<[string], SpaceRecord>(`
      SELECT name, kind, owner_email AS ownerEmail, created_at AS createdAt
      FROM spaces WHERE name = ?`),
    upsertSpace: db.prepare<SpaceRecord>(`
      INSERT INTO spaces (name, kind, owner_email, created_at)
      VALUES (@name, @kind, @ownerEmail, @createdAt)
      ON CONFLICT (name) DO UPDATE SET kind = excluded.kind, owner_email = excluded.owner_email`),
    listSpaces: db.prepare<[], SpaceRecord>(`
      SELECT name, kind, owner_email AS ownerEmail, created_at AS createdAt
      FROM spaces ORDER BY name`),
  }
}
