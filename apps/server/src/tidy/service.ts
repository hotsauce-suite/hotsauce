// Tidy suggestions (docs/PLAN-tidy.md): each of Links, Tasks and Files notices its own clutter for
// the member asking, and puts it away only when they confirm. Links are archived (marked done);
// tasks and duplicate files go to the trash. Every batch is written to the member's
// `.hearth/tidy.json` with where each item went, so "Bring back" works for 30 days.

import {
  duplicateFiles,
  isSnoozed,
  newId,
  parseTidyFile,
  plainWikiLinks,
  pruneTidyFile,
  serializeTidyFile,
  snoozeUntil,
  staleLinks,
  staleTasks,
  TIDY_PATH,
  TIDY_SHOW_FROM,
  type TidyApp,
  type TidyFile,
  type TidyRef,
  type TidyRun,
  type TidyRunItem,
  tidyLabel,
  tidyVerb,
} from '@hotsauce/format'
import type { Principal } from '../auth/index.js'
import { HotsauceError } from '../errors.js'
import type { Files } from '../files/index.js'
import type { HeadFileCache } from '../git/head-file-cache.js'
import { formatCommitMessage, type GitStore } from '../git/index.js'
import { KeyedMutex } from '../git/mutex.js'
import type { Links } from '../links/index.js'
import type { SpaceService } from '../spaces/index.js'
import type { Syncer } from '../sync/index.js'
import type { Tasks } from '../tasks/index.js'

const WRITE_ATTEMPTS = 3
/** Links read to look for stale ones (the member's own unread saves). */
const LINK_LIMIT = 1000

export interface TidyItemView extends TidyRef {
  title: string
  /** "Saved Oct 2", "Made Sep 30", "Copy of Plan.pdf, uploaded Nov 4". */
  detail: string
}

export interface TidySuggestion {
  app: TidyApp
  /** "14 pages unread for 2 months"; "" when there is nothing. */
  label: string
  /** "Archive" or "Move to Trash". */
  verb: string
  items: TidyItemView[]
  /** Whether the quiet line shows at the top of the app (5 or more, and not "Not now"). */
  show: boolean
}

export interface TidyRunView {
  id: string
  app: TidyApp
  at: string
  label: string
  count: number
  undone: boolean
}

export interface TidyResult {
  run: TidyRunView
  /** Items that weren't put away (gone or changed meanwhile). */
  skipped: number
}

export interface TidyDeps {
  git: Pick<GitStore, 'readFile' | 'commit'>
  spaces: Pick<SpaceService, 'visibleSpaces'>
  syncer: Pick<Syncer, 'afterHeadChanged'>
  links: Pick<Links, 'list' | 'update'>
  tasks: Pick<Tasks, 'list' | 'remove' | 'restoreFromTrash' | 'hasComments'>
  /** Null when Files isn't set up: its suggestion is always empty. */
  files: Pick<Files, 'available' | 'all' | 'remove' | 'restoreFromTrash'> | null
  now?: () => Date
  log?: (message: string) => void
  /** Saves the git read when a page asks for suggestions; writes still read from git. */
  cache?: HeadFileCache
}

export class Tidy {
  readonly #d: TidyDeps
  readonly #now: () => Date
  readonly #log: (message: string) => void
  readonly #lock = new KeyedMutex()

  constructor(deps: TidyDeps) {
    this.#d = deps
    this.#now = deps.now ?? (() => new Date())
    this.#log = deps.log ?? console.error
  }

  /** R3: what the app would put away for this member now. */
  async suggest(principal: Principal, app: TidyApp): Promise<TidySuggestion> {
    const items = await this.#candidates(principal, app)
    let snoozed = false
    const personal = await this.#personalOrNull(principal)
    if (personal) snoozed = isSnoozed(await this.#readForView(personal), app, this.#now())
    return {
      app,
      label: items.length > 0 ? tidyLabel(app, items.length) : '',
      verb: tidyVerb(app),
      items,
      show: items.length >= TIDY_SHOW_FROM && !snoozed,
    }
  }

  /**
   * R4: puts away the items the member confirmed. Only items that still match the rule go, so a
   * page opened or a task given a date since the list was shown stays. One batch is recorded.
   */
  async apply(
    principal: Principal,
    app: TidyApp,
    refs: TidyRef[],
    via?: string,
  ): Promise<TidyResult> {
    const personal = await this.#personal(principal)
    return this.#lock.run(principal.email, async () => {
      const current = new Map(
        (await this.#candidates(principal, app)).map((i) => [key(i), i] as const),
      )
      const wanted = [...new Map(refs.map((r) => [key(r), r])).values()]
      const done: TidyRunItem[] = []
      for (const ref of wanted) {
        const item = current.get(key(ref))
        if (!item) continue
        try {
          const trash = await this.#putAway(principal, app, item, via)
          if (trash === false) continue
          done.push({
            space: item.space,
            id: item.id,
            title: item.title,
            ...(trash ? { trash } : {}),
          })
        } catch (err) {
          // One that moved or changed meanwhile is simply left; the rest still go.
          if (!isSkippable(err)) throw err
        }
      }
      const run: TidyRun = { id: newId(), app, at: this.#now().toISOString(), items: done }
      if (done.length > 0) {
        await this.#write(principal, personal, `${done.length} ${app}`, (file) => ({
          ...file,
          runs: [run, ...file.runs],
        }))
      }
      return { run: runView(run), skipped: wanted.length - done.length }
    })
  }

  /** R5: brings a batch back. Items that can't come back (deleted for good meanwhile) are left. */
  async undo(principal: Principal, runId: string, via?: string): Promise<TidyResult> {
    const personal = await this.#personal(principal)
    return this.#lock.run(principal.email, async () => {
      const { file } = await this.#readFile(personal)
      const run = file.runs.find((r) => r.id === runId)
      if (!run) throw new HotsauceError('not_found', 'That tidy-up is no longer kept')
      if (run.undone) return { run: runView(run), skipped: 0 }
      let skipped = 0
      for (const item of run.items) {
        try {
          await this.#bringBack(principal, run.app, item, via)
        } catch (err) {
          if (!isSkippable(err)) throw err
          skipped++
        }
      }
      const undone = this.#now().toISOString()
      await this.#write(principal, personal, 'bring back', (f) => ({
        ...f,
        runs: f.runs.map((r) => (r.id === runId ? { ...r, undone } : r)),
      }))
      return { run: runView({ ...run, undone }), skipped }
    })
  }

  /** R6: the batches of the last 30 days, newest first, optionally for one app. */
  async recent(principal: Principal, app?: TidyApp): Promise<TidyRunView[]> {
    const personal = await this.#personalOrNull(principal)
    if (!personal) return []
    const file = pruneTidyFile(await this.#readForView(personal), this.#now())
    return file.runs.filter((r) => !app || r.app === app).map(runView)
  }

  /** R6: "Not now" hides the app's line for 30 days. */
  async snooze(principal: Principal, app: TidyApp): Promise<{ until: string }> {
    const personal = await this.#personal(principal)
    const until = snoozeUntil(this.#now())
    await this.#lock.run(principal.email, () =>
      this.#write(principal, personal, `not now ${app}`, (file) => ({
        ...file,
        snoozed: { ...file.snoozed, [app]: until },
      })),
    )
    return { until }
  }

  // ── the apps ─────────────────────────────────────────────────────────────

  async #candidates(principal: Principal, app: TidyApp): Promise<TidyItemView[]> {
    const now = this.#now()
    if (app === 'links') {
      const links = await this.#d.links.list(principal, {
        view: 'unread',
        savedBy: principal.email,
        limit: LINK_LIMIT,
      })
      return staleLinks(
        links.map((l) => ({ ...l, opened: l.reading !== null })),
        principal.email,
        now,
      ).map((l) => ({
        space: l.space,
        id: l.id,
        title: l.title || l.url,
        detail: `${l.site ? `${l.site} · ` : ''}saved ${shortDate(l.saved, now)}`,
      }))
    }
    if (app === 'tasks') {
      const tasks = await this.#d.tasks.list(principal, { status: 'all' })
      // Subtasks and tasks with subtasks stay: a delete takes the whole family, and a tidy should
      // only ever put away one task it can bring back whole.
      const parents = new Set(tasks.flatMap((t) => (t.parent ? [`${t.space}/${t.parent}`] : [])))
      const open = tasks.filter((t) => t.status === 'open')
      // A task with a conversation under it stays: deleting it would take the comments along.
      return staleTasks(open, principal.email, now)
        .filter((t) => !t.parent && !parents.has(`${t.space}/${t.id}`))
        .filter((t) => !this.#d.tasks.hasComments(t.space, t.id))
        .map((t) => ({
          space: t.space,
          id: t.id,
          title: plainWikiLinks(t.title) || 'Untitled task',
          detail: `${t.project ? `${t.project} · ` : ''}added ${shortDate(t.created, now)}`,
        }))
    }
    const files = this.#d.files
    if (!files?.available) return []
    const all = await files.all(principal)
    return duplicateFiles(all, principal.email).map((f) => ({
      space: f.space,
      id: f.id,
      title: f.name,
      detail: `${f.folder ? `${f.folder} · ` : ''}copy uploaded ${shortDate(f.createdAt, now)}`,
    }))
  }

  /** Answers the trash path (tasks, files), null (a link), or false when nothing happened. */
  async #putAway(
    principal: Principal,
    app: TidyApp,
    item: TidyRef,
    via?: string,
  ): Promise<string | null | false> {
    if (app === 'links') {
      await this.#d.links.update(principal, item.space, item.id, { archived: true }, via)
      return null
    }
    if (app === 'tasks') return this.#d.tasks.remove(principal, item.space, item.id, via)
    const files = this.#d.files
    if (!files) return false
    const trash = await files.remove(principal, item.space, item.id, via)
    // Duplicates never delete themselves, so remove always trashes; guard anyway.
    return trash ?? false
  }

  async #bringBack(principal: Principal, app: TidyApp, item: TidyRunItem, via?: string) {
    if (app === 'links') {
      await this.#d.links.update(principal, item.space, item.id, { archived: false }, via)
      return
    }
    if (!item.trash) throw new HotsauceError('not_found', 'Nothing kept to bring back')
    if (app === 'tasks') {
      await this.#d.tasks.restoreFromTrash(principal, item.space, item.trash, via)
      return
    }
    if (!this.#d.files) throw new HotsauceError('not_found', 'Files isn’t set up')
    await this.#d.files.restoreFromTrash(principal, item.space, item.trash, via)
  }

  // ── the member's file ────────────────────────────────────────────────────

  /** The file for showing only, from the cache when it has it. Never for a write: no blob id. */
  async #readForView(space: string): Promise<TidyFile> {
    if (!this.#d.cache) return (await this.#readFile(space)).file
    return parseTidyFile((await this.#d.cache.readFile(this.#d.git, space, TIDY_PATH)) ?? '')
  }

  /** The file and its blob id, straight from git: what a write checks it hasn't changed against. */
  async #readFile(space: string): Promise<{ file: TidyFile; blobOid: string | null }> {
    try {
      const { content, blobOid } = await this.#d.git.readFile(space, TIDY_PATH)
      return { file: parseTidyFile(content), blobOid }
    } catch (err) {
      if (err instanceof HotsauceError && err.code === 'not_found') {
        return { file: parseTidyFile(''), blobOid: null }
      }
      throw err
    }
  }

  /** Read → change → prune → commit, guarded against a concurrent write and retried. */
  async #write(
    principal: Principal,
    space: string,
    title: string,
    change: (file: TidyFile) => TidyFile,
  ): Promise<TidyFile> {
    for (let attempt = 1; ; attempt++) {
      const { file, blobOid } = await this.#readFile(space)
      const content = serializeTidyFile(pruneTidyFile(change(file), this.#now()))
      try {
        const result = await this.#d.git.commit(space, {
          changes: [{ path: TIDY_PATH, content }],
          author: { name: principal.name, email: principal.email },
          message: formatCommitMessage({ app: 'tidy', verb: 'tidy', title }),
          unchanged: { path: TIDY_PATH, blobOid },
        })
        if (result.status === 'conflict') throw new HotsauceError('conflict', 'Changed meanwhile')
        this.#d.cache?.clear(space, TIDY_PATH)
      } catch (err) {
        if (err instanceof HotsauceError && err.code === 'conflict' && attempt < WRITE_ATTEMPTS)
          continue
        throw err
      }
      try {
        await this.#d.syncer.afterHeadChanged(space)
      } catch (err) {
        this.#log(`tidy: reindex failed: ${err instanceof Error ? err.message : err}`)
      }
      return parseTidyFile(content)
    }
  }

  async #personalOrNull(principal: Principal): Promise<string | null> {
    if (principal.userId === '') return null
    const own = (await this.#d.spaces.visibleSpaces(principal)).find((s) => s.kind === 'personal')
    return own?.name ?? null
  }

  async #personal(principal: Principal): Promise<string> {
    const own = await this.#personalOrNull(principal)
    if (!own) throw new HotsauceError('forbidden', 'Tidying needs your personal space')
    return own
  }
}

const key = (r: TidyRef) => `${r.space}\u0000${r.id}`

function isSkippable(err: unknown): boolean {
  return (
    err instanceof HotsauceError &&
    (err.code === 'not_found' ||
      err.code === 'forbidden' ||
      err.code === 'conflict' ||
      err.code === 'bad_request')
  )
}

function runView(run: TidyRun): TidyRunView {
  return {
    id: run.id,
    app: run.app,
    at: run.at,
    label: runLabel(run.app, run.items.length),
    count: run.items.length,
    undone: run.undone !== undefined,
  }
}

/** "14 pages archived", "6 tasks moved to Trash". */
export function runLabel(app: TidyApp, count: number): string {
  const s = count === 1 ? '' : 's'
  if (app === 'links') return `${count} page${s} archived`
  if (app === 'tasks') return `${count} task${s} moved to Trash`
  return `${count} duplicate${s} moved to Trash`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "Oct 2", or "Oct 2, 2025" outside this year's dates (UTC is close enough for a hint). */
export function shortDate(iso: string, now: Date): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return 'a while ago'
  const day = `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`
  return d.getUTCFullYear() === now.getUTCFullYear() ? day : `${day}, ${d.getUTCFullYear()}`
}
