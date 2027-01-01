import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { ulid } from 'ulid'
import { type ErrorCode, HotsauceError } from '../errors.js'
import { parseCommitMessage, withVia } from './message.js'
import { KeyedMutex } from './mutex.js'
import { GitError, runGit, runGitBatch, runGitBuffer } from './run-git.js'
import type {
  ActivityCommit,
  Author,
  Change,
  Commit,
  CommitResult,
  ConflictInfo,
  Entry,
} from './types.js'
import {
  assertConflictRef,
  assertRepoPath,
  assertRev,
  assertSpace,
  normalizeRepoPath,
} from './validate.js'
import { assertSafeWorktreePath } from './worktree.js'

export interface GitStoreOptions {
  dataDir: string
  committer: Author
  /**
   * Fixes a moved markdown file's own relative links. Wired to `rewriteLinksForMove` from
   * @hotsauce/format. `folder` is given when the file moved with a folder, whose other files moved too.
   */
  rewriteLinks?: RewriteLinks
  /**
   * Names the space a markdown file leaves in its double-bracket links, as it moves to another.
   * Called before the file is written there.
   */
  rewriteLinksAcross?: (markdown: string, fromSpace: string, path: string) => string
  /** Test seam: runs right before every push of main, so a test can land a concurrent push. */
  beforePush?: (space: string) => Promise<void>
  /**
   * Checks the final text of every markdown file a commit or move is about to write (after any
   * merge) against what the path holds now, and throws to refuse it. Wired to the read-only link
   * rule (ARCHITECTURE §20.1). `trusted` commits skip it.
   */
  guardMarkdown?: MarkdownGuard
}

export type MarkdownGuard = (path: string, text: string, previous: string | null) => void

export type RewriteLinks = (
  markdown: string,
  oldPath: string,
  newPath: string,
  /** The folder that moved, when it is one. */
  folder: { from: string; to: string } | undefined,
  space: string,
) => string

const MAIN = 'refs/heads/main'
const ORIGIN_MAIN = 'refs/remotes/origin/main'
// Anything that creates or deletes a ref under this prefix must call `conflictRefsChanged`: the
// conflicts list is served from the index only while that count is unchanged since the last sync.
const CONFLICT_PREFIX = 'refs/heads/conflicts/'
// Conflict commits before 0.15 say `Hearth-Conflict-Path`; both are read.
const CONFLICT_PATH_TRAILER = 'Hotsauce-Conflict-Path'
const MAX_PUSH_ATTEMPTS = 3
const MAX_REBASE_STEPS = 500
/** Moved markdown files read per `cat-file --batch`; bounds memory for a very large folder. */
const MOVE_READ_BATCH = 500
const BLOB_OID = /^[0-9a-f]{40}([0-9a-f]{24})?$/
const SYMLINK_MODE = '120000'

type TreeEntry = { mode: string; type: string; oid: string; size: number | null; path: string }

/** A path that differs between two commits: its status letter, and its mode and blob oid after. */
export interface ChangedFile {
  path: string
  kind: string
  mode: string
  oid: string
}

/** `commitUnlocked`'s arguments. */
interface CommitArgs {
  changes: Change[]
  author: Author
  message: string
  base?: { path: string; blobOid: string }
  /**
   * Refuse (conflict) if, after catching up, this file is no longer this blob, or is gone
   * (unless `missingOk`: a move's removal of a source someone else already removed).
   */
  unchanged?: { path: string; blobOid: string; missingOk?: boolean }
  guards?: Array<{ path: string; blobOid: string | null }>
  /** Write `base.path` even if HEAD no longer has it (resolving a conflict). */
  allowRecreate?: boolean
  trusted?: boolean
  /** The text each path was copied from (a move from another space), for `guardMarkdown`. */
  copiedFrom?: Map<string, string | null>
  createOnly?: 'refuse' | 'rename'
}

/** One commit attempt's reads at HEAD, each made once (`GitStore.headReads`). */
interface HeadReads {
  /** `treeEntry` at HEAD. */
  entry(path: string): Promise<TreeEntry | null>
  /** The file at `path` at HEAD with its blob oid, or null unless it is a regular file there. */
  blob(path: string): Promise<{ blobOid: string; content: string } | null>
  /** The entries for `paths` when every one was already read, else null. */
  known(paths: string[]): Promise<(TreeEntry | null)[] | null>
  /**
   * Reads `paths` at HEAD up front in one `ls-tree` (per 200 paths), and the text of those of
   * `texts` that are regular files there in one `cat-file --batch`, so `entry`, `blob` and `known`
   * answer for them without another process.
   */
  prefetch(paths: readonly string[], texts: readonly string[]): Promise<void>
}

export class GitStore {
  private readonly reposDir: string
  private readonly committer: Author
  private readonly rewriteLinks: RewriteLinks
  private readonly rewriteLinksAcross: GitStoreOptions['rewriteLinksAcross']
  private readonly beforePush: ((space: string) => Promise<void>) | undefined
  private readonly guardMarkdown: MarkdownGuard | undefined
  private readonly locks = new KeyedMutex()
  /** Per clone: how many times this process has added or deleted a conflict ref there. */
  private readonly conflictRefChanges = new Map<string, number>()

  constructor(opts: GitStoreOptions) {
    this.reposDir = join(opts.dataDir, 'repos')
    this.committer = opts.committer
    this.rewriteLinks = opts.rewriteLinks ?? ((markdown) => markdown)
    this.rewriteLinksAcross = opts.rewriteLinksAcross
    this.beforePush = opts.beforePush
    this.guardMarkdown = opts.guardMarkdown
  }

  // ── setup ────────────────────────────────────────────────────────────────

  /** Clones the space if it is missing; otherwise points origin at `remoteUrl` and discards any half-finished write. */
  async ensureClone(space: string, remoteUrl: string): Promise<void> {
    assertSpace(space)
    await this.locks.run(space, async () => {
      const dir = this.repoDir(space)
      if (existsSync(join(dir, '.git'))) {
        await this.git(dir, ['remote', 'set-url', 'origin', remoteUrl])
        await this.recover(dir)
        return
      }
      await mkdir(this.reposDir, { recursive: true })
      await runGit(this.reposDir, ['clone', '--quiet', '--', remoteUrl, space])
      // An empty remote clones with an unborn HEAD; Hotsauce always works on main.
      if ((await this.revParse(dir, 'HEAD')) === null) {
        await this.git(dir, ['symbolic-ref', 'HEAD', MAIN])
      }
      // Conflict branches are part of the space's state; bring them back on a fresh clone.
      await this.git(dir, [
        'fetch',
        '--quiet',
        'origin',
        `+${CONFLICT_PREFIX}*:${CONFLICT_PREFIX}*`,
      ])
      this.conflictRefsChanged(dir)
    })
  }

  /** The clone's origin URL (it carries the host credential), or null when there is no clone. */
  async remoteUrl(space: string): Promise<string | null> {
    assertSpace(space)
    const dir = this.repoDir(space)
    if (!existsSync(join(dir, '.git'))) return null
    return (await this.git(dir, ['remote', 'get-url', 'origin'])).trim()
  }

  /** Spaces that have a working clone under DATA_DIR/repos, sorted. */
  async listClones(): Promise<string[]> {
    let names: string[]
    try {
      names = await readdir(this.reposDir)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw err
    }
    return names
      .filter((name) => isSpaceName(name) && existsSync(join(this.reposDir, name, '.git')))
      .sort()
  }

  // ── reads (lock-free: they only touch the object database) ───────────────

  async headOid(space: string): Promise<string> {
    const dir = this.requireClone(space)
    const head = await this.revParse(dir, 'HEAD')
    if (head === null) throw new HotsauceError('not_found', `Space ${space} has no commits yet`)
    return head
  }

  /** Symlinks are invisible to Hotsauce: never listed, read, or written. Reading one is not_found. */
  async readFile(
    space: string,
    rawPath: string,
    ref = 'HEAD',
  ): Promise<{ content: string; blobOid: string }> {
    const path = normalizeRepoPath(rawPath)
    assertRev(ref)
    const dir = this.requireClone(space)
    const file = await this.textFileAt(dir, ref, path)
    if (file === null)
      throw new HotsauceError('not_found', `${path} not found at ${ref} in ${space}`)
    return file
  }

  /**
   * `readFile` for a few paths at once, in one `git cat-file --batch`: each path's text and blob
   * oid, or null where `readFile` would answer not_found. A path `readFile` would refuse as
   * invalid is left out, so the caller can read it with `readFile` and get that error. Anything
   * the batch can't answer cleanly is read the way `readFile` reads it.
   */
  async readTextFiles(
    space: string,
    rawPaths: readonly string[],
    ref = 'HEAD',
  ): Promise<Map<string, { content: string; blobOid: string } | null>> {
    assertRev(ref)
    const dir = this.requireClone(space)
    const wanted = new Map<string, string>()
    for (const raw of new Set(rawPaths)) {
      try {
        wanted.set(raw, normalizeRepoPath(raw))
      } catch {
        // Left out: readFile would refuse it.
      }
    }
    const out = new Map<string, { content: string; blobOid: string } | null>()
    if (wanted.size === 0) return out
    const found = await this.batchFilesAt(dir, ref, [...wanted.values()])
    let i = 0
    for (const [raw, path] of wanted) {
      const object = found[i++]
      out.set(
        raw,
        object === undefined
          ? await this.textFileAt(dir, ref, path)
          : object && { content: object.content.toString('utf8'), blobOid: object.oid },
      )
    }
    return out
  }

  /** A blob's text by its oid, such as the version a client last read; bad_request if unknown. */
  async readBlobText(space: string, oid: string): Promise<string> {
    if (!BLOB_OID.test(oid)) throw new HotsauceError('bad_request', `Invalid blob: ${oid}`)
    return this.blobContent(this.requireClone(space), oid)
  }

  /**
   * Reads many text blobs by oid in a single `git cat-file --batch` invocation (used by full
   * reindexing instead of spawning `2 * N` git processes).
   */
  async readBlobsBatch(space: string, oids: readonly string[]): Promise<Map<string, string>> {
    if (!oids.some((oid) => BLOB_OID.test(oid))) return new Map()
    return this.blobsBatch(this.requireClone(space), oids)
  }

  /** `readBlobsBatch` in a clone: the text of each blob found, by oid, from one `cat-file --batch`. */
  private async blobsBatch(dir: string, oids: readonly string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>()
    const unique: string[] = []
    const seen = new Set<string>()
    for (const oid of oids) {
      if (!BLOB_OID.test(oid) || seen.has(oid)) continue
      seen.add(oid)
      unique.push(oid)
    }
    if (unique.length === 0) return out
    const buf = await runGitBatch(dir, ['cat-file', '--batch'], `${unique.join('\n')}\n`)
    for (const object of parseCatFileBatch(buf).objects) {
      if (object !== null && object.type === 'blob')
        out.set(object.oid, object.content.toString('utf8'))
    }
    return out
  }

  /**
   * The paths of the files at commit `ref` whose bytes match the extended regex `pattern`, from one
   * `git grep`. Files git sees as binary (a NUL byte, a `binary` attribute) are searched too, and
   * every path is searched: callers filter. No match (exit 1) is an empty set; any other failure
   * throws `GitError`.
   */
  async grepPaths(space: string, ref: string, pattern: string): Promise<Set<string>> {
    assertRev(ref)
    const dir = this.requireClone(space)
    // `-z` keeps paths unquoted (non-ASCII names come back as they are), each `<ref>:<path>\0`.
    // No `-I`: it would skip binary files that may still hold links.
    let out: string
    try {
      out = await this.git(dir, ['grep', '-l', '-z', '-E', '-e', pattern, ref])
    } catch (err) {
      if (err instanceof GitError && err.exitCode === 1) return new Set()
      throw err
    }
    const prefix = `${ref}:`
    const paths = new Set<string>()
    for (const record of out.split('\0')) {
      if (record.startsWith(prefix)) paths.add(record.slice(prefix.length))
    }
    return paths
  }

  /**
   * The blob oid of each of `paths` that is a regular file at `ref`, from one `ls-tree` (per 200
   * paths). A path that isn't a file there is left out, as `readFile` would answer not_found.
   */
  async blobOids(
    space: string,
    ref: string,
    rawPaths: readonly string[],
  ): Promise<Map<string, string>> {
    assertRev(ref)
    const paths = [...new Set(rawPaths.map((p) => normalizeRepoPath(p)))]
    const out = new Map<string, string>()
    if (paths.length === 0) return out
    const dir = this.requireClone(space)
    const wanted = new Set(paths)
    for (let i = 0; i < paths.length; i += 200) {
      const chunk = paths.slice(i, i + 200)
      const ls = await this.git(dir, ['ls-tree', '-z', '--long', ref, '--', ...chunk], {
        GIT_LITERAL_PATHSPECS: '1',
      })
      for (const e of parseLsTree(ls)) {
        if (wanted.has(e.path) && isRegularFile(e)) out.set(e.path, e.oid)
      }
    }
    return out
  }

  /**
   * `readFile` for binary files: the blob's bytes, undecoded, read like `textFileAt` in one
   * `git cat-file --batch`, with the two-process read kept for anything unexpected.
   */
  async readBlob(
    space: string,
    rawPath: string,
    ref = 'HEAD',
  ): Promise<{ content: Buffer; blobOid: string }> {
    const path = normalizeRepoPath(rawPath)
    assertRev(ref)
    const dir = this.requireClone(space)
    const found = await this.batchFileAt(dir, ref, path)
    if (found !== undefined) {
      if (found === null) {
        throw new HotsauceError('not_found', `${path} not found at ${ref} in ${space}`)
      }
      return { content: found.content, blobOid: found.oid }
    }
    const entry = await this.treeEntry(dir, ref, path)
    if (entry === null || !isRegularFile(entry)) {
      throw new HotsauceError('not_found', `${path} not found at ${ref} in ${space}`)
    }
    const content = await runGitBuffer(dir, ['cat-file', 'blob', entry.oid])
    return { content, blobOid: entry.oid }
  }

  /** One level of a tree, directories first. A fixed ref gives a consistent snapshot. */
  async listTree(space: string, rawDir?: string, ref = 'HEAD'): Promise<Entry[]> {
    assertRev(ref)
    const dir = rawDir ? normalizeRepoPath(rawDir) : ''
    const repo = this.requireClone(space)
    let out: string
    try {
      out = await this.git(repo, ['ls-tree', '-z', '--long', dir ? `${ref}:${dir}` : ref])
    } catch (err) {
      // Missing directory, a file rather than a directory, or a space with no commits yet.
      if (err instanceof GitError && err.exitCode === 128) return []
      throw err
    }
    const entries: Entry[] = []
    for (const e of parseLsTree(out)) {
      const path = dir ? `${dir}/${e.path}` : e.path
      if (e.type === 'tree') entries.push({ path, type: 'dir', oid: e.oid })
      else if (isRegularFile(e)) entries.push(fileEntry(path, e))
    }
    return entries.sort((a, b) =>
      a.type === b.type ? a.path.localeCompare(b.path) : a.type === 'dir' ? -1 : 1,
    )
  }

  /** Text files directly in a directory at one immutable commit, plus its tree guard. */
  async readDirectorySnapshot(space: string, rawDir: string) {
    const path = normalizeRepoPath(rawDir)
    const head = await this.headOid(space)
    const tree = await this.treeEntry(this.requireClone(space), head, path)
    const entries = (await this.listTree(space, path, head)).filter((e) => e.type === 'file')
    const blobs = await this.readBlobsBatch(
      space,
      entries.flatMap((e) => (e.oid ? [e.oid] : [])),
    )
    return {
      head,
      treeOid: tree?.oid ?? null,
      files: entries.flatMap((entry) => {
        const content = entry.oid ? blobs.get(entry.oid) : undefined
        return entry.oid && content !== undefined
          ? [{ path: entry.path, blobOid: entry.oid, content }]
          : []
      }),
    }
  }

  /** Every file at HEAD, for indexing. Empty for a space with no commits. */
  async listAll(space: string): Promise<Entry[]> {
    const dir = this.requireClone(space)
    const out = await this.unlessNoCommits(dir, '', () =>
      this.git(dir, ['ls-tree', '-r', '-z', '--long', 'HEAD']),
    )
    return parseLsTree(out)
      .filter(isRegularFile)
      .map((e) => fileEntry(e.path, e))
  }

  async log(space: string, opts: { path?: string; limit?: number } = {}): Promise<Commit[]> {
    const path = opts.path === undefined ? undefined : normalizeRepoPath(opts.path)
    if (opts.limit !== undefined && !(Number.isInteger(opts.limit) && opts.limit > 0)) {
      throw new HotsauceError('bad_request', `Invalid limit: ${opts.limit}`)
    }
    const dir = this.requireClone(space)

    const args = ['log', '--format=%H%x1f%an%x1f%ae%x1f%aI%x1f%B%x1e']
    if (opts.limit !== undefined) args.push(`--max-count=${opts.limit}`)
    if (path !== undefined) args.push('--follow', 'HEAD', '--', path)
    else args.push('HEAD')

    const out = await this.unlessNoCommits(dir, '', () => this.git(dir, args))
    const commits: Commit[] = []
    for (const record of out.split('\x1e')) {
      const fields = record.replace(/^\n/, '').split('\x1f')
      if (fields.length < 5) continue
      const [oid = '', name = '', email = '', date = '', ...body] = fields
      const { message, label } = parseCommitMessage(body.join('\x1f'))
      const commit: Commit = { oid, author: { name, email }, date, message }
      if (label !== undefined) commit.label = label
      commits.push(commit)
    }
    return commits
  }

  /**
   * Commits on main whose author date is at or after `since` (ISO 8601), with the files each one
   * added or changed, for the usage report. Reads history only; never names more than paths.
   */
  async activity(
    space: string,
    since: string,
    opts: { limit?: number } = {},
  ): Promise<ActivityCommit[]> {
    if (Number.isNaN(Date.parse(since)))
      throw new HotsauceError('bad_request', `Invalid date: ${since}`)
    const dir = this.requireClone(space)
    if ((await this.revParse(dir, 'HEAD')) === null) return []
    const from = Date.parse(since)
    // Bound the rev-walk with a 48h buffer before `since` so git log --find-renames does not scan
    // years of old history on every Usage/Recap request; author dates are filtered accurately below.
    const logSince = new Date(Math.max(0, from - 48 * 3_600_000)).toISOString()
    // Merge commits list no files here; their side's commits are walked and counted on their own.
    const out = await this.git(dir, [
      'log',
      `--since=${logSince}`,
      '--find-renames',
      '--name-status',
      '-z',
      '--format=%x1e%ae%x1f%aI%x1f%an%x1f%s',
      // At most this many of the newest commits: enough for a few days of a busy space.
      ...(opts.limit ? [`--max-count=${Math.max(1, Math.floor(opts.limit))}`] : []),
      'HEAD',
    ])
    const commits: ActivityCommit[] = []
    for (const record of out.split('\x1e')) {
      if (record === '') continue
      const headerEnd = record.indexOf('\0')
      const header = headerEnd === -1 ? record : record.slice(0, headerEnd)
      const [email = '', date = '', name = '', ...subject] = header.split('\x1f')
      if (!(Date.parse(date) >= from)) continue
      const tokens =
        headerEnd === -1
          ? []
          : record
              .slice(headerEnd + 1)
              .replace(/^\n/, '')
              .split('\0')
      const files: ActivityCommit['files'] = []
      for (let i = 0; i < tokens.length; ) {
        const status = tokens[i] ?? ''
        if (status === '') {
          i++
          continue
        }
        if (status.startsWith('R') || status.startsWith('C')) {
          const from = tokens[i + 1]
          const to = tokens[i + 2]
          if (to && status.startsWith('R')) files.push({ path: to, change: 'changed', from })
          else if (to) files.push({ path: to, change: 'added' })
          i += 3
          continue
        }
        const path = tokens[i + 1]
        if (path && status === 'A') files.push({ path, change: 'added' })
        else if (path && status !== 'D') files.push({ path, change: 'changed' })
        i += 2
      }
      commits.push({
        email: email.toLowerCase(),
        name,
        date,
        subject: subject.join('\x1f'),
        files,
      })
    }
    return commits
  }

  async show(space: string, oid: string, path: string): Promise<string> {
    assertRev(oid)
    return (await this.readFile(space, path, oid)).content
  }

  async diff(space: string, from: string, to: string, rawPath: string): Promise<string> {
    assertRev(from)
    assertRev(to)
    const path = normalizeRepoPath(rawPath)
    const dir = this.requireClone(space)
    try {
      return await this.git(dir, ['diff', '--no-color', '--no-ext-diff', from, to, '--', path])
    } catch (err) {
      if (err instanceof GitError && err.exitCode === 128) {
        throw new HotsauceError('not_found', `Cannot diff ${from}..${to}: ${err.stderr.trim()}`)
      }
      throw err
    }
  }

  /**
   * Where a file that is at `path` now was at commit `oid`, following renames back through its
   * history (`git log --follow`). Null when the file's history doesn't reach that commit.
   */
  async pathAt(space: string, oid: string, rawPath: string): Promise<string | null> {
    assertRev(oid)
    const path = normalizeRepoPath(rawPath)
    const dir = this.requireClone(space)
    if ((await this.revParse(dir, 'HEAD')) === null) return null
    const out = await this.git(dir, [
      'log',
      '--follow',
      '--name-only',
      '-z',
      '--format=%x1e%H',
      'HEAD',
      '--',
      path,
    ])
    for (const record of out.split('\x1e')) {
      const [commit = '', ...names] = record.split(/[\n\0]/).filter(Boolean)
      if (commit === oid || (oid.length < 40 && commit.startsWith(oid))) return names[0] ?? null
    }
    return null
  }

  /** The changes to one file between two commits, when it was at `fromPath` then and `toPath` now. */
  async diffMoved(
    space: string,
    from: string,
    fromPath: string,
    to: string,
    toPath: string,
  ): Promise<string> {
    assertRev(from)
    assertRev(to)
    const a = normalizeRepoPath(fromPath)
    const b = normalizeRepoPath(toPath)
    const dir = this.requireClone(space)
    try {
      return await this.git(dir, [
        'diff',
        '--no-color',
        '--no-ext-diff',
        `${from}:${a}`,
        `${to}:${b}`,
      ])
    } catch (err) {
      if (err instanceof GitError && err.exitCode === 128) {
        throw new HotsauceError('not_found', `Cannot diff ${from}:${a} and ${to}:${b}`)
      }
      throw err
    }
  }

  /** Paths that differ between two commits (a rename is its old and its new path). */
  async changedPaths(space: string, from: string, to: string): Promise<string[]> {
    return (await this.changedFiles(space, from, to)).map((f) => f.path)
  }

  /**
   * Like `changedPaths`, with each path's git status letter (`A`, `M`, `D`, `T`; a rename is a
   * `D` and an `A`). Clients reload folder listings only for paths that aren't `M`. Each also
   * carries its mode and blob oid at `to` (`000000` and zeros when deleted), so the indexer reads
   * the new versions in one batch instead of a process per path.
   */
  async changedFiles(space: string, from: string, to: string): Promise<ChangedFile[]> {
    assertRev(from)
    assertRev(to)
    const dir = this.requireClone(space)
    if (from === to) return []
    // One process, no `rev-parse` of each side first: a side that isn't a commit (unknown, a
    // root commit's `^`, a tree) fails the diff with exit 128 and "bad revision" or "bad object".
    // Anything else, a damaged repository included, still throws.
    let out: string
    try {
      out = await this.git(dir, [
        'diff',
        '--raw',
        '-z',
        '--no-renames',
        '--no-abbrev',
        `${from}^{commit}`,
        `${to}^{commit}`,
        '--',
      ])
    } catch (err) {
      if (
        err instanceof GitError &&
        err.exitCode === 128 &&
        /bad object|bad revision|unknown revision/.test(err.stderr)
      ) {
        throw new HotsauceError('not_found', `Unknown commit ${from} or ${to} in ${space}`)
      }
      throw err
    }
    // -z output alternates a raw line and its path:
    // `:<old mode> <new mode> <old oid> <new oid> <status>\0<path>\0…`.
    const fields = out.split('\0')
    const files: ChangedFile[] = []
    for (let i = 0; i + 1 < fields.length; i += 2) {
      const line = fields[i] ?? ''
      const path = fields[i + 1]
      if (!line || !path) continue
      const raw = /^:\d+ (\d+) [0-9a-f]+ ([0-9a-f]+) (\S+)$/.exec(line)
      // A line in a shape this doesn't expect still names a changed path: keep it, with no mode or
      // oid, so callers still see it and the indexer reads it on its own instead of skipping it.
      if (raw) files.push({ path, kind: raw[3] ?? '', mode: raw[1] ?? '', oid: raw[2] ?? '' })
      else files.push({ path, kind: line.split(' ').pop() ?? '', mode: '', oid: '' })
    }
    return files
  }

  /**
   * Goes up each time this process adds or deletes one of the space's conflict refs (a save or a
   * sync's rebase parking a version, a resolution, a fresh clone fetching them). Nothing else
   * touches them, so a list read while it stayed the same is still the list.
   */
  conflictRefsVersion(space: string): number {
    return this.conflictRefChanges.get(this.repoDir(space)) ?? 0
  }

  private conflictRefsChanged(dir: string): void {
    this.conflictRefChanges.set(dir, (this.conflictRefChanges.get(dir) ?? 0) + 1)
  }

  async listConflicts(space: string): Promise<ConflictInfo[]> {
    const dir = this.requireClone(space)
    const out = await this.git(dir, [
      'for-each-ref',
      '--format=%(refname)%1f%(creatordate:iso-strict)%1f%(contents)%1e',
      CONFLICT_PREFIX,
    ])
    const conflicts: ConflictInfo[] = []
    for (const record of out.split('\x1e')) {
      const [ref = '', createdAt = '', message = ''] = record.replace(/^\n/, '').split('\x1f')
      const path = conflictPathFromMessage(message)
      if (!ref) continue
      if (path === null || !isValidRepoPath(path)) {
        // The trailer is repo data: anyone with push access can forge a conflict branch.
        console.warn(`Skipping conflict ${ref} in ${space}: missing or invalid path`)
        continue
      }
      conflicts.push({ ref, path, createdAt })
    }
    return conflicts.sort((a, b) => a.ref.localeCompare(b.ref))
  }

  // ── writes (each runs under the space's lock) ────────────────────────────

  async commit(
    space: string,
    args: {
      changes: Change[]
      author: Author
      message: string
      base?: { path: string; blobOid: string }
      /**
       * No merge: refuse (conflict) unless this file is still exactly this blob at HEAD. A file
       * deleted or moved since is a conflict too, so a stale write never brings it back. A null
       * blob means the file must not exist yet (create only), checked under the space lock.
       */
      unchanged?: { path: string; blobOid: string | null }
      /** Check all related paths before applying a multi-file edit. */
      guards?: Array<{ path: string; blobOid: string | null }>
      /** Skip `guardMarkdown`: the one writer allowed to make what it refuses (Share). */
      trusted?: boolean
      /**
       * Create only, checked under the space lock after catching up: a path HEAD already has (or
       * an earlier change in this commit writes) is refused (`conflict`), or with 'rename' written
       * as the next free `name-N.ext` beside it. The result's `paths` say where each change went.
       */
      createOnly?: 'refuse' | 'rename'
    },
  ): Promise<CommitResult> {
    assertSpace(space)
    if (args.changes.length === 0) throw new HotsauceError('bad_request', 'No changes to commit')
    const changes = args.changes.map((c) => ({
      path: normalizeRepoPath(c.path),
      content: c.content,
    }))
    const { author, message } = args
    const trusted = args.trusted === true
    if (args.base && args.guards?.length)
      throw new HotsauceError('bad_request', 'Cannot combine merge and guards')
    if (args.base && args.createOnly)
      throw new HotsauceError('bad_request', 'Cannot combine merge and create only')
    if (args.base === undefined) {
      // "Must not exist" : no blob can equal '', and a missing file is fine.
      const unchanged = args.unchanged && {
        path: normalizeRepoPath(args.unchanged.path),
        blobOid: args.unchanged.blobOid ?? '',
        missingOk: args.unchanged.blobOid === null,
      }
      return this.write(space, (dir) =>
        this.commitUnlocked(space, dir, {
          changes,
          author,
          message,
          trusted,
          ...(unchanged ? { unchanged } : {}),
          guards: (args.guards ?? []).map((g) => ({ ...g, path: normalizeRepoPath(g.path) })),
          ...(args.createOnly ? { createOnly: args.createOnly } : {}),
        }),
      )
    }
    if (!BLOB_OID.test(args.base.blobOid)) {
      throw new HotsauceError('bad_request', `Invalid base blob: ${args.base.blobOid}`)
    }
    const base = { path: normalizeRepoPath(args.base.path), blobOid: args.base.blobOid }
    return this.write(space, (dir) =>
      this.commitUnlocked(space, dir, { changes, author, message, base, trusted }),
    )
  }

  /**
   * `extraChanges` adds other files to the move's commit (links into the moved file, rewritten).
   * It runs under the space lock with the commit the move is based on, so what it reads is what
   * it replaces; it runs again if the push loses a race.
   */
  async move(
    space: string,
    rawFrom: string,
    rawTo: string,
    author: Author,
    extraChanges?: (headOid: string) => Promise<Change[]>,
    /** A `Hotsauce-Via` trailer for the commit (an agent made the move, ARCHITECTURE §8.2). */
    opts: { via?: string | undefined } = {},
  ): Promise<{ oid: string }> {
    assertSpace(space)
    const from = normalizeRepoPath(rawFrom)
    const to = normalizeRepoPath(rawTo)
    if (to === from || to.startsWith(`${from}/`)) {
      throw new HotsauceError('bad_request', `Cannot move ${from} into ${to}`)
    }
    return this.write(space, (dir) =>
      this.moveUnlocked(space, dir, { from, to, author, extraChanges, via: opts.via }),
    )
  }

  /**
   * Adds the file to the target space first, then removes it from the source, so a failure in
   * between leaves two copies rather than none. The bytes are copied as they are (images too). If
   * the source changed after it was copied, it is not removed: `conflict`, with both copies kept.
   * Relative links are left as written: one into the source space cannot resolve in another
   * repository whatever we rewrite it to. Double-bracket links can name the space, so they do.
   */
  async moveAcrossSpaces(
    rawFrom: { space: string; path: string },
    rawTo: { space: string; path: string },
    author: Author,
    opts: { via?: string | undefined } = {},
  ): Promise<{ removedOid: string; addedOid: string }> {
    assertSpace(rawFrom.space)
    assertSpace(rawTo.space)
    const from = { space: rawFrom.space, path: normalizeRepoPath(rawFrom.path) }
    const to = { space: rawTo.space, path: normalizeRepoPath(rawTo.path) }
    if (from.space === to.space) {
      throw new HotsauceError('bad_request', 'moveAcrossSpaces needs two different spaces')
    }

    const source = await this.write(from.space, async (dir) => {
      await this.catchUp(from.space, dir)
      return this.readBlob(from.space, from.path)
    })

    const text = isMarkdownPath(from.path) ? source.content.toString('utf8') : null
    const linked =
      text === null ? null : (this.rewriteLinksAcross?.(text, from.space, from.path) ?? text)
    const added = await this.write(to.space, async (dir) => {
      await this.catchUp(to.space, dir)
      if ((await this.treeEntry(dir, 'HEAD', to.path)) !== null) {
        throw new HotsauceError('conflict', `${to.path} already exists in ${to.space}`)
      }
      return this.commitUnlocked(to.space, dir, {
        changes: [{ path: to.path, content: linked === text ? source.content : linked }],
        author,
        message: withVia(`hotsauce: add "${to.path}" from ${from.space}`, opts.via),
        // A markdown file moves with what it had; anything else arrives as a new file.
        copiedFrom: new Map([[to.path, text]]),
      })
    })

    const removed = await this.write(from.space, (dir) =>
      this.commitUnlocked(from.space, dir, {
        changes: [{ path: from.path, content: null }],
        author,
        message: withVia(`hotsauce: move "${from.path}" to ${to.space}`, opts.via),
        unchanged: { path: from.path, blobOid: source.blobOid, missingOk: true },
      }),
    )

    return { removedOid: committedOid(removed), addedOid: committedOid(added) }
  }

  /** Fetches, fast-forwards (or rebases unpushed commits and pushes them), and reports what changed. */
  async sync(space: string): Promise<{ changed: boolean; headOid: string; paths: string[] }> {
    assertSpace(space)
    return this.write(space, async (dir) => {
      const [before, known] = await this.revParsePair(dir, 'HEAD', ORIGIN_MAIN)
      // HEAD when the last catch-up found main already level with origin/main (an idle poll).
      let level: string | null = null
      for (let attempt = 1; attempt <= MAX_PUSH_ATTEMPTS; attempt++) {
        const heads = await this.catchUp(space, dir, attempt === 1 ? { known } : {})
        level = heads?.local ?? null
        try {
          if ((await this.pushMain(space, dir, heads ?? undefined)) === 'pushed') break
        } catch (err) {
          // HEAD has already moved, and the indexer needs these paths. Unpushed commits are safe
          // in the clone and the next commit or sync pushes them; commit() reports push failures.
          if (err instanceof HotsauceError && err.code === 'push_failed') break
          throw err
        }
      }
      // Nothing moved HEAD after a level catch-up: pushMain had nothing to push.
      const after = level ?? (await this.revParse(dir, 'HEAD'))
      const paths = await this.diffNames(dir, before, after)
      return { changed: before !== after, headOid: after ?? '', paths }
    })
  }

  /** Commits `content` at `path` on `refs/heads/conflicts/<ulid>` (parent: main) and pushes that ref. */
  async branchConflict(
    space: string,
    rawPath: string,
    content: string,
    author: Author,
  ): Promise<string> {
    assertSpace(space)
    const path = normalizeRepoPath(rawPath)
    return this.write(space, (dir) => this.branchConflictUnlocked(dir, path, content, author))
  }

  /**
   * Commits the resolution on main and deletes the conflict ref. The resolution is merged against
   * main as it was when the conflict happened, so a change landed since is not overwritten; if that
   * merge conflicts, the resolution moves to a new conflict branch (returned) and the old one goes.
   */
  async resolveConflict(
    space: string,
    ref: string,
    resolved: { content: string },
    author: Author,
  ): Promise<CommitResult> {
    assertSpace(space)
    assertConflictRef(ref)
    return this.write(space, async (dir) => {
      if ((await this.revParse(dir, ref)) === null) {
        throw new HotsauceError('not_found', `Conflict ${ref} not found in ${space}`)
      }
      const message = await this.git(dir, ['log', '-1', '--format=%B', ref])
      const path = conflictPathFromMessage(message)
      if (path === null)
        throw new HotsauceError('bad_request', `${ref} has no conflict path trailer`)
      // The trailer is repo data, not trusted input.
      assertRepoPath(path)

      const parentEntry = await this.treeEntry(dir, `${ref}^`, path)
      const result = await this.commitUnlocked(space, dir, {
        changes: [{ path, content: resolved.content }],
        author,
        message: `hotsauce: resolve conflict on "${path}"`,
        ...(parentEntry ? { base: { path, blobOid: parentEntry.oid } } : {}),
        // Resolving a conflict on a file main has since deleted brings it back, on purpose.
        allowRecreate: true,
      })

      try {
        await this.git(dir, ['push', '--quiet', 'origin', `:${ref}`])
      } catch (err) {
        // Never pushed (its push failed when it was created): nothing to delete remotely.
        if (!(err instanceof GitError && err.stderr.includes('remote ref does not exist'))) {
          throw loggedError('push_failed', `Could not delete ${ref} on the Git host`, err)
        }
      }
      await this.git(dir, ['update-ref', '-d', ref])
      this.conflictRefsChanged(dir)
      return result
    })
  }

  // ── commit algorithm ─────────────────────────────────────────────────────

  private async commitUnlocked(
    space: string,
    dir: string,
    args: CommitArgs,
  ): Promise<CommitResult> {
    // 0. Push before fetching when main was level with origin/main as of the last fetch or push:
    // a save then needs no fetch. The push carries a lease on that origin/main, so it lands only
    // if the host's main is still exactly what this attempt committed on. Anything that a fetch
    // could have decided differently (a refusal, a conflict, nothing to commit, a lost push) goes
    // the usual way below, as if this attempt had never run; a lost push counts as one attempt.
    let attempt = 1
    const [local, known] = await this.revParsePair(dir, 'HEAD', ORIGIN_MAIN)
    if (local !== null && local === known) {
      const early = await this.commitAttempt(space, dir, args, local, { lease: local })
      if (early.status === 'done') return early.result
      if (early.status === 'rejected') attempt = 2
    }
    // origin/main as read above stays right until the first fetch (a lost push doesn't move it).
    let fetched = false
    for (; attempt <= MAX_PUSH_ATTEMPTS; attempt++) {
      // 1. Catch up with origin. When it found both heads level, it read HEAD under this lock.
      const level = await this.catchUp(space, dir, fetched ? {} : { known })
      fetched = true
      const before = level ? level.local : await this.revParse(dir, 'HEAD')
      const tried = await this.commitAttempt(space, dir, args, before, { level })
      if (tried.status === 'done') return tried.result
    }
    throw new HotsauceError(
      'push_failed',
      `Push to origin was rejected ${MAX_PUSH_ATTEMPTS} times; another writer keeps winning the race`,
    )
  }

  /**
   * One commit attempt on `before` (HEAD, under the lock), pushed. 'rejected' means another writer
   * pushed first (this attempt's commit is dropped). With `lease` (step 0 above) it runs before any
   * fetch: 'fallback' means it stopped, having committed nothing, where a fetch first could have
   * changed the outcome.
   */
  private async commitAttempt(
    space: string,
    dir: string,
    args: CommitArgs,
    before: string | null,
    mode: { lease: string } | { level: { local: string; remote: string } | null },
  ): Promise<
    { status: 'done'; result: CommitResult } | { status: 'rejected' } | { status: 'fallback' }
  > {
    const early = 'lease' in mode
    // This attempt's reads at HEAD, made once: nothing moves HEAD before its commit, and a retry
    // (after a reset) or the next attempt makes new ones. Every path the checks below look at is
    // read up front, in one process.
    const atHead = this.headReads(dir, before)
    let changes: Change[]
    let merged: string | null = null
    try {
      await atHead.prefetch(...this.pathsToRead(args))
      for (const g of args.guards ?? []) {
        const actual = await atHead.entry(g.path)
        if ((actual?.oid ?? null) !== g.blobOid)
          throw new HotsauceError('conflict', 'A related file changed. Reload and try again.')
      }
      if (args.unchanged) {
        const head = await atHead.entry(args.unchanged.path)
        const gone = head === null && !args.unchanged.missingOk
        if (gone || (head !== null && head.oid !== args.unchanged.blobOid)) {
          throw new HotsauceError(
            'conflict',
            `${args.unchanged.path} changed in ${space} while it was being saved`,
          )
        }
      }

      // A base names the version the client edited. If that file has since been moved or
      // deleted, writing it would bring the old path back; refuse instead.
      if (args.base && !args.allowRecreate && (await atHead.entry(args.base.path)) === null) {
        throw new HotsauceError(
          'not_found',
          `${args.base.path} was moved or deleted while it was being edited`,
        )
      }

      // Create only: decided here, against the HEAD this attempt commits on.
      changes = args.createOnly
        ? await this.claimNewPaths(dir, args.changes, atHead, args.createOnly)
        : args.changes

      // 2. Three-way merge against a concurrent change to the file the client edited.
      const target = args.base && changes.find((c) => c.path === args.base?.path)
      if (args.base && target && typeof target.content === 'string') {
        const head = await atHead.blob(args.base.path)
        if (head && head.blobOid !== args.base.blobOid && head.content !== target.content) {
          const baseContent = await this.blobContent(dir, args.base.blobOid)
          const result = await this.mergeFile(dir, target.content, baseContent, head.content)
          if (result.clean) {
            merged = result.text
            changes = changes.map((c) =>
              c === target ? { path: c.path, content: result.text } : c,
            )
          } else {
            // A conflict is parked only against the host's main, never one not yet fetched.
            if (early) return { status: 'fallback' }
            const conflictRef = await this.branchConflictUnlocked(
              dir,
              args.base.path,
              target.content,
              args.author,
            )
            return {
              status: 'done',
              result: {
                status: 'conflict',
                conflictRef,
                theirs: { blobOid: head.blobOid, content: head.content },
                ours: { content: target.content },
              },
            }
          }
        }
      }

      // 3. Commit (an empty diff commits nothing).
      if (!args.trusted) await this.guard(changes, atHead, args.copiedFrom)
      await this.checkChanges(dir, changes, atHead)
    } catch (err) {
      // Every refusal above was made against main as it was before any fetch.
      if (early && err instanceof HotsauceError) return { status: 'fallback' }
      throw err
    }
    await this.stageChanges(dir, changes)
    const committed = await this.commitStaged(dir, args)
    // Nothing to commit against a main not fetched: what the host has may differ.
    if (early && !committed) return { status: 'fallback' }

    // 4. Push. On a rejection, drop this attempt's commit and redo the edit against the new
    // origin/main, so the merge in step 2 sees the change we raced with.
    let pushed: 'pushed' | 'rejected'
    try {
      pushed = await this.pushMain(
        space,
        dir,
        committed
          ? { ahead: true, ...('lease' in mode ? { lease: mode.lease } : {}) }
          : 'level' in mode
            ? (mode.level ?? undefined)
            : undefined,
      )
    } catch (err) {
      if (!('lease' in mode)) throw err
      // Pushing before fetching: an unreachable host fails this save outright, exactly as a failed
      // fetch would. Undo the commit so a caller that retries (autosave, create) doesn't apply the
      // change twice, the second time as a conflict with itself.
      await this.rollbackLocalCommit(dir, before)
      // pushMain has already logged git's output.
      if (err instanceof HotsauceError) throw new HotsauceError('host_error', err.message)
      throw err
    }
    if (pushed === 'rejected') {
      await this.rollbackLocalCommit(dir, before)
      return { status: 'rejected' }
    }

    // blobOid is '' when the primary path was deleted.
    const primaryPath = args.base?.path ?? changes[0]?.path ?? ''
    const { oid, blobOid } = await this.headAndBlobOid(dir, primaryPath, changes)
    if (merged !== null) {
      return { status: 'done', result: { status: 'merged', oid, blobOid, content: merged } }
    }
    return {
      status: 'done',
      result:
        args.createOnly === 'rename'
          ? { status: 'committed', oid, blobOid, paths: changes.map((c) => c.path) }
          : { status: 'committed', oid, blobOid },
    }
  }

  /** Reverts a local commit before retrying, including an initial root commit on an unborn HEAD. */
  private async rollbackLocalCommit(dir: string, before: string | null): Promise<void> {
    if (before !== null) {
      await this.git(dir, ['reset', '--quiet', '--hard', before])
      return
    }
    await this.git(dir, ['update-ref', '-d', MAIN]).catch(() => {})
    await this.git(dir, ['read-tree', '--empty']).catch(() => {})
    await this.git(dir, ['clean', '-fd', '--quiet']).catch(() => {})
  }

  /** Every path a commit attempt reads at HEAD, and those whose text it reads. */
  private pathsToRead(args: CommitArgs): [string[], string[]] {
    const paths = args.changes.map((c) => c.path)
    const texts: string[] = []
    for (const g of args.guards ?? []) paths.push(g.path)
    if (args.unchanged) paths.push(args.unchanged.path)
    if (args.base) {
      paths.push(args.base.path)
      const target = args.changes.find((c) => c.path === args.base?.path)
      if (target && typeof target.content === 'string') texts.push(args.base.path)
    }
    if (this.guardMarkdown && !args.trusted) {
      for (const c of args.changes) {
        if (c.content !== null && isMarkdownPath(c.path) && !args.copiedFrom?.has(c.path)) {
          texts.push(c.path)
        }
      }
    }
    return [paths, texts]
  }

  /**
   * Commits what is staged; false when nothing is. `git commit` refuses an empty commit, so the
   * index is only checked when it fails.
   */
  private async commitStaged(dir: string, args: { author: Author; message: string }) {
    try {
      await this.git(dir, ['commit', '--quiet', '--no-verify', '-m', args.message], {
        GIT_AUTHOR_NAME: args.author.name,
        GIT_AUTHOR_EMAIL: args.author.email,
      })
      return true
    } catch (err) {
      if (err instanceof GitError && !(await this.hasStagedChanges(dir))) return false
      throw err
    }
  }

  /**
   * HEAD and the blob at `path` there ('' when either is missing), in one process. After a
   * commit every path it wrote is a regular file or gone; anything else, or an answer this
   * doesn't expect, is read the two-process way.
   */
  private async headAndBlobOid(
    dir: string,
    path: string,
    changes: Change[],
  ): Promise<{ oid: string; blobOid: string }> {
    const slow = async () => ({
      oid: (await this.revParse(dir, 'HEAD')) ?? '',
      blobOid: (await this.treeEntry(dir, 'HEAD', path))?.oid ?? '',
    })
    let lines: string[]
    try {
      const out = await runGitBatch(dir, ['cat-file', '--batch-check'], `HEAD\nHEAD:${path}\n`)
      lines = out.toString('utf8').split('\n')
    } catch (err) {
      if (err instanceof GitError) return slow()
      throw err
    }
    const [head = '', file = ''] = lines
    const headMatch = /^([0-9a-f]{40}|[0-9a-f]{64}) commit \d+$/.exec(head)
    if (!headMatch) return slow()
    const oid = headMatch[1] ?? ''
    const blob = /^([0-9a-f]{40}|[0-9a-f]{64}) blob \d+$/.exec(file)
    if (blob) return { oid, blobOid: blob[1] ?? '' }
    // Gone after this commit deleted it; anything else (a path it never wrote) the slow way.
    const deleted = changes.some((c) => c.path === path && c.content === null)
    if (file === `HEAD:${path} missing` && deleted) return { oid, blobOid: '' }
    return slow()
  }

  private async moveUnlocked(
    space: string,
    dir: string,
    args: {
      from: string
      to: string
      author: Author
      extraChanges: ((headOid: string) => Promise<Change[]>) | undefined
      via?: string | undefined
    },
  ): Promise<{ oid: string }> {
    const { from, to, author } = args
    for (let attempt = 1; attempt <= MAX_PUSH_ATTEMPTS; attempt++) {
      await this.catchUp(space, dir)
      const before = await this.revParse(dir, 'HEAD')
      const source = await this.treeEntry(dir, 'HEAD', from)
      if (before === null || source === null) {
        throw new HotsauceError('not_found', `${from} not found in ${space}`)
      }
      if ((await this.treeEntry(dir, 'HEAD', to)) !== null) {
        throw new HotsauceError('conflict', `${to} already exists in ${space}`)
      }

      // Every file that moves; a folder moves all the files under it.
      const files = source.type === 'tree' ? await this.treeFilesUnder(dir, from) : [source]
      if (!files.every(isRegularFile)) {
        throw new HotsauceError('bad_request', `${from} is or contains a symlink or submodule`)
      }
      await assertSafeWorktreePath(dir, from, source.type === 'tree' ? 'dir' : 'file')
      await assertSafeWorktreePath(dir, to)
      const extra = (await args.extraChanges?.(before)) ?? []
      const moving = (path: string) =>
        [from, to].some((p) => path === p || path.startsWith(`${p}/`))
      const normalized = extra.map((c) => ({ path: normalizeRepoPath(c.path), content: c.content }))
      if (normalized.some((c) => moving(c.path))) {
        throw new HotsauceError('bad_request', `Extra changes can't touch ${from} or ${to}`)
      }

      // A file renamed into markdown is checked as a new one; a markdown file keeps what it had.
      // Before anything moves, so a refusal leaves the clone as it was.
      if (this.guardMarkdown) {
        for (const file of files) {
          const newPath = to + file.path.slice(from.length)
          if (isMarkdownPath(newPath) && !isMarkdownPath(file.path)) {
            this.guardMarkdown(newPath, await this.blobContent(dir, file.oid), null)
          }
        }
      }

      await mkdir(dirname(join(dir, to)), { recursive: true })
      await this.git(dir, ['mv', '--', from, to])
      const markdown = files.filter((f) =>
        (to + f.path.slice(from.length)).toLowerCase().endsWith('.md'),
      )
      for (let i = 0; i < markdown.length; i += MOVE_READ_BATCH) {
        const chunk = markdown.slice(i, i + MOVE_READ_BATCH)
        // Read through git by oid, never the work tree, so a planted symlink can't redirect the
        // read: one `cat-file --batch` per chunk, and anything it misses (or a batch too big to
        // read at once) read on its own, as before.
        const blobs = await this.readBlobsBatch(
          space,
          chunk.map((f) => f.oid),
        ).catch(() => new Map<string, string>())
        const rewrites: Change[] = []
        for (const file of chunk) {
          const newPath = to + file.path.slice(from.length)
          const text = blobs.get(file.oid) ?? (await this.blobContent(dir, file.oid))
          const rewritten =
            source.type === 'tree'
              ? this.rewriteLinks(text, file.path, newPath, { from, to }, space)
              : this.rewriteLinks(text, file.path, newPath, undefined, space)
          if (rewritten !== text) rewrites.push({ path: newPath, content: rewritten })
        }
        if (rewrites.length > 0) await this.writeChanges(dir, rewrites)
      }
      if (normalized.length > 0) await this.writeChanges(dir, normalized)
      await this.git(
        dir,
        [
          'commit',
          '--quiet',
          '--no-verify',
          '-m',
          withVia(`hotsauce: move "${from}" to "${to}"`, args.via),
        ],
        { GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email },
      )

      if ((await this.pushMain(space, dir)) === 'rejected') {
        await this.git(dir, ['reset', '--quiet', '--hard', before])
        continue
      }
      return { oid: (await this.revParse(dir, 'HEAD')) ?? '' }
    }
    throw new HotsauceError('push_failed', `Push to origin was rejected ${MAX_PUSH_ATTEMPTS} times`)
  }

  /**
   * Brings local main up to origin/main: fast-forward when behind; rebase when local has unpushed
   * commits (an earlier push failed). A file that conflicts during the rebase keeps our version on
   * a conflict branch and takes theirs on main. If main was rewritten on the host (it no longer
   * contains what we last fetched), the host wins and only commits we never pushed are replayed.
   *
   * Returns both heads when main was already level with origin/main after the fetch (nothing
   * moved), so a caller can skip reading them again; otherwise null. `known` is origin/main as the
   * caller just read it under the same lock, to save a read.
   */
  private async catchUp(
    space: string,
    dir: string,
    opts: { known?: string | null } = {},
  ): Promise<{ local: string; remote: string } | null> {
    // origin/main as of our last fetch or push: everything after it on HEAD is unpushed.
    const known = opts.known !== undefined ? opts.known : await this.revParse(dir, ORIGIN_MAIN)
    try {
      await this.git(dir, ['fetch', '--quiet', 'origin', `+${MAIN}:${ORIGIN_MAIN}`])
    } catch (err) {
      // An empty remote has no main yet; our first push creates it.
      if (err instanceof GitError && err.stderr.includes("couldn't find remote ref")) return null
      throw loggedError('host_error', `Could not fetch ${space} from the Git host`, err)
    }

    const [local, remote] = await this.revParsePair(dir, 'HEAD', ORIGIN_MAIN)
    if (remote === null) return null
    if (local === remote) return { local, remote }
    if (local === null || (await this.isAncestor(dir, local, remote))) {
      await this.git(dir, ['reset', '--quiet', '--hard', ORIGIN_MAIN])
      return null
    }
    // A force-push dropped commits we had fetched. Someone removed them on purpose, so pushing
    // them back (or rebasing them onto the new main) would undo that.
    const rewrittenSince =
      known !== null && !(await this.isAncestor(dir, known, remote)) ? known : null
    if (rewrittenSince === local) {
      await this.git(dir, ['reset', '--quiet', '--hard', ORIGIN_MAIN])
      return null
    }
    if (rewrittenSince === null && (await this.isAncestor(dir, remote, local))) {
      return null // only unpushed commits; push sends them
    }

    await this.rebaseStep(
      dir,
      rewrittenSince === null
        ? ['rebase', '--quiet', ORIGIN_MAIN]
        : ['rebase', '--quiet', '--onto', ORIGIN_MAIN, rewrittenSince],
    )
    for (let step = 0; this.rebaseInProgress(dir); step++) {
      if (step >= MAX_REBASE_STEPS)
        throw new HotsauceError('internal', `Rebase of ${space} stalled`)
      const unmerged = await this.unmergedStages(dir)
      if (unmerged.size === 0) {
        await this.rebaseStep(dir, [
          'rebase',
          (await this.hasStagedChanges(dir)) ? '--continue' : '--skip',
        ])
        continue
      }
      const author = await this.rebasingAuthor(dir)
      for (const [path, stages] of unmerged) {
        // In a rebase, stage 2 is the upstream side (theirs, for us) and stage 3 is the local
        // commit being replayed (ours).
        if (stages.ours) {
          const ours = await this.blobContent(dir, stages.ours)
          await this.branchConflictUnlocked(dir, path, ours, author)
        }
        if (stages.theirs) {
          await this.git(dir, ['checkout', '--ours', '--', path])
          await this.git(dir, ['add', '--', path])
        } else {
          await this.git(dir, ['rm', '--quiet', '--', path])
        }
      }
      await this.rebaseStep(dir, ['rebase', '--continue'])
    }
    return null
  }

  /**
   * Pushes main when local is ahead of origin/main. 'rejected' means someone else pushed first.
   * `known` is either catchUp's report that both heads were just read equal (nothing to push or
   * read), or `ahead`: a commit was just made on main, so there is something to push. With
   * `lease`, the push lands only while the host's main is still that commit (`--force-with-lease`;
   * main here descends from it, so what lands is a fast-forward), and is 'rejected' otherwise.
   */
  private async pushMain(
    space: string,
    dir: string,
    known?: { local: string; remote: string } | { ahead: true; lease?: string },
  ): Promise<'pushed' | 'rejected'> {
    if (!(known && 'ahead' in known)) {
      if (known && known.local === known.remote) return 'pushed'
      const local = await this.revParse(dir, 'HEAD')
      if (local === null || local === (await this.revParse(dir, ORIGIN_MAIN))) return 'pushed'
    }
    await this.beforePush?.(space)
    const lease = known && 'lease' in known ? [`--force-with-lease=${MAIN}:${known.lease}`] : []
    try {
      await this.git(dir, ['push', '--porcelain', ...lease, 'origin', `${MAIN}:${MAIN}`])
      return 'pushed'
    } catch (err) {
      // --porcelain marks each rejected ref with a leading "!" (non-fast-forward, a lease the
      // host's main no longer matches, or a ref lock lost to a concurrent push).
      if (err instanceof GitError && /^!\t/m.test(err.stdout)) return 'rejected'
      throw loggedError('push_failed', `Could not push ${space} to the Git host`, err)
    }
  }

  private async branchConflictUnlocked(
    dir: string,
    path: string,
    content: string,
    author: Author,
  ): Promise<string> {
    const ref = `${CONFLICT_PREFIX}${ulid()}`
    const tmp = await mkdtemp(join(tmpdir(), 'hotsauce-conflict-'))
    try {
      const contentFile = join(tmp, 'content')
      await writeFile(contentFile, content)
      const blob = (
        await this.git(dir, ['hash-object', '-w', '--no-filters', '--', contentFile])
      ).trim()

      // Build the commit in a scratch index so the work tree and the real index are untouched.
      const indexEnv = { GIT_INDEX_FILE: join(tmp, 'index') }
      const parent = await this.revParse(dir, 'HEAD')
      if (parent !== null) await this.git(dir, ['read-tree', parent], indexEnv)
      // Keep the executable bit if the file had one; anything else (a symlink) becomes a plain file.
      const existing = parent === null ? null : await this.treeEntry(dir, parent, path)
      const mode = existing?.mode === '100755' ? '100755' : '100644'
      await this.git(
        dir,
        ['update-index', '--add', '--cacheinfo', `${mode},${blob},${path}`],
        indexEnv,
      )
      const tree = (await this.git(dir, ['write-tree'], indexEnv)).trim()
      const message = `hotsauce: conflict on "${path}"\n\n${CONFLICT_PATH_TRAILER}: ${path}`
      const commit = (
        await this.git(
          dir,
          ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', message],
          { GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email },
        )
      ).trim()
      await this.git(dir, ['update-ref', ref, commit])
      this.conflictRefsChanged(dir)
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }

    try {
      await this.git(dir, ['push', '--quiet', 'origin', `${ref}:${ref}`])
    } catch (err) {
      // The ref stays in the clone, so listConflicts still shows the user's version.
      throw loggedError('push_failed', `Could not push conflict branch ${ref}`, err)
    }
    return ref
  }

  // ── helpers ──────────────────────────────────────────────────────────────

  private repoDir(space: string): string {
    return join(this.reposDir, space)
  }

  private requireClone(space: string): string {
    assertSpace(space)
    const dir = this.repoDir(space)
    // Deliberately not not_found: callers read not_found on a path as "the file was deleted".
    if (!existsSync(join(dir, '.git'))) {
      throw new HotsauceError('internal', `Space ${space} has no clone; call ensureClone first`)
    }
    return dir
  }

  /** Runs a mutation under the space lock; on failure, returns the clone to a clean state. */
  private write<T>(space: string, fn: (dir: string) => Promise<T>): Promise<T> {
    return this.locks.run(space, async () => {
      const dir = this.requireClone(space)
      try {
        return await fn(dir)
      } catch (err) {
        await this.recover(dir).catch(() => {
          // The original error is the one worth reporting; ensureClone recovers again later.
        })
        throw err
      }
    })
  }

  /**
   * At startup, before anything else touches a clone: lock files left by a git process that was
   * killed (deploy, OOM, timeout) are removed, then every clone gets the same recovery as
   * `ensureClone`. Only at startup: while running, a lock may belong to a live background git.
   */
  async recoverClones(log: (message: string) => void = console.error): Promise<void> {
    for (const space of await this.listClones()) {
      await this.locks
        .run(space, async () => {
          await removeStaleLocks(join(this.repoDir(space), '.git'))
          await this.recover(this.repoDir(space))
        })
        .catch((err) => log(`recovering ${space}: ${err instanceof Error ? err.message : err}`))
    }
  }

  /**
   * Runs `fn` while no write can touch `space`'s clone (or push to its remote): a backup copies the
   * repository in a consistent state this way.
   */
  withSpaceLocked<T>(space: string, fn: () => Promise<T>): Promise<T> {
    return this.locks.run(space, fn)
  }

  /** Waits for every queued write on every clone to finish (shutdown). */
  async drain(): Promise<void> {
    await Promise.all(
      (await this.listClones()).map((space) => this.locks.run(space, async () => {})),
    )
  }

  /**
   * Aborts a half-finished rebase and discards uncommitted work-tree changes. Commits are kept.
   */
  private async recover(dir: string): Promise<void> {
    if (this.rebaseInProgress(dir)) await this.git(dir, ['rebase', '--abort'])
    if ((await this.revParse(dir, 'HEAD')) !== null) {
      await this.git(dir, ['reset', '--quiet', '--hard', 'HEAD'])
    } else {
      await this.git(dir, ['read-tree', '--empty'])
    }
    await this.git(dir, ['clean', '-fdq'])
  }

  private git(dir: string, args: string[], env?: Record<string, string>): Promise<string> {
    // Hotsauce is the committer of everything it writes, rebased commits included.
    return runGit(dir, args, {
      GIT_COMMITTER_NAME: this.committer.name,
      GIT_COMMITTER_EMAIL: this.committer.email,
      ...env,
    })
  }

  private async revParse(dir: string, rev: string): Promise<string | null> {
    try {
      return (await this.git(dir, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`])).trim()
    } catch (err) {
      if (err instanceof GitError && err.exitCode === 1) return null
      throw err
    }
  }

  /**
   * Runs `read`, a git command on HEAD, and answers `empty` when it failed because the space has
   * no commits yet. HEAD is only checked after a failure, so a normal read is one git process.
   * Exit 128 also means a damaged repository; that error is rethrown, never read as "empty"
   * (the indexer would drop every file).
   */
  private async unlessNoCommits<T>(dir: string, empty: T, read: () => Promise<T>): Promise<T> {
    try {
      return await read()
    } catch (err) {
      if (err instanceof GitError && err.exitCode === 128 && (await this.headUnborn(dir))) {
        return empty
      }
      throw err
    }
  }

  /**
   * True when HEAD names a branch with no commits yet. Unlike `revParse`, a HEAD whose commit
   * object is missing (a damaged repository) still counts as born.
   */
  private async headUnborn(dir: string): Promise<boolean> {
    try {
      await this.git(dir, ['rev-parse', '--verify', '--quiet', 'HEAD'])
      return false
    } catch (err) {
      if (err instanceof GitError && err.exitCode === 1) return true
      throw err
    }
  }

  /**
   * Two revisions in one `git rev-parse`. That fails if either is missing (an unborn HEAD, no
   * origin/main yet), so an empty repository falls back to one read each.
   */
  private async revParsePair(
    dir: string,
    a: string,
    b: string,
  ): Promise<[string | null, string | null]> {
    try {
      const out = await this.git(dir, ['rev-parse', `${a}^{commit}`, `${b}^{commit}`, '--'])
      const [first, second] = out.split('\n').map((line) => line.trim())
      if (first && second && first !== '--' && second !== '--') return [first, second]
    } catch (err) {
      if (!(err instanceof GitError)) throw err
    }
    return [await this.revParse(dir, a), await this.revParse(dir, b)]
  }

  private async isAncestor(dir: string, ancestor: string, descendant: string): Promise<boolean> {
    try {
      await this.git(dir, ['merge-base', '--is-ancestor', ancestor, descendant])
      return true
    } catch (err) {
      if (err instanceof GitError && err.exitCode === 1) return false
      throw err
    }
  }

  /**
   * `path` at `rev` as text with its blob oid, or null unless it is a regular file there. One
   * `git cat-file --batch` reads the parent tree (for the entry's mode: symlinks and submodules
   * are not files) and the blob together; the two-process read is kept for anything unexpected.
   */
  private async textFileAt(
    dir: string,
    rev: string,
    path: string,
  ): Promise<{ content: string; blobOid: string } | null> {
    const found = await this.batchFileAt(dir, rev, path)
    if (found !== undefined) {
      return found && { content: found.content.toString('utf8'), blobOid: found.oid }
    }
    // The batch failed or answered something unexpected: read it the way it was read before.
    const entry = await this.treeEntry(dir, rev, path)
    if (entry === null || !isRegularFile(entry)) return null
    return { content: await this.git(dir, ['cat-file', 'blob', entry.oid]), blobOid: entry.oid }
  }

  /**
   * One `git cat-file --batch` over the parent tree and `path` at `rev`: the file's blob, null
   * unless it is a regular file there, or undefined when the batch failed or answered something
   * unexpected (the caller then reads it the two-process way).
   */
  private async batchFileAt(
    dir: string,
    rev: string,
    path: string,
  ): Promise<BatchObject | null | undefined> {
    return (await this.batchFilesAt(dir, rev, [path]))[0]
  }

  /** `batchFileAt` for several paths in the same one `git cat-file --batch`, in their order. */
  private async batchFilesAt(
    dir: string,
    rev: string,
    paths: readonly string[],
  ): Promise<(BatchObject | null | undefined)[]> {
    // Each path asks for its parent tree (for the entry's mode) and itself; shared names once.
    const lines: string[] = []
    const lineOf = new Map<string, number>()
    const line = (name: string) => {
      let at = lineOf.get(name)
      if (at === undefined) {
        at = lines.push(name) - 1
        lineOf.set(name, at)
      }
      return at
    }
    const asked = paths.map((path) => {
      const slash = path.lastIndexOf('/')
      const parent = slash === -1 ? '' : path.slice(0, slash)
      return {
        name: path.slice(slash + 1),
        parentAt: line(`${rev}:${parent}`),
        fileAt: line(`${rev}:${path}`),
      }
    })
    let objects: (BatchObject | null)[] | null = null
    try {
      const parsed = parseCatFileBatch(
        await runGitBatch(dir, ['cat-file', '--batch'], `${lines.join('\n')}\n`),
      )
      if (parsed.complete && parsed.objects.length === lines.length) objects = parsed.objects
    } catch (err) {
      if (!(err instanceof GitError)) throw err
    }
    return asked.map((a) =>
      objects
        ? regularFileIn(objects[a.parentAt] ?? null, a.name, objects[a.fileAt] ?? null)
        : undefined,
    )
  }

  /** The tree entry for `path` at `rev`, or null when the path or the revision does not exist. */
  private async treeEntry(dir: string, rev: string, path: string): Promise<TreeEntry | null> {
    const entry = await this.readTreeEntry(dir, rev, path)
    return entry === 'failed' ? null : entry
  }

  /** `treeEntry`, keeping apart a read git refused (exit 128: no such revision, or damage). */
  private async readTreeEntry(
    dir: string,
    rev: string,
    path: string,
  ): Promise<TreeEntry | null | 'failed'> {
    try {
      const out = await this.git(dir, ['ls-tree', '-z', '--long', rev, '--', path])
      return parseLsTree(out).find((e) => e.path === path) ?? null
    } catch (err) {
      if (err instanceof GitError && err.exitCode === 128) return 'failed'
      throw err
    }
  }

  /**
   * Reads at HEAD that one commit attempt makes several times (the base check, the merge, the
   * markdown guard and the work-tree write all look at the same file), each made once. `head` is
   * HEAD's commit (null: no commits yet, so nothing is there). Only for use under the space lock,
   * and only until something moves HEAD.
   */
  private headReads(dir: string, head: string | null): HeadReads {
    const entries = new Map<string, Promise<TreeEntry | null | 'failed'>>()
    const blobs = new Map<string, Promise<string>>()
    const read = (path: string) => {
      let entry = entries.get(path)
      if (entry === undefined) {
        entry = head === null ? Promise.resolve(null) : this.readTreeEntry(dir, head, path)
        entries.set(path, entry)
      }
      return entry
    }
    const entry = async (path: string) => {
      const found = await read(path)
      return found === 'failed' ? null : found
    }
    /** The two-process prefetch: one `ls-tree` for the paths, one batch for the texts. */
    const prefetchApart = async (raw: readonly string[], texts: readonly string[]) => {
      const paths = [...new Set(raw)].filter((p) => !entries.has(p))
      if (paths.length > 0 && head !== null) {
        const found = await this.treeEntriesAt(dir, head, paths)
        for (const path of paths) {
          const value = found === 'failed' ? 'failed' : (found.get(path) ?? null)
          entries.set(path, Promise.resolve(value))
        }
      }
      const oids: string[] = []
      for (const path of new Set(texts)) {
        const e = await read(path)
        if (e !== 'failed' && e !== null && isRegularFile(e) && !blobs.has(e.oid)) oids.push(e.oid)
      }
      if (oids.length === 0) return
      // Whatever the batch misses (or a batch that fails) is read on its own by `blob`.
      const batch = await this.blobsBatch(dir, oids).catch((err: unknown) => {
        if (err instanceof GitError) return new Map<string, string>()
        throw err
      })
      for (const [oid, text] of batch) blobs.set(oid, Promise.resolve(text))
    }
    return {
      entry,
      blob: async (path) => {
        const found = await entry(path)
        if (found === null || !isRegularFile(found)) return null
        let content = blobs.get(found.oid)
        if (content === undefined) {
          content = this.blobContent(dir, found.oid)
          blobs.set(found.oid, content)
        }
        return { blobOid: found.oid, content: await content }
      },
      known: async (paths) => {
        if (!paths.every((p) => entries.has(p))) return null
        const found = await Promise.all(paths.map(read))
        return found.includes('failed') ? null : (found as (TreeEntry | null)[])
      },
      prefetch: async (raw, rawTexts) => {
        const texts = [...new Set(rawTexts)]
        const paths = [...new Set([...raw, ...texts])].filter((p) => !entries.has(p))
        if (head === null) {
          for (const path of paths) entries.set(path, Promise.resolve(null))
          return
        }
        // One `cat-file --batch`: each new path's parent tree (its entry: mode and oid) and, for
        // texts, the path itself; texts already read only as entries are asked for by blob id.
        const lines: string[] = []
        const lineOf = new Map<string, number>()
        const line = (name: string) => {
          let at = lineOf.get(name)
          if (at === undefined) {
            at = lines.push(name) - 1
            lineOf.set(name, at)
          }
          return at
        }
        const wantsText = new Set(texts)
        const asked = paths.map((path) => {
          const slash = path.lastIndexOf('/')
          const parent = slash === -1 ? '' : path.slice(0, slash)
          const up = parent.lastIndexOf('/')
          return {
            path,
            name: path.slice(slash + 1),
            parent,
            parentName: parent.slice(up + 1),
            parentAt: line(`${head}:${parent}`),
            // The grandparent tree tells a folder that isn't there from one git can't read.
            grandAt: slash === -1 ? -1 : line(`${head}:${up === -1 ? '' : parent.slice(0, up)}`),
            fileAt: wantsText.has(path) ? line(`${head}:${path}`) : -1,
          }
        })
        const byOid: number[] = []
        for (const path of texts) {
          if (!entries.has(path)) continue
          const e = await read(path)
          if (e !== 'failed' && e !== null && isRegularFile(e) && !blobs.has(e.oid)) {
            byOid.push(line(e.oid))
          }
        }
        if (lines.length === 0) return
        let objects: (BatchObject | null)[] | null = null
        try {
          const parsed = parseCatFileBatch(
            await runGitBatch(dir, ['cat-file', '--batch'], `${lines.join('\n')}\n`),
          )
          if (parsed.complete && parsed.objects.length === lines.length) objects = parsed.objects
        } catch (err) {
          if (!(err instanceof GitError)) throw err
        }
        if (objects === null) return prefetchApart(raw, texts)
        const keep = (object: BatchObject | null | undefined) => {
          if (object?.type === 'blob' && !blobs.has(object.oid)) {
            blobs.set(object.oid, Promise.resolve(object.content.toString('utf8')))
          }
        }
        const unclear: string[] = []
        for (const a of asked) {
          const parent = objects[a.parentAt] ?? null
          if (parent === null) {
            // No folder at HEAD: the path is absent if the folder above doesn't list it as one. A
            // folder it lists that git can't read is damage: 'failed', so `known` is null and
            // callers read the way they did before. Anything less clear is read with `ls-tree`.
            const grand = a.grandAt === -1 ? null : (objects[a.grandAt] ?? null)
            const listed = grand === null ? undefined : entryIn(grand, a.parent, a.parentName)
            if (listed === undefined) unclear.push(a.path)
            else entries.set(a.path, Promise.resolve(listed?.type === 'tree' ? 'failed' : null))
            continue
          }
          const found = entryIn(parent, a.path, a.name)
          if (found === undefined) {
            unclear.push(a.path)
            continue
          }
          entries.set(a.path, Promise.resolve(found))
          const object = a.fileAt === -1 ? null : objects[a.fileAt]
          if (found && isRegularFile(found) && object?.oid === found.oid) keep(object)
        }
        for (const at of byOid) keep(objects[at])
        // A tree this doesn't parse: those paths are read the way they were read before.
        if (unclear.length > 0)
          await prefetchApart(
            unclear,
            texts.filter((t) => unclear.includes(t)),
          )
      },
    }
  }

  /**
   * The entry at `rev` for each of `paths` that exists there, from one `ls-tree` per 200 paths,
   * matched exactly as `readTreeEntry` does; 'failed' when git refused the read (exit 128: no such
   * revision, or damage). `-t` lists a folder that is itself one of the paths even when another
   * path is inside it, as a read of that path alone would.
   */
  private async treeEntriesAt(
    dir: string,
    rev: string,
    paths: readonly string[],
  ): Promise<Map<string, TreeEntry> | 'failed'> {
    const wanted = new Set(paths)
    const out = new Map<string, TreeEntry>()
    try {
      for (let i = 0; i < paths.length; i += 200) {
        const chunk = paths.slice(i, i + 200)
        const ls = await this.git(dir, ['ls-tree', '-t', '-z', '--long', rev, '--', ...chunk])
        for (const e of parseLsTree(ls)) if (wanted.has(e.path)) out.set(e.path, e)
      }
    } catch (err) {
      if (err instanceof GitError && err.exitCode === 128) return 'failed'
      throw err
    }
    return out
  }

  private async blobContent(dir: string, oid: string): Promise<string> {
    try {
      return await this.git(dir, ['cat-file', 'blob', oid])
    } catch (err) {
      if (err instanceof GitError && err.exitCode === 128) {
        throw new HotsauceError('bad_request', `Unknown blob ${oid}`)
      }
      throw err
    }
  }

  private async treeFilesUnder(dir: string, folder: string): Promise<TreeEntry[]> {
    const out = await this.git(dir, ['ls-tree', '-r', '-z', '--long', 'HEAD', '--', folder])
    return parseLsTree(out).filter((e) => e.path.startsWith(`${folder}/`))
  }

  /**
   * The only place Hotsauce writes into a work tree; every path is re-checked here. `atHead`
   * answers for paths this attempt already read at HEAD.
   */
  private async writeChanges(dir: string, changes: Change[], atHead?: HeadReads): Promise<void> {
    await this.checkChanges(dir, changes, atHead)
    await this.stageChanges(dir, changes)
  }

  /** `writeChanges`'s checks, which write nothing: every path, and what HEAD has there. */
  private async checkChanges(dir: string, changes: Change[], atHead?: HeadReads): Promise<void> {
    const paths = changes.map((c) => c.path)
    for (const path of paths) assertRepoPath(path)
    const known = (await atHead?.known(paths)) ?? null
    if (known !== null || (await this.revParse(dir, 'HEAD')) !== null) {
      const entries =
        known ??
        parseLsTree(await this.git(dir, ['ls-tree', '-z', '--long', 'HEAD', '--', ...paths]))
      const notFile = entries.find((e) => e !== null && paths.includes(e.path) && !isRegularFile(e))
      if (notFile) {
        throw new HotsauceError(
          'bad_request',
          `Refusing to write ${notFile.path}: not a regular file`,
        )
      }
    }
    for (const path of paths) await assertSafeWorktreePath(dir, path)
  }

  /** Writes `changes` into the work tree and stages them; only after `checkChanges`. */
  private async stageChanges(dir: string, changes: Change[]): Promise<void> {
    const written: string[] = []
    const deleted: string[] = []
    for (const change of changes) {
      const file = join(dir, change.path)
      if (change.content === null) {
        await rm(file, { force: true })
        deleted.push(change.path)
      } else {
        await mkdir(dirname(file), { recursive: true })
        await writeFile(file, change.content)
        written.push(change.path)
      }
    }
    if (written.length > 0) await this.git(dir, ['add', '--', ...written])
    if (deleted.length > 0) {
      await this.git(dir, ['rm', '--quiet', '--cached', '--ignore-unmatch', '--', ...deleted])
    }
  }

  /**
   * Create only (`commit`'s `createOnly`): each change whose path HEAD already has, or an earlier
   * change here writes, is refused, or moved to the first free `name-N.ext` (from 2) in its folder.
   * Every path is read in one `ls-tree` (which the markdown guard and the write then reuse); a
   * folder is listed only when one of its names is taken.
   */
  private async claimNewPaths(
    dir: string,
    changes: Change[],
    atHead: HeadReads,
    mode: 'refuse' | 'rename',
  ): Promise<Change[]> {
    await atHead.prefetch(
      changes.map((c) => c.path),
      [],
    )
    const used = new Set<string>()
    const folders = new Map<string, Promise<Set<string>>>()
    const out: Change[] = []
    for (const change of changes) {
      let path = change.path
      if (used.has(path) || (await atHead.entry(path)) !== null) {
        if (mode === 'refuse') throw new HotsauceError('conflict', `${path} already exists`)
        const slash = path.lastIndexOf('/')
        const folder = slash === -1 ? '' : path.slice(0, slash + 1)
        let listed = folders.get(folder)
        if (listed === undefined) {
          listed = this.namesAtHead(dir, folder)
          folders.set(folder, listed)
        }
        const taken = await listed
        const name = path.slice(folder.length)
        const dot = name.lastIndexOf('.')
        const stem = dot > 0 ? name.slice(0, dot) : name
        const ext = dot > 0 ? name.slice(dot) : ''
        for (let n = 2; ; n++) {
          const candidate = `${folder}${stem}-${n}${ext}`
          if (!used.has(candidate) && !taken.has(candidate)) {
            path = candidate
            break
          }
        }
      }
      used.add(path)
      out.push(path === change.path ? change : { path, content: change.content })
    }
    return out
  }

  /** Every path directly in `folder` (`''` or ending in `/`) at HEAD; none when HEAD is unborn. */
  private async namesAtHead(dir: string, folder: string): Promise<Set<string>> {
    try {
      const out = await this.git(dir, ['ls-tree', '-z', '--name-only', 'HEAD', '--', folder || '.'])
      return new Set(out.split('\0').filter((p) => p !== ''))
    } catch (err) {
      if (err instanceof GitError && err.exitCode === 128) return new Set()
      throw err
    }
  }

  /** Runs `guardMarkdown` on each markdown file about to be written, against the path at HEAD. */
  private async guard(
    changes: Change[],
    atHead: HeadReads,
    copiedFrom?: Map<string, string | null>,
  ): Promise<void> {
    if (!this.guardMarkdown) return
    const checked = changes.filter(
      (c) => c.content !== null && isMarkdownPath(c.path) && !copiedFrom?.has(c.path),
    )
    // Every path this commit writes, read at HEAD at once: the markdown checked below, and what
    // `writeChanges` checks next (via `known`).
    await atHead.prefetch(
      changes.map((c) => c.path),
      checked.map((c) => c.path),
    )
    for (const change of changes) {
      if (change.content === null || !isMarkdownPath(change.path)) continue
      const text =
        typeof change.content === 'string'
          ? change.content
          : Buffer.from(change.content).toString('utf8')
      const previous = copiedFrom?.has(change.path)
        ? (copiedFrom.get(change.path) ?? null)
        : ((await atHead.blob(change.path))?.content ?? null)
      this.guardMarkdown(change.path, text, previous)
    }
  }

  private async hasStagedChanges(dir: string): Promise<boolean> {
    try {
      await this.git(dir, ['diff', '--cached', '--quiet'])
      return false
    } catch (err) {
      if (err instanceof GitError && err.exitCode === 1) return true
      throw err
    }
  }

  private async mergeFile(
    dir: string,
    ours: string,
    base: string,
    theirs: string,
  ): Promise<{ clean: boolean; text: string }> {
    const tmp = await mkdtemp(join(tmpdir(), 'hotsauce-merge-'))
    try {
      const files = {
        ours: join(tmp, 'ours'),
        base: join(tmp, 'base'),
        theirs: join(tmp, 'theirs'),
      }
      await Promise.all([
        writeFile(files.ours, ours),
        writeFile(files.base, base),
        writeFile(files.theirs, theirs),
      ])
      try {
        const text = await this.git(dir, ['merge-file', '-p', files.ours, files.base, files.theirs])
        return { clean: true, text }
      } catch (err) {
        // Exit status 1..127 is the number of conflicts; anything else is a real failure.
        if (
          err instanceof GitError &&
          err.exitCode !== null &&
          err.exitCode > 0 &&
          err.exitCode < 128
        ) {
          return { clean: false, text: err.stdout }
        }
        throw err
      }
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  }

  private async diffNames(
    dir: string,
    before: string | null,
    after: string | null,
  ): Promise<string[]> {
    if (after === null || before === after) return []
    const out =
      before === null
        ? await this.git(dir, ['ls-tree', '-r', '-z', '--name-only', after])
        : await this.git(dir, ['diff', '--name-only', '-z', '--no-renames', before, after])
    return out.split('\0').filter(Boolean)
  }

  private rebaseInProgress(dir: string): boolean {
    return (
      existsSync(join(dir, '.git', 'rebase-merge')) || existsSync(join(dir, '.git', 'rebase-apply'))
    )
  }

  /** Runs a rebase command; stopping on a conflict is expected, any other failure is not. */
  private async rebaseStep(dir: string, args: string[]): Promise<void> {
    try {
      await this.git(dir, args)
    } catch (err) {
      if (!this.rebaseInProgress(dir)) throw err
    }
  }

  private async unmergedStages(
    dir: string,
  ): Promise<Map<string, { ours?: string; theirs?: string }>> {
    const out = await this.git(dir, ['ls-files', '--unmerged', '-z'])
    const stages = new Map<string, { ours?: string; theirs?: string }>()
    for (const line of out.split('\0').filter(Boolean)) {
      const match = /^\d+ ([0-9a-f]+) (\d)\t(.*)$/s.exec(line)
      if (!match) continue
      const [, oid = '', stage, path = ''] = match
      const entry = stages.get(path) ?? {}
      if (stage === '2') entry.theirs = oid
      if (stage === '3') entry.ours = oid
      stages.set(path, entry)
    }
    return stages
  }

  private async rebasingAuthor(dir: string): Promise<Author> {
    const out = await this.git(dir, ['log', '-1', '--format=%an%x1f%ae', 'REBASE_HEAD'])
    const [name = '', email = ''] = out.trim().split('\x1f')
    return name && email ? { name, email } : this.committer
  }
}

type BatchObject = { oid: string; type: string; content: Buffer }

/**
 * Parses `git cat-file --batch` output: one object per input line, null for a missing (or
 * ambiguous) name. `complete` is false when the output stopped short of a full object.
 */
function parseCatFileBatch(buf: Buffer): { objects: (BatchObject | null)[]; complete: boolean } {
  const objects: (BatchObject | null)[] = []
  let pos = 0
  while (pos < buf.length) {
    const nl = buf.indexOf(0x0a, pos)
    if (nl === -1) return { objects, complete: false }
    const header = buf.subarray(pos, nl).toString('utf8')
    pos = nl + 1
    // `<name> missing` repeats the name asked for, which may contain spaces.
    if (header.endsWith(' missing') || header.endsWith(' ambiguous')) {
      objects.push(null)
      continue
    }
    const [oid = '', type = '', rawSize = ''] = header.split(' ')
    const size = Number(rawSize)
    if (!oid || !Number.isInteger(size) || size < 0 || pos + size > buf.length) {
      return { objects, complete: false }
    }
    objects.push({ oid, type, content: buf.subarray(pos, pos + size) })
    // Each object payload is followed by a trailing LF.
    pos += size + 1
  }
  return { objects, complete: true }
}

/** Tree entry modes git writes; anything else sends readFile down the two-process read. */
const DIR_MODE = '40000'
const GITLINK_MODE = '160000'
const FILE_MODES = new Set(['100644', '100755'])

/**
 * Given a parent tree object and the object at `<parent>/<name>` from one batch read: the file's
 * blob, null when it isn't a regular file there, or undefined when the answer looks wrong.
 */
function regularFileIn(
  parent: BatchObject | null,
  name: string,
  object: BatchObject | null,
): BatchObject | null | undefined {
  // No such revision or parent folder, or the parent is a file or a symlink.
  if (parent === null || parent.type !== 'tree') return null
  // A hex oid names the object format: 40 digits for SHA-1, 64 for SHA-256.
  const entry = treeEntryNamed(parent.content, name, parent.oid.length / 2)
  if (entry === undefined) return undefined
  if (entry === null) return null
  if (entry.mode === SYMLINK_MODE || entry.mode === GITLINK_MODE || entry.mode === DIR_MODE) {
    return null
  }
  if (!FILE_MODES.has(entry.mode)) return undefined
  if (object === null || object.type !== 'blob' || object.oid !== entry.oid) return undefined
  return object
}

/**
 * The tree entry for `path` (called `name` in its parent folder) from that folder's tree object,
 * as `ls-tree --long` would list it (size left out): null when the folder or the name isn't
 * there, or undefined when the tree doesn't parse.
 */
function entryIn(
  parent: BatchObject | null,
  path: string,
  name: string,
): TreeEntry | null | undefined {
  // No such folder, or it is a file, a symlink or a submodule.
  if (parent === null || parent.type !== 'tree') return null
  const entry = treeEntryNamed(parent.content, name, parent.oid.length / 2)
  if (!entry) return entry
  if (entry.mode === DIR_MODE)
    return { mode: '040000', type: 'tree', oid: entry.oid, size: null, path }
  if (entry.mode === GITLINK_MODE)
    return { mode: entry.mode, type: 'commit', oid: entry.oid, size: null, path }
  if (FILE_MODES.has(entry.mode) || entry.mode === SYMLINK_MODE) {
    return { mode: entry.mode, type: 'blob', oid: entry.oid, size: null, path }
  }
  return undefined
}

/**
 * The entry called `name` in a raw tree object (`<mode> <name>\0<oid bytes>` repeated), null when
 * there is none, or undefined when the tree doesn't parse.
 */
function treeEntryNamed(
  tree: Buffer,
  name: string,
  oidBytes: number,
): { mode: string; oid: string } | null | undefined {
  if (oidBytes !== 20 && oidBytes !== 32) return undefined
  const wanted = Buffer.from(name, 'utf8')
  let pos = 0
  while (pos < tree.length) {
    const space = tree.indexOf(0x20, pos)
    const nul = space === -1 ? -1 : tree.indexOf(0x00, space + 1)
    if (nul === -1 || nul + 1 + oidBytes > tree.length) return undefined
    if (tree.subarray(space + 1, nul).equals(wanted)) {
      return {
        mode: tree.toString('latin1', pos, space),
        oid: tree.toString('hex', nul + 1, nul + 1 + oidBytes),
      }
    }
    pos = nul + 1 + oidBytes
  }
  return null
}

function parseLsTree(out: string): TreeEntry[] {
  const entries: TreeEntry[] = []
  for (const line of out.split('\0')) {
    // <mode> SP <type> SP <oid> SP+ <size or -> TAB <path>
    const match = /^(\d+) (\w+) ([0-9a-f]+) +(\S+)\t(.*)$/s.exec(line)
    if (!match) continue
    const [, mode = '', type = '', oid = '', size = '-', path = ''] = match
    entries.push({ mode, type, oid, size: size === '-' ? null : Number(size), path })
  }
  return entries
}

/** A blob that is not a symlink. Submodules (commits) and trees are not files either. */
function isRegularFile(e: TreeEntry): boolean {
  return e.type === 'blob' && e.mode !== SYMLINK_MODE
}

function isSpaceName(name: string): boolean {
  try {
    assertSpace(name)
    return true
  } catch {
    return false
  }
}

function isValidRepoPath(path: string): boolean {
  try {
    assertRepoPath(path)
    return true
  } catch {
    return false
  }
}

function fileEntry(path: string, e: TreeEntry): Entry {
  return e.size === null
    ? { path, type: 'file', oid: e.oid }
    : { path, type: 'file', size: e.size, oid: e.oid }
}

function conflictPathFromMessage(message: string): string | null {
  const match = /^(?:Hotsauce|Hearth)-Conflict-Path: (.+)$/m.exec(message)
  return match?.[1]?.trim() ?? null
}

/**
 * Git's output names server paths and remote URLs, so it goes to the server log in full and
 * clients get `message` alone.
 */
function loggedError(code: ErrorCode, message: string, cause: unknown): HotsauceError {
  console.error(`${message}:`, cause)
  return new HotsauceError(code, message)
}

function committedOid(result: CommitResult): string {
  if (result.status === 'conflict') {
    throw new HotsauceError('internal', 'Unexpected conflict while moving across spaces')
  }
  return result.oid
}

/** `index.lock`, `HEAD.lock`, `packed-refs.lock`, `config.lock` and any lock under `refs/`. */
async function removeStaleLocks(gitDir: string): Promise<void> {
  const top = ['index.lock', 'HEAD.lock', 'packed-refs.lock', 'config.lock', 'ORIG_HEAD.lock']
  await Promise.all(top.map((name) => rm(join(gitDir, name), { force: true })))
  let refs: string[]
  try {
    refs = await readdir(join(gitDir, 'refs'), { recursive: true })
  } catch {
    return
  }
  await Promise.all(
    refs
      .filter((r) => r.endsWith('.lock'))
      .map((r) => rm(join(gitDir, 'refs', r), { force: true })),
  )
}

const isMarkdownPath = (path: string) => path.toLowerCase().endsWith('.md')
