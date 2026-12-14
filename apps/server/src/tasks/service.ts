import { createHash } from 'node:crypto'
import {
  addDays,
  dueInstant,
  FrontmatterError,
  firstOccurrence,
  isTimed,
  localNow,
  type NewTask,
  newId,
  newTaskFile,
  nextDue,
  normalizeRecurrence,
  parseFrontmatter,
  parseQuickAdd,
  patchFrontmatter,
  SPACE_LAYOUT,
  TaskFrontmatter,
  type TaskSource,
  taskIdOf,
  taskPath,
  untrashedPath,
} from '@hotsauce/format'
import { z } from 'zod'
import { isMemberEmail, type Principal, sameMemberEmail } from '../auth/index.js'
import { nameFromEmail } from '../auth/principal.js'
import { commentRemovals } from '../comments/index.js'
import { HotsauceError } from '../errors.js'
import { type CommitResult, formatCommitMessage, type GitStore, withVia } from '../git/index.js'
import type { Index } from '../index/index.js'
import {
  completeActionItem,
  listActionItems,
  type MeetingActionItems,
  openActionItems,
  reopenActionItem,
} from '../meetings/action-items.js'
import { assertTimeZone } from '../meetings/zoned-time.js'
import { type Space, type SpaceService, TEAM_SPACE } from '../spaces/index.js'
import type { Syncer } from '../sync/index.js'
import type { ImportedTask, ImportResult } from './todoist.js'

export const MAX_TASK_LIST = 500
const WRITE_ATTEMPTS = 3
const DUE = /^\d{4}-\d{2}-\d{2}(?:T([01]\d|2[0-3]):[0-5]\d)?$/
const TASK_ID = /^[0-9A-Z]{26}$/
const CompletionFields = z.object({
  status: z.enum(['open', 'done']).optional(),
  due: z.string().nullable().optional(),
  completed: z.string().nullable().optional(),
  completed_by: z.string().nullable().optional(),
  completion_id: z.string().nullable().optional(),
})
const CompletionRecord = z.object({
  task: z.string().regex(TASK_ID),
  changes: z.array(
    z.object({ id: z.string().regex(TASK_ID), before: CompletionFields, after: CompletionFields }),
  ),
})
const COMPLETION_KEYS = ['status', 'due', 'completed', 'completed_by', 'completion_id'] as const

export interface TaskView {
  space: string
  path: string
  id: string
  blobOid: string
  title: string
  notes: string
  status: 'open' | 'done'
  priority: 1 | 2 | 3 | 4
  due: string | null
  tz: string | null
  /** The instant of a timed due, else null. */
  dueAt: string | null
  recur: string | null
  project: string | null
  section?: string | null
  parent?: string | null
  subtasks?: TaskView[]
  completionId?: string | null
  labels: string[]
  assignee: string | null
  createdBy: string
  created: string
  completed: string | null
  completedBy: string | null
  order: number | null
  source: TaskSource | null
  /** Mine, for the member asking (ARCHITECTURE §12.1). */
  mine: boolean
}

export interface TaskFilter {
  status?: 'open' | 'done' | 'all' | undefined
  mine?: boolean | undefined
  /** Only this project; `''` is only tasks with no project. */
  project?: string | undefined
  section?: string | undefined
  parent?: string | null | undefined
  space?: string | undefined
  /** `YYYY-MM-DD`, inclusive: only tasks due on or before it. */
  dueBefore?: string | undefined
  /** `YYYY-MM-DD`, inclusive: only tasks due on or after it. */
  dueAfter?: string | undefined
  /** ISO instants, `(dueAtAfter, dueAtUntil]`: only timed tasks due in that window (reminders). */
  dueAtAfter?: string | undefined
  dueAtUntil?: string | undefined
  /** ISO instant: done tasks completed before it are left out. */
  doneSince?: string | undefined
  q?: string | undefined
  limit?: number | undefined
}

export interface TaskInput {
  title: string
  notes?: string | undefined
  priority?: number | undefined
  due?: string | null | undefined
  tz?: string | undefined
  recur?: string | null | undefined
  project?: string | null | undefined
  section?: string | null | undefined
  parent?: string | null | undefined
  labels?: string[] | undefined
  assignee?: string | null | undefined
  order?: number | null | undefined
  source?: TaskSource | undefined
}

/** Some fields of a task; absent (or undefined) leaves a field alone, null clears it. */
export type TaskPatch = { [K in keyof TaskInput]?: TaskInput[K] | undefined }

export interface Person {
  email: string
  name: string
  handle: string
}

/** A task as read from the index or from Git. */
interface TaskRecord {
  space: string
  path: string
  id: string
  blobOid: string
  fm: TaskFrontmatter
}

interface FamilySnapshot {
  treeOid: string | null
  tasks: Array<{ record: TaskRecord; content: string; notes: string }>
}

type TasksGit = Pick<GitStore, 'readFile' | 'commit' | 'readBlobText' | 'readDirectorySnapshot'>
type TasksIndex = Pick<
  Index,
  'listFiles' | 'search' | 'listSpaces' | 'bodies' | 'bodyAt' | 'getFile' | 'filesById'
>

export interface TasksDeps {
  git: TasksGit
  index: TasksIndex
  spaces: Pick<SpaceService, 'visibleSpaces' | 'canAccess'>
  syncer: Pick<Syncer, 'afterHeadChanged'>
  now?: () => Date
  log?: (message: string) => void
}

/** The member's own tasks: their personal space, and team tasks assigned to them or theirs unassigned. */
export function isMine(
  task: { space: string; assignee: string | null; createdBy: string },
  principal: Pick<Principal, 'email' | 'emails'>,
  personalSpaces: ReadonlySet<string>,
): boolean {
  if (personalSpaces.has(task.space)) return true
  if (task.space !== TEAM_SPACE) return false
  return isMemberEmail(principal, task.assignee ?? task.createdBy)
}

/**
 * Open tasks by due date (none last), then time of day (a date-only task before timed ones that
 * day), priority, manual order (none last), created; done tasks newest completed first.
 */
export function compareTasks(a: TaskView, b: TaskView): number {
  if (a.status !== b.status) return a.status === 'open' ? -1 : 1
  if (a.status === 'done') return (b.completed ?? '').localeCompare(a.completed ?? '')
  return (
    compareNullsLast(a.due?.slice(0, 10) ?? null, b.due?.slice(0, 10) ?? null) ||
    (a.due ?? '').localeCompare(b.due ?? '') ||
    a.priority - b.priority ||
    compareNullsLast(a.order, b.order) ||
    a.created.localeCompare(b.created) ||
    a.id.localeCompare(b.id)
  )
}

function compareNullsLast<T extends string | number>(a: T | null, b: T | null): number {
  if (a === b) return 0
  if (a === null) return 1
  if (b === null) return -1
  return a < b ? -1 : 1
}

/**
 * A `+handle` or assignee to a member's email: an email matches exactly; anything else matches a
 * member's handle or the local part of their email. Unknown is bad_request.
 */
export function resolveAssignee(value: string, people: readonly Person[]): string {
  const v = value.trim().toLowerCase()
  // A handle wins; the bare local part only when one person has it (an invited jo@partner.org
  // and a member jo@ourdomain.com both have "jo", so "+jo" must not pick one by name order).
  const byLocal = people.filter((p) => p.email.split('@')[0] === v)
  const person = v.includes('@')
    ? (people.find((p) => p.email === v) ?? people.find((p) => sameMemberEmail(p.email, v)))
    : (people.find((p) => p.handle === v) ?? (byLocal.length === 1 ? byLocal[0] : undefined))
  if (!person) throw new HotsauceError('bad_request', `No member called "${value.trim()}"`)
  return person.email
}

/** The notes of a task: its body, without the blank line after the frontmatter or trailing space. */
export function notesOf(body: string): string {
  return body.replace(/^(?:[ \t]*\r?\n)+/, '').replace(/\s+$/, '')
}

function bodyFor(notes: string): string {
  const trimmed = notes.replace(/\s+$/, '').replace(/^(?:[ \t]*\r?\n)+/, '')
  return trimmed ? `\n${trimmed}\n` : '\n'
}

function singleLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim()
}

function isoNow(now: Date): string {
  return now.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

function assertDue(due: string): void {
  // addDays(d, 0) round-trips only a real calendar date (2026-02-30 comes back as March 2).
  if (!DUE.test(due) || addDays(due.slice(0, 10), 0) !== due.slice(0, 10)) {
    throw new HotsauceError(
      'bad_request',
      `Invalid due date: ${due} (use YYYY-MM-DD or YYYY-MM-DDTHH:mm)`,
    )
  }
}

function safeInstant(due: string, tz: string | null): string | null {
  try {
    return dueInstant(due, tz ?? 'UTC')
  } catch {
    return null
  }
}

function toView(
  rec: TaskRecord,
  notes: string,
  principal: Pick<Principal, 'email'>,
  personal: ReadonlySet<string>,
): TaskView {
  const fm = rec.fm
  const due = fm.due ?? null
  const tz = due && isTimed(due) ? (fm.tz ?? null) : null
  const view: Omit<TaskView, 'mine'> = {
    space: rec.space,
    path: rec.path,
    id: rec.id,
    blobOid: rec.blobOid,
    title: fm.title,
    notes,
    status: fm.status,
    priority: (fm.priority ?? 4) as TaskView['priority'],
    due,
    tz,
    dueAt: due && isTimed(due) ? safeInstant(due, tz) : null,
    recur: fm.recur ?? null,
    project: fm.project ?? null,
    section: fm.section ?? null,
    parent: fm.parent ?? null,
    completionId: typeof fm.completion_id === 'string' ? fm.completion_id : null,
    labels: fm.labels ?? [],
    assignee: fm.assignee?.toLowerCase() ?? null,
    createdBy: fm.created_by.toLowerCase(),
    created: fm.created,
    completed: fm.completed ?? null,
    completedBy: fm.completed_by ?? null,
    order: fm.order ?? null,
    source: fm.source ?? null,
  }
  return { ...view, mine: isMine(view, principal, personal) }
}

/** Parses a task file's frontmatter; null when it isn't a Hotsauce task. */
function parseTask(data: unknown): TaskFrontmatter | null {
  const parsed = TaskFrontmatter.safeParse(data)
  return parsed.success ? parsed.data : null
}

/**
 * Hotsauce Tasks on the server (ARCHITECTURE §12.2): one Markdown file per task, listed from the
 * index, every write a read → patch → commit retried on a concurrent change.
 */
function sectionKey(space: string, project: string) {
  return createHash('sha256')
    .update(JSON.stringify([space, project]))
    .digest('hex')
}

export class Tasks {
  readonly #git: TasksGit
  readonly #index: TasksIndex
  readonly #spaces: TasksDeps['spaces']
  readonly #syncer: TasksDeps['syncer']
  readonly #now: () => Date
  readonly #log: (message: string) => void

  constructor(deps: TasksDeps) {
    this.#git = deps.git
    this.#index = deps.index
    this.#spaces = deps.spaces
    this.#syncer = deps.syncer
    this.#now = deps.now ?? (() => new Date())
    this.#log = deps.log ?? console.warn
  }

  // ── reads ────────────────────────────────────────────────────────────────

  /**
   * Tasks in the member's visible spaces (or `opts.spaces`), from the index. Notes come from the
   * index too, for the returned tasks only.
   */
  async list(
    principal: Principal,
    filter: TaskFilter = {},
    opts: { spaces?: Space[] } = {},
  ): Promise<TaskView[]> {
    const visible = opts.spaces ?? (await this.#spaces.visibleSpaces(principal))
    if (filter.space) this.#assertAccess(principal, filter.space)
    const scope = filter.space ? visible.filter((s) => s.name === filter.space) : visible
    const personal = personalOf(visible)
    const status = filter.status ?? 'open'
    const limit = Math.min(Math.max(Math.trunc(filter.limit ?? MAX_TASK_LIST), 1), MAX_TASK_LIST)
    const matching = filter.q?.trim() ? this.#searchPaths(filter.q, scope) : null

    const all = this.#records(scope).map((r) => toView(r, '', principal, personal))
    const views = all
      .filter((r) => matching === null || matching.has(`${r.space}\n${r.path}`))
      .filter((t) => {
        if (status !== 'all' && t.status !== status) return false
        if (filter.mine && !t.mine) return false
        // An empty project is "no project" (the Inbox).
        if (filter.section !== undefined && (t.section ?? '') !== filter.section) return false
        if (filter.parent !== undefined && (t.parent ?? '') !== (filter.parent ?? '')) return false
        if (filter.project !== undefined && t.project !== (filter.project || null)) return false
        if (filter.dueBefore && (t.due === null || t.due.slice(0, 10) > filter.dueBefore)) {
          return false
        }
        if (filter.dueAfter && (t.due === null || t.due.slice(0, 10) < filter.dueAfter)) {
          return false
        }
        if (filter.dueAtAfter || filter.dueAtUntil) {
          const at = t.dueAt === null ? Number.NaN : Date.parse(t.dueAt)
          if (Number.isNaN(at)) return false
          if (filter.dueAtAfter && at <= Date.parse(filter.dueAtAfter)) return false
          if (filter.dueAtUntil && at > Date.parse(filter.dueAtUntil)) return false
        }
        if (filter.doneSince && t.status === 'done' && (t.completed ?? '') < filter.doneSince) {
          return false
        }
        return true
      })
      .sort(compareTasks)
      .slice(0, limit)

    const bySpace = new Map<string, string[]>()
    const selected = new Set(views.filter((t) => !t.parent).map((t) => `${t.space}/${t.id}`))
    const children = all.filter((t) => t.parent && selected.has(`${t.space}/${t.parent}`))
    for (const t of [...views, ...children])
      bySpace.set(t.space, [...(bySpace.get(t.space) ?? []), t.path])
    const bodies = new Map<string, string>()
    for (const [space, paths] of bySpace) {
      for (const [path, body] of this.#index.bodies(space, paths)) {
        bodies.set(`${space}\n${path}`, body)
      }
    }
    const noted = (t: TaskView): TaskView => ({
      ...t,
      notes: notesOf(bodies.get(`${t.space}\n${t.path}`) ?? ''),
    })
    return views.map((t) => ({
      ...noted(t),
      subtasks: children
        .filter((child) => child.space === t.space && child.parent === t.id)
        .sort(
          (a, b) =>
            (a.order ?? Date.parse(a.created) / 1000) - (b.order ?? Date.parse(b.created) / 1000) ||
            a.id.localeCompare(b.id),
        )
        .map(noted),
    }))
  }

  async get(principal: Principal, space: string, id: string): Promise<TaskView> {
    this.#assertAccess(principal, space)
    const file = await this.#read(space, id)
    const view = toView(file.record, file.notes, principal, await this.#personal(principal))
    return {
      ...view,
      subtasks: view.parent ? [] : await this.list(principal, { space, parent: id, status: 'all' }),
    }
  }

  async #sectionFile(space: string, path: string, ref = 'HEAD') {
    try {
      return await this.#git.readFile(space, path, ref)
    } catch (err) {
      if (err instanceof HotsauceError && err.code === 'not_found') return null
      throw err
    }
  }

  /** Each list owns its column order. Layout lives only in the viewer's personal space. */
  async sections(
    principal: Principal,
    input: {
      space: string
      project: string
      sections?: string[] | undefined
      from?: string | undefined
      to?: string | null | undefined
      layout?: 'list' | 'board' | undefined
      revision?: string | null | undefined
    },
    write = false,
  ): Promise<{ sections: string[]; layout: 'list' | 'board'; revision: string | null }> {
    const { space, project, sections, from, to, layout } = input
    const visible = await this.#spaces.visibleSpaces(principal)
    this.#assertAccess(principal, space)
    const own = visible.find((s) => s.kind === 'personal')?.name
    const scope = visible.filter((s) => s.name === space)
    const key = sectionKey(space, project)
    const path = `.hearth/tasks/sections/${key}.json`
    const pref = `.hearth/tasks/layout/${key}.json`
    // Read membership from one Git snapshot, including writes not yet indexed. Guard
    // the whole tasks tree at commit time: guarding only existing members misses a
    // concurrent create or move into an already-catalogued section.
    const snapshot = write && from ? await this.#git.readDirectorySnapshot(space, 'tasks') : null
    const file = await this.#sectionFile(space, path, snapshot?.head)
    const preference = own ? await this.#sectionFile(own, pref) : null
    const revision = file?.blobOid ?? null
    const saved: unknown = file ? JSON.parse(file.content) : []
    if (!Array.isArray(saved) || !saved.every((n) => typeof n === 'string'))
      throw new HotsauceError('conflict', 'Invalid section list')
    const records: TaskRecord[] = snapshot
      ? snapshot.files.flatMap((entry) => {
          const id = taskIdOf(entry.path)
          if (!id) return []
          let fm: TaskFrontmatter | null
          try {
            fm = parseTask(parseFrontmatter(entry.content).data)
          } catch (err) {
            if (err instanceof FrontmatterError) return []
            throw err
          }
          return fm && (fm.project ?? '') === project
            ? [{ space, path: entry.path, id, blobOid: entry.blobOid, fm }]
            : []
        })
      : this.#records(scope).filter((r) => (r.fm.project ?? '') === project)
    const names = new Set<string>(saved)
    for (const r of records) if (r.fm.section) names.add(r.fm.section)
    const current = preference?.content.trim() === '"board"' ? 'board' : 'list'
    if (!write) return { sections: [...names], layout: current, revision }
    if (layout && !own) throw new HotsauceError('forbidden', 'Layout needs a personal space')
    if (sections) {
      if (input.revision !== undefined && input.revision !== revision)
        throw new HotsauceError('conflict', 'Sections changed. Reload and try again.')
      const next = new Set(sections)
      if (
        next.size !== sections.length ||
        [...names].some((n) => n !== from && !next.has(n)) ||
        (from &&
          (!names.has(from) ||
            next.has(from) ||
            to === undefined ||
            (to && (!next.has(to) || names.has(to)))))
      ) {
        throw new HotsauceError('conflict', 'Check the section names and try again.')
      }
      const changes = [{ path, content: `${JSON.stringify(sections)}\n` }]
      const guards = []
      if (snapshot) guards.push({ path: 'tasks', blobOid: snapshot.treeOid })
      // All task versions and the section catalog must match under the same Git lock.
      if (from)
        for (const r of records) {
          if (r.fm.section !== from) continue
          const content = snapshot?.files.find((file) => file.path === r.path)?.content
          if (content === undefined)
            throw new HotsauceError('conflict', 'The list changed. Reload and try again.')
          guards.push({ path: r.path, blobOid: r.blobOid })
          changes.push({
            path: r.path,
            content: patchFrontmatter(content, { section: to ?? undefined }),
          })
        }
      if (changes.length > 1 || changes[0]?.content !== file?.content)
        await this.#commit(principal, space, {
          changes,
          guards,
          unchanged: { path, blobOid: revision },
          message: 'tasks: arrange sections',
          sectionCatalog: false,
          via: undefined,
        })
    }
    if (layout && own && layout !== current)
      await this.#commit(principal, own, {
        changes: [{ path: pref, content: `${JSON.stringify(layout)}\n` }],
        unchanged: { path: pref, blobOid: preference?.blobOid ?? null },
        message: 'tasks: change layout',
        via: undefined,
      })
    return this.sections(principal, { space, project })
  }

  /** Projects with any task in the member's visible spaces, and how many of their tasks are open. */
  async projects(
    principal: Principal,
  ): Promise<Array<{ space: string; name: string; open: number }>> {
    const visible = await this.#spaces.visibleSpaces(principal)
    const counts = new Map<string, { space: string; name: string; open: number }>()
    for (const r of this.#records(visible)) {
      const name = r.fm.project
      if (!name) continue
      const key = `${r.space}\n${name}`
      const entry = counts.get(key) ?? { space: r.space, name, open: 0 }
      if (r.fm.status === 'open') entry.open++
      counts.set(key, entry)
    }
    return [...counts.values()].sort(
      (a, b) =>
        Number(b.space === TEAM_SPACE) - Number(a.space === TEAM_SPACE) ||
        a.name.localeCompare(b.name),
    )
  }

  /** Members: owners of personal spaces in the registry, plus the caller. */
  people(principal: Principal): Person[] {
    const byEmail = new Map<string, Person>()
    for (const s of this.#index.listSpaces()) {
      if (s.kind !== 'personal' || !s.ownerEmail) continue
      const email = s.ownerEmail.toLowerCase()
      // A personal space is named by its owner's handle (an invited person's carries their domain).
      byEmail.set(email, { email, name: nameFromEmail(email), handle: s.name })
    }
    const me = principal.email.toLowerCase()
    byEmail.set(me, { email: me, name: principal.name, handle: principal.handle })
    return [...byEmail.values()].sort((a, b) => a.name.localeCompare(b.name))
  }

  /** `GET /api/tasks/from-meetings`: open meeting action items that no visible task came from. */
  async fromMeetings(
    principal: Principal,
    only?: { space: string; path: string },
    opts: { fromIndex?: boolean } = {},
  ): Promise<MeetingActionItems[]> {
    const visible = await this.#spaces.visibleSpaces(principal)
    const taken = new Set(
      this.#records(visible)
        .map((r) => r.fm.source)
        .filter((s) => s?.kind === 'meeting' && s.space && s.path && s.text)
        .map((s) => `${s?.space}\n${s?.path}\n${s?.text?.trim()}`),
    )
    // One note, wherever it is (a team note without the member as attendee, an old one): its
    // open items, read from Git.
    const meetings = only
      ? await this.#oneMeeting(visible, only)
      : await listActionItems(
          {
            index: this.#index,
            // Today reads the index's copy of each note's body (no Git reads, ARCHITECTURE §16).
            git: opts.fromIndex ? indexReader(this.#index) : this.#git,
          },
          principal,
          visible,
        )
    return meetings
      .map((m) => ({
        ...m,
        items: m.items.filter((i) => !taken.has(`${m.space}\n${m.path}\n${i.text.trim()}`)),
      }))
      .filter((m) => m.items.length > 0)
  }

  async #oneMeeting(
    visible: Space[],
    { space, path }: { space: string; path: string },
  ): Promise<MeetingActionItems[]> {
    if (!visible.some((s) => s.name === space)) {
      throw new HotsauceError('forbidden', `You don't have access to the space "${space}"`)
    }
    const { content } = await this.#git.readFile(space, path)
    const { data } = parseFrontmatter(content)
    if (data.type !== 'meeting')
      throw new HotsauceError('bad_request', `${path} is not a meeting note`)
    return [
      {
        space,
        path,
        title: typeof data.title === 'string' ? data.title : path,
        date: typeof data.date === 'string' ? data.date : '',
        items: openActionItems(content),
      },
    ]
  }

  /**
   * Every `source.ref` the member already imported from `from`: tasks in their personal space,
   * or that they created (moved to the team). A teammate's import of the same rows doesn't count.
   */
  async importedRefs(principal: Principal, from: string): Promise<Set<string>> {
    const visible = await this.#spaces.visibleSpaces(principal)
    const personal = personalOf(visible)
    const refs = new Set<string>()
    for (const r of this.#records(visible)) {
      const s = r.fm.source
      if (!personal.has(r.space) && !isMemberEmail(principal, r.fm.created_by)) continue
      if (s?.kind === 'import' && s.from === from && s.ref) refs.add(s.ref)
    }
    return refs
  }

  /** The member's personal space, when it is provisioned. */
  async personalSpace(principal: Principal): Promise<string | null> {
    const own = (await this.#spaces.visibleSpaces(principal)).find((s) => s.kind === 'personal')
    return own?.name ?? null
  }

  /** Spaces whose tasks count for a member outside a request (reminders): team and their own. */
  accessibleSpaces(principal: Principal): Space[] {
    return this.#index
      .listSpaces()
      .filter((s) => this.#spaces.canAccess(principal, s.name))
      .map((s) => ({
        name: s.name,
        kind: s.kind,
        label: s.kind === 'team' ? 'Team' : 'Personal',
      }))
  }

  // ── writes ───────────────────────────────────────────────────────────────

  async create(
    principal: Principal,
    input: TaskInput & { space?: string | undefined },
    via?: string,
  ): Promise<TaskView> {
    const me = principal.email.toLowerCase()
    const assignee = input.assignee
      ? resolveAssignee(input.assignee, this.people(principal))
      : undefined
    const personal = await this.personalSpace(principal)
    const space =
      input.space ??
      (assignee && !isMemberEmail(principal, assignee) ? TEAM_SPACE : (personal ?? TEAM_SPACE))
    this.#assertAccess(principal, space)
    this.#assertAssignable(space, assignee, principal)
    const today = localNow(this.#now(), input.tz ?? 'UTC').date
    const fields = this.#fields(principal, input, null, today)
    const snapshot = input.parent ? await this.#familySnapshot(space) : null
    if (snapshot) Object.assign(fields, this.#parentFields(snapshot, '', input.parent, input))
    const file = newTaskFile({
      ...(fields as Omit<NewTask, 'createdBy' | 'title'>),
      title: input.title,
      notes: input.notes,
      createdBy: me,
      created: isoNow(this.#now()),
    })
    const title = parseTask(parseFrontmatter(file.text).data)?.title ?? input.title
    const result = await this.#commit(principal, space, {
      changes: [{ path: file.path, content: file.text }],
      verb: 'create',
      title,
      via,
      ...(snapshot ? { guards: [{ path: 'tasks', blobOid: snapshot.treeOid }] } : {}),
    })
    return this.#viewOf(principal, space, file.path, file.text, result)
  }

  async quickAdd(
    principal: Principal,
    input: {
      text: string
      tz: string
      space?: string | undefined
      project?: string | undefined
      section?: string | undefined
      parent?: string | null | undefined
      source?: TaskSource | undefined
      notes?: string | undefined
    },
    via?: string,
  ): Promise<TaskView> {
    assertTimeZone(input.tz)
    const today = localNow(this.#now(), input.tz).date
    const parsed = parseQuickAdd(input.text, { today })
    if (!parsed.title) throw new HotsauceError('bad_request', 'A task needs a title')
    return this.create(
      principal,
      {
        title: parsed.title,
        notes: input.notes,
        priority: parsed.priority,
        due: parsed.due,
        recur: parsed.recur,
        project: parsed.project ?? input.project,
        section: parsed.section ?? input.section,
        parent: input.parent,
        labels: parsed.labels,
        assignee: parsed.assignee,
        tz: input.tz,
        source: input.source,
        space: input.space,
      },
      via,
    )
  }

  /**
   * Changes the fields in `patch`. `opts.tz` is the member's zone (a timed `due` sent with it is
   * in that zone); `opts.baseBlobOid` asks for a 409 if the title or notes being replaced changed
   * since that version.
   */
  async update(
    principal: Principal,
    space: string,
    id: string,
    patch: TaskPatch,
    via?: string,
    opts: { tz?: string | undefined; baseBlobOid?: string | undefined } = {},
  ): Promise<TaskView> {
    this.#assertAccess(principal, space)
    const tz = opts.tz ?? patch.tz
    if (tz) assertTimeZone(tz)
    const today = localNow(this.#now(), tz ?? 'UTC').date
    const fieldPatch: TaskPatch = { ...patch, ...(tz ? { tz } : {}) }
    let base: { title: string; notes: string } | null | undefined
    return this.#edit(
      principal,
      space,
      id,
      'edit',
      via,
      async (cur, blobOid) => {
        if (opts.baseBlobOid && opts.baseBlobOid !== blobOid && touchesText(patch)) {
          base ??= await this.#textAt(space, opts.baseBlobOid)
          const titleChanged = patch.title !== undefined && base?.title !== cur.fm.title
          const notesChanged = patch.notes !== undefined && base?.notes !== cur.notes
          if (base === null || titleChanged || notesChanged) {
            throw new HotsauceError(
              'conflict',
              'Someone else changed this task’s title or notes; reload to see theirs',
            )
          }
        }
        const fields = this.#fields(principal, fieldPatch, cur.fm, today)
        // `tz` is the member's zone. It becomes the task's only with a timed due: one this patch
        // sets (in #fields), or the task's own timed due that has no zone yet.
        if (!('due' in fields) && tz && cur.fm.due && isTimed(cur.fm.due) && !cur.fm.tz) {
          fields.tz = tz
        }
        const assignee =
          'assignee' in fields ? (fields.assignee as string | undefined) : cur.fm.assignee
        this.#assertAssignable(space, assignee, principal)
        let text = patchFrontmatter(cur.content, fields)
        if (patch.notes !== undefined && notesOf(patch.notes) !== cur.notes) {
          const { body } = parseFrontmatter(text)
          text = text.slice(0, text.length - body.length) + bodyFor(patch.notes)
        }
        return text === cur.content ? null : text
      },
      patch.parent !== undefined || patch.project !== undefined || patch.section !== undefined
        ? patch
        : undefined,
    )
  }

  /**
   * A recurring task moves to its next due date (in `tz`); any other is marked done. A task that
   * came from a meeting's action item ticks that line too, best effort.
   */
  async complete(
    principal: Principal,
    space: string,
    id: string,
    opts: { tz: string },
    via?: string,
  ): Promise<TaskView> {
    this.#assertAccess(principal, space)
    assertTimeZone(opts.tz)
    const now = this.#now()
    const today = localNow(now, opts.tz).date
    let sources: Array<TaskSource | null> = []
    await this.#writeFamily(principal, space, id, 'complete', via, (snapshot, root) => {
      sources = []
      if (root.record.fm.status === 'done') return []
      const token = newId()
      const next = root.record.fm.recur
        ? nextDue(root.record.fm.recur, root.record.fm.due, today)
        : null
      const family = [root, ...snapshot.tasks.filter((t) => t.record.fm.parent === id)]
      const changes: Array<{ path: string; content: string | null }> = []
      const undo: z.infer<typeof CompletionRecord> = { task: id, changes: [] }
      for (const file of family) {
        const fm = file.record.fm
        const fields: Record<string, unknown> =
          file === root && next
            ? { due: next }
            : next
              ? { status: 'open', completed: undefined, completed_by: undefined }
              : fm.status === 'open'
                ? {
                    status: 'done',
                    completed: isoNow(now),
                    completed_by: principal.email.toLowerCase(),
                  }
                : {}
        if (!Object.entries(fields).some(([key, value]) => (fm[key] ?? null) !== (value ?? null)))
          continue
        fields.completion_id = token
        const content = patchFrontmatter(file.content, fields)
        const afterFm = parseFrontmatter(content).data
        const before: Record<string, string | null> = {}
        const after: Record<string, string | null> = {}
        for (const key of COMPLETION_KEYS) {
          const a = typeof fm[key] === 'string' ? (fm[key] as string) : null
          const b = typeof afterFm[key] === 'string' ? (afterFm[key] as string) : null
          if (a !== b) {
            before[key] = a
            after[key] = b
          }
        }
        undo.changes.push({ id: file.record.id, before, after } as z.infer<
          typeof CompletionRecord
        >['changes'][number])
        changes.push({ path: file.record.path, content })
        if (fields.status === 'done' || file === root) sources.push(fm.source ?? null)
      }
      if (changes.length)
        changes.push({
          path: `.hearth/tasks/completions/${token}.json`,
          content: `${JSON.stringify(undo)}\n`,
        })
      return changes
    })
    for (const source of sources) await this.#tickMeetingItem(principal, source)
    return this.get(principal, space, id)
  }

  /** Reverts only fields changed by this completion, without overwriting newer edits. */
  async undoCompletion(
    principal: Principal,
    space: string,
    id: string,
    token: string,
    via?: string,
  ): Promise<TaskView> {
    this.#assertAccess(principal, space)
    if (!TASK_ID.test(token)) throw new HotsauceError('bad_request', 'Invalid completion')
    const file = await this.#sectionFile(space, `.hearth/tasks/completions/${token}.json`)
    const parsed = CompletionRecord.safeParse(file ? JSON.parse(file.content) : null)
    if (!parsed.success || parsed.data.task !== id)
      throw new HotsauceError('conflict', 'That completion is no longer available')
    const operation = parsed.data
    const sources: Array<TaskSource | null> = []
    await this.#writeFamily(principal, space, id, 'reopen', via, (snapshot, root) => {
      sources.length = 0
      if (root.record.fm.completion_id !== token)
        throw new HotsauceError('conflict', 'This task changed after completing it')
      const changes: Array<{ path: string; content: string | null }> = []
      for (const previous of operation.changes) {
        const current = snapshot.tasks.find((t) => t.record.id === previous.id)
        if (!current || (previous.id !== id && current.record.fm.parent !== id)) continue
        const matches = Object.entries(previous.after).every(
          ([key, value]) => (current.record.fm[key] ?? null) === value,
        )
        if (!matches) {
          if (previous.id === id)
            throw new HotsauceError('conflict', 'This task changed after completing it')
          continue
        }
        const fields = Object.fromEntries(
          Object.entries(previous.before).map(([key, value]) => [key, value ?? undefined]),
        )
        changes.push({
          path: current.record.path,
          content: patchFrontmatter(current.content, fields),
        })
        if (previous.before.status === 'open') sources.push(current.record.fm.source ?? null)
      }
      if (
        root.record.fm.parent &&
        operation.changes.some((c) => c.id === id && c.before.status === 'open')
      ) {
        const parent = snapshot.tasks.find((t) => t.record.id === root.record.fm.parent)
        if (parent?.record.fm.status === 'done')
          changes.push({
            path: parent.record.path,
            content: patchFrontmatter(parent.content, {
              status: 'open',
              completed: undefined,
              completed_by: undefined,
              completion_id: undefined,
            }),
          })
      }
      return changes
    })
    for (const source of sources) await this.#tickMeetingItem(principal, source, 'reopen')
    return this.get(principal, space, id)
  }

  async reopen(principal: Principal, space: string, id: string, via?: string): Promise<TaskView> {
    this.#assertAccess(principal, space)
    const existing = await this.#read(space, id)
    const token = existing.record.fm.completion_id
    if (existing.record.fm.status === 'done' && typeof token === 'string' && TASK_ID.test(token)) {
      const saved = await this.#sectionFile(space, `.hearth/tasks/completions/${token}.json`)
      const parsed = CompletionRecord.safeParse(saved ? JSON.parse(saved.content) : null)
      if (parsed.success && parsed.data.task === id)
        return this.undoCompletion(principal, space, id, token, via)
    }
    let changed = false
    await this.#writeFamily(principal, space, id, 'reopen', via, (snapshot, root) => {
      changed = root.record.fm.status === 'done'
      if (!changed) return []
      const fields = {
        status: 'open',
        completed: undefined,
        completed_by: undefined,
        completion_id: undefined,
      }
      const changes = [{ path: root.record.path, content: patchFrontmatter(root.content, fields) }]
      const parent = snapshot.tasks.find((t) => t.record.id === root.record.fm.parent)
      if (parent?.record.fm.status === 'done')
        changes.push({
          path: parent.record.path,
          content: patchFrontmatter(parent.content, fields),
        })
      return changes
    })
    const view = await this.get(principal, space, id)
    // A recurring task's line was ticked by an earlier completion, not this one: leave it.
    if (changed && !view.recur) await this.#tickMeetingItem(principal, view.source, 'reopen')
    return view
  }

  /**
   * Moves the task to `.trash/<YYYY-MM-DD>/tasks/<id>.md`, like deleting a doc. Answers where it
   * went, so it can be brought back (`restoreFromTrash`).
   */
  async remove(principal: Principal, space: string, id: string, via?: string): Promise<string> {
    this.#assertAccess(principal, space)
    const day = isoNow(this.#now()).slice(0, 10)
    let rootTrash = ''
    await this.#writeFamily(principal, space, id, 'delete', via, async (snapshot, root) => {
      const family = [root, ...snapshot.tasks.filter((t) => t.record.fm.parent === id)]
      const changes: Array<{ path: string; content: string | null }> = []
      for (const file of family) {
        let trash = `${SPACE_LAYOUT.trash}/${day}/${file.record.path}`
        if (await this.#exists(space, trash))
          trash = `${SPACE_LAYOUT.trash}/${day}-${newId()}/${file.record.path}`
        if (file === root) rootTrash = trash
        changes.push(
          { path: file.record.path, content: null },
          { path: trash, content: file.content },
        )
      }
      changes.push(
        ...commentRemovals(
          this.#index,
          space,
          family.map((t) => t.record.path),
        ),
      )
      return changes
    })
    return rootTrash
  }

  /** Whether the task has a conversation under it (Tidy leaves those alone, docs/PLAN-tidy.md). */
  hasComments(space: string, id: string): boolean {
    return commentRemovals(this.#index, space, [taskPath(id)]).length > 0
  }

  /**
   * Brings a task back from the trash path `remove` answered (Tidy, docs/PLAN-tidy.md R5). Refuses
   * when a task with that id is back already, or the trashed copy is gone.
   */
  async restoreFromTrash(
    principal: Principal,
    space: string,
    trashPath: string,
    via?: string,
  ): Promise<void> {
    this.#assertAccess(principal, space)
    const path = untrashedPath(trashPath)
    if (!path || !taskIdOf(path))
      throw new HotsauceError('bad_request', `${trashPath} isn’t a trashed task`)
    if (await this.#exists(space, path)) {
      throw new HotsauceError('conflict', `That task is already back in ${space}`)
    }
    let file: { content: string; blobOid: string }
    try {
      file = await this.#git.readFile(space, trashPath)
    } catch (err) {
      if (err instanceof HotsauceError && err.code === 'not_found')
        throw new HotsauceError('not_found', 'That task is no longer in the trash')
      throw err
    }
    const title = parseTask(parseFrontmatter(file.content).data)?.title ?? path
    const result = await this.#commit(principal, space, {
      changes: [
        { path, content: file.content },
        { path: trashPath, content: null },
      ],
      verb: 'restore',
      title,
      via,
      guards: [
        { path, blobOid: null },
        { path: trashPath, blobOid: file.blobOid },
      ],
    })
    if (result.status === 'conflict')
      throw new HotsauceError('conflict', 'That task changed at the same time; try again')
  }

  /** One commit per space: the task is added to `toSpace`, then trashed where it was. */
  async move(
    principal: Principal,
    space: string,
    id: string,
    toSpace: string,
    via?: string,
  ): Promise<TaskView> {
    this.#assertAccess(principal, space)
    this.#assertAccess(principal, toSpace)
    if (toSpace === space) return this.get(principal, space, id)
    const path = taskPath(id)
    const file = await this.#read(space, id)
    const family = await this.#familySnapshot(space)
    if (file.record.fm.parent || family.tasks.some((t) => t.record.fm.parent === id))
      throw new HotsauceError(
        'bad_request',
        'Make the subtasks separate tasks before moving this task to another space',
      )
    this.#assertAssignable(toSpace, file.record.fm.assignee, principal)
    if (await this.#exists(toSpace, path)) {
      throw new HotsauceError('conflict', `A task with id ${id} is already in ${toSpace}`)
    }
    const destination = (text: string) => patchFrontmatter(text, { section: undefined })
    let added = await this.#commit(principal, toSpace, {
      changes: [{ path, content: destination(file.content) }],
      verb: 'move',
      title: file.record.fm.title,
      via,
      unchanged: { path, blobOid: null },
    })
    if (added.status === 'conflict') throw new HotsauceError('conflict', 'The destination changed')
    let copyOid = added.blobOid
    let content = destination(file.content)
    // The trash commit refuses a task that changed since it was copied; then the copy is brought
    // up to date and the trash tried again.
    try {
      await this.#trash(principal, space, id, 'move', via, async (current) => {
        if (destination(current) === content) return
        const target = await this.#familySnapshot(toSpace)
        if (target.tasks.some((t) => t.record.fm.parent === id))
          throw new HotsauceError('conflict', 'The destination gained subtasks')
        content = destination(current)
        added = await this.#commit(principal, toSpace, {
          changes: [{ path, content }],
          verb: 'move',
          title: parseTask(parseFrontmatter(content).data)?.title ?? id,
          via,
          unchanged: { path, blobOid: copyOid },
          guards: [{ path: 'tasks', blobOid: target.treeOid }],
        })
        if (added.status === 'conflict')
          throw new HotsauceError('conflict', 'The destination changed')
        copyOid = added.blobOid
      })
    } catch (err) {
      // Only remove our unchanged temporary copy, and only while the original still exists.
      // Another member may already have edited the copy or attached a child: preserve it then.
      const source = await this.#familySnapshot(space)
      if (source.tasks.some((t) => t.record.id === id)) {
        try {
          const target = await this.#familySnapshot(toSpace)
          const copy = target.tasks.find((t) => t.record.id === id)
          if (
            copy &&
            (copy.record.blobOid !== copyOid || target.tasks.some((t) => t.record.fm.parent === id))
          )
            throw new HotsauceError('conflict', 'The copy changed')
          if (copy)
            await this.#commit(principal, toSpace, {
              changes: [{ path, content: null }],
              verb: 'cancel move',
              title: copy.record.fm.title,
              via,
              unchanged: { path, blobOid: copyOid },
              guards: [{ path: 'tasks', blobOid: target.treeOid }],
            })
        } catch {
          throw new HotsauceError(
            'conflict',
            `The move stopped. A copy in ${toSpace} was kept because it changed; reload both lists before trying again`,
          )
        }
      }
      throw err
    }
    return this.get(principal, toSpace, id)
  }

  /** Commits new task files (an import) in one commit. */
  async importTasks(
    principal: Principal,
    space: string,
    rows: ImportedTask[],
  ): Promise<ImportResult> {
    this.#assertAccess(principal, space)
    const allImported = await this.importedRefs(principal, 'todoist')
    for (let attempt = 1; ; attempt++) {
      const snapshot = await this.#familySnapshot(space)
      const existing = new Map(
        snapshot.tasks
          .filter((t) => t.record.fm.source?.from === 'todoist' && t.record.fm.source.ref)
          .map((t) => [t.record.fm.source?.ref ?? '', t]),
      )
      const incoming = new Map<string, ImportedTask>()
      const ids = new Map([...existing].map(([ref, t]) => [ref, t.record.id]))
      for (const row of rows) {
        const ref = row.source.ref
        if (!ref)
          throw new HotsauceError('bad_request', 'An imported task needs a source reference')
        if (incoming.has(ref))
          throw new HotsauceError('bad_request', 'Duplicate imported task reference')
        if (allImported.has(ref) && !existing.has(ref)) continue
        incoming.set(ref, row)
        if (!ids.has(ref)) ids.set(ref, newId())
      }
      const parentOf = (ref: string): string | undefined => {
        const seen = new Set([ref])
        let parentRef = incoming.get(ref)?.parentRef
        let parentId: string | undefined
        while (parentRef) {
          if (seen.has(parentRef))
            throw new HotsauceError('bad_request', 'Imported tasks contain a parent cycle')
          seen.add(parentRef)
          parentId = ids.get(parentRef)
          if (!parentId) return undefined
          const row = incoming.get(parentRef)
          if (row) parentRef = row.parentRef
          else {
            const prior = existing.get(parentRef)
            return prior?.record.fm.parent ?? parentId
          }
        }
        return parentId
      }
      const desired = new Map<
        string,
        { row: ImportedTask; parent: string | undefined; fm: TaskFrontmatter; text: string }
      >()
      for (const [ref, row] of incoming) {
        const file = newTaskFile({
          ...row,
          id: ids.get(ref),
          createdBy: principal.email,
          created: existing.get(ref)?.record.fm.created ?? isoNow(this.#now()),
        })
        const fm = parseTask(parseFrontmatter(file.text).data)
        if (!fm) throw new HotsauceError('bad_request', 'Invalid imported task')
        desired.set(ref, { row, parent: parentOf(ref), fm, text: file.text })
      }
      const desiredById = new Map([...desired.values()].map((d) => [d.fm.id, d]))
      let imported = 0
      let updated = 0
      const projects = new Set<string>()
      const changes: Array<{ path: string; content: string | null }> = []
      for (const [ref, next] of desired) {
        const prior = existing.get(ref)
        const parent = next.parent
          ? (desiredById.get(next.parent)?.fm ??
            snapshot.tasks.find((t) => t.record.id === next.parent)?.record.fm)
          : undefined
        const fields: Record<string, unknown> = { parent: next.parent }
        for (const key of [
          'title',
          'priority',
          'due',
          'tz',
          'recur',
          'project',
          'section',
          'labels',
          'assignee',
          'source',
        ] as const)
          fields[key] = next.fm[key]
        if (parent) {
          fields.project = parent.project
          fields.section = parent.section
        }
        let content = patchFrontmatter(prior?.content ?? next.text, fields)
        if (prior) {
          const body = parseFrontmatter(content).body
          content = content.slice(0, content.length - body.length) + bodyFor(next.row.notes ?? '')
        }
        if (content === prior?.content) continue
        changes.push({ path: taskPath(next.fm.id), content })
        if (prior) updated++
        else imported++
        if (fields.project) projects.add(String(fields.project))
      }
      // Reimports can move a parent without including all its children. Keep those children
      // attached in the same project/section; a newly open child reopens a completed parent.
      const finalFiles = new Map(snapshot.tasks.map((t) => [t.record.path, t.content]))
      for (const change of changes)
        if (change.content !== null) finalFiles.set(change.path, change.content)
      const finalTasks = new Map<string, { path: string; content: string; fm: TaskFrontmatter }>(
        [...finalFiles].flatMap(([path, content]) => {
          const fm = parseTask(parseFrontmatter(content).data)
          return fm ? [[fm.id, { path, content, fm }] as const] : []
        }),
      )
      const replace = (path: string, content: string) => {
        const prior = changes.find((c) => c.path === path)
        if (prior) prior.content = content
        else changes.push({ path, content })
      }
      for (const child of finalTasks.values()) {
        if (!child.fm.parent) continue
        const parent = finalTasks.get(child.fm.parent)
        if (!parent || parent.fm.parent)
          throw new HotsauceError('bad_request', 'Subtasks can only be one level deep')
        if (child.fm.project !== parent.fm.project || child.fm.section !== parent.fm.section) {
          child.content = patchFrontmatter(child.content, {
            project: parent.fm.project,
            section: parent.fm.section,
          })
          replace(child.path, child.content)
        }
        if (child.fm.status === 'open' && parent.fm.status === 'done') {
          parent.content = patchFrontmatter(parent.content, {
            status: 'open',
            completed: undefined,
            completed_by: undefined,
            completion_id: undefined,
          })
          parent.fm.status = 'open'
          replace(parent.path, parent.content)
        }
      }
      if (!changes.length) return { imported: 0, skipped: rows.length, projects: [] }
      try {
        await this.#commit(principal, space, {
          changes,
          guards: [{ path: 'tasks', blobOid: snapshot.treeOid }],
          message: `tasks: import ${imported + updated} from Todoist`,
          via: undefined,
        })
        return {
          imported,
          skipped: rows.length - imported - updated,
          ...(updated ? { updated } : {}),
          projects: [...projects].sort((a, b) => a.localeCompare(b)),
        }
      } catch (err) {
        if (!(err instanceof HotsauceError && err.code === 'conflict') || attempt >= WRITE_ATTEMPTS)
          throw err
      }
    }
  }

  /** Commits new task files (a reviewed voice capture) in one commit. */
  async addMany(
    principal: Principal,
    space: string,
    tasks: Array<Omit<NewTask, 'createdBy'>>,
    message: string,
    via?: string,
  ): Promise<void> {
    this.#assertAccess(principal, space)
    if (tasks.length === 0) return
    const created = isoNow(this.#now())
    const changes = tasks.map((t) => {
      const file = newTaskFile({ ...t, createdBy: principal.email, created: t.created ?? created })
      return { path: file.path, content: file.text }
    })
    await this.#commit(principal, space, { changes, message, via })
  }

  // ── internals ────────────────────────────────────────────────────────────

  #assertAccess(principal: Principal, space: string): void {
    if (!this.#spaces.canAccess(principal, space)) {
      throw new HotsauceError('forbidden', `You don't have access to the space "${space}"`)
    }
  }

  #assertAssignable(space: string, assignee: string | undefined, principal: Principal): void {
    if (space !== TEAM_SPACE && assignee && !isMemberEmail(principal, assignee)) {
      throw new HotsauceError(
        'bad_request',
        'A personal task can’t be assigned to someone else; move it to Team first',
      )
    }
  }

  async #personal(principal: Principal): Promise<Set<string>> {
    return personalOf(await this.#spaces.visibleSpaces(principal))
  }

  async #familySnapshot(space: string): Promise<FamilySnapshot> {
    const snapshot = await this.#git.readDirectorySnapshot(space, 'tasks')
    const tasks: FamilySnapshot['tasks'] = []
    for (const file of snapshot.files) {
      const id = taskIdOf(file.path)
      if (!id) continue
      try {
        const parsed = parseFrontmatter(file.content)
        const fm = parseTask(parsed.data)
        if (fm)
          tasks.push({
            content: file.content,
            notes: notesOf(parsed.body),
            record: { space, path: file.path, id, blobOid: file.blobOid, fm },
          })
      } catch (err) {
        if (!(err instanceof FrontmatterError)) throw err
      }
    }
    return { treeOid: snapshot.treeOid, tasks }
  }

  #familyFile(snapshot: FamilySnapshot, id: string) {
    const file = snapshot.tasks.find((t) => t.record.id === id)
    if (!file) throw new HotsauceError('not_found', 'That task is not available')
    return file
  }

  async #writeFamily(
    principal: Principal,
    space: string,
    id: string,
    verb: string,
    via: string | undefined,
    edit: (
      snapshot: FamilySnapshot,
      root: FamilySnapshot['tasks'][number],
    ) =>
      | Array<{ path: string; content: string | null }>
      | Promise<Array<{ path: string; content: string | null }>>,
  ): Promise<void> {
    this.#assertAccess(principal, space)
    for (let attempt = 1; ; attempt++) {
      const snapshot = await this.#familySnapshot(space)
      const root = this.#familyFile(snapshot, id)
      const changes = await edit(snapshot, root)
      if (!changes.length) return
      try {
        await this.#commit(principal, space, {
          changes,
          verb,
          title: root.record.fm.title,
          via,
          guards: [{ path: 'tasks', blobOid: snapshot.treeOid }],
        })
        return
      } catch (err) {
        if (!(err instanceof HotsauceError && err.code === 'conflict') || attempt >= WRITE_ATTEMPTS)
          throw err
      }
    }
  }

  #parentFields(
    snapshot: FamilySnapshot,
    id: string,
    parent: string | null | undefined,
    input: TaskPatch,
  ): Record<string, unknown> {
    if (!parent) return {}
    if (!TASK_ID.test(parent)) throw new HotsauceError('bad_request', 'Invalid parent task id')
    if (parent === id || snapshot.tasks.some((t) => t.record.fm.parent === id))
      throw new HotsauceError('bad_request', 'Subtasks can only be one level deep')
    const target = this.#familyFile(snapshot, parent).record.fm
    if (target.parent) throw new HotsauceError('bad_request', 'Subtasks can only be one level deep')
    if (target.status === 'done')
      throw new HotsauceError('bad_request', 'Reopen the parent before adding a subtask')
    if (input.project !== undefined && (input.project?.trim() || undefined) !== target.project)
      throw new HotsauceError('bad_request', 'A subtask uses its parent’s project')
    if (input.section !== undefined && (input.section?.trim() || undefined) !== target.section)
      throw new HotsauceError('bad_request', 'Move the parent to change its section')
    return { parent, project: target.project, section: target.section }
  }

  #records(spaces: Space[]): TaskRecord[] {
    const out: TaskRecord[] = []
    for (const s of spaces) {
      for (const row of this.#index.listFiles({ space: s.name, kind: 'task' })) {
        const id = taskIdOf(row.path)
        const fm = id ? parseTask(row.frontmatter) : null
        if (id && fm) out.push({ space: s.name, path: row.path, id, blobOid: row.blobOid, fm })
      }
    }
    return out
  }

  #searchPaths(q: string, spaces: Space[]): Set<string> {
    const hits = this.#index.search(q, {
      spaces: spaces.map((s) => s.name),
      kinds: ['task'],
      limit: 100,
    })
    return new Set(hits.map((h) => `${h.space}\n${h.path}`))
  }

  async #read(
    space: string,
    id: string,
  ): Promise<{ content: string; record: TaskRecord; notes: string }> {
    if (!TASK_ID.test(id)) throw new HotsauceError('not_found', `No task ${id} in ${space}`)
    const path = taskPath(id)
    let file: { content: string; blobOid: string }
    try {
      file = await this.#git.readFile(space, path)
    } catch (err) {
      if (err instanceof HotsauceError && err.code === 'not_found') {
        throw new HotsauceError('not_found', `No task ${id} in ${space}`)
      }
      throw err
    }
    let parsed: ReturnType<typeof parseFrontmatter>
    try {
      parsed = parseFrontmatter(file.content)
    } catch (err) {
      if (err instanceof FrontmatterError) throw new HotsauceError('bad_request', err.message)
      throw err
    }
    const fm = parseTask(parsed.data)
    if (!fm) throw new HotsauceError('bad_request', `${path} in ${space} isn’t a task`)
    return {
      content: file.content,
      record: { space, path, id, blobOid: file.blobOid, fm },
      notes: notesOf(parsed.body),
    }
  }

  async #exists(space: string, path: string): Promise<boolean> {
    try {
      await this.#git.readFile(space, path)
      return true
    } catch (err) {
      if (err instanceof HotsauceError && err.code === 'not_found') return false
      throw err
    }
  }

  /** Title and notes of an earlier version, or null when that blob isn't a task. */
  async #textAt(space: string, blobOid: string): Promise<{ title: string; notes: string } | null> {
    const content = await this.#git.readBlobText(space, blobOid)
    try {
      const parsed = parseFrontmatter(content)
      const fm = parseTask(parsed.data)
      return fm ? { title: fm.title, notes: notesOf(parsed.body) } : null
    } catch {
      return null
    }
  }

  /** Frontmatter keys for the fields `input` sets (undefined deletes a key). */
  #fields(
    principal: Principal,
    input: TaskPatch,
    current: TaskFrontmatter | null,
    today: string,
  ): Record<string, unknown> {
    const f: Record<string, unknown> = {}
    if (input.title !== undefined) {
      const title = singleLine(input.title)
      if (!title) throw new HotsauceError('bad_request', 'A task needs a title')
      f.title = title
    }
    if (input.priority !== undefined) {
      if (![1, 2, 3, 4].includes(input.priority)) {
        throw new HotsauceError('bad_request', 'Priority is 1 (most urgent) to 4 (none)')
      }
      f.priority = input.priority === 4 ? undefined : input.priority
    }
    if (input.due !== undefined) {
      if (input.due === null) {
        f.due = undefined
        f.tz = undefined
      } else {
        assertDue(input.due)
        f.due = input.due
        const tz = input.tz ?? current?.tz ?? 'UTC'
        assertTimeZone(tz)
        f.tz = isTimed(input.due) ? tz : undefined
      }
    }
    if (input.recur !== undefined) {
      if (input.recur === null || input.recur.trim() === '') {
        f.recur = undefined
      } else {
        const rule = normalizeRecurrence(input.recur)
        if (!rule) {
          throw new HotsauceError('bad_request', `Couldn’t understand the repeat “${input.recur}”`)
        }
        f.recur = rule
        const due = 'due' in f ? f.due : current?.due
        if (!due) f.due = firstOccurrence(rule, today)
      }
    }
    if (input.project !== undefined) f.project = input.project?.trim() || undefined
    if (input.project !== undefined && f.project !== current?.project) f.section = undefined
    if (input.section !== undefined) {
      const section = input.section?.trim()
      if (section && (section.length > 200 || /[\r\n]/.test(section)))
        throw new HotsauceError('bad_request', 'Invalid section')
      f.section = section || undefined
    }
    if (input.parent !== undefined) {
      if (input.parent && !TASK_ID.test(input.parent))
        throw new HotsauceError('bad_request', 'Invalid parent task id')
      f.parent = input.parent || undefined
    }
    if (input.labels !== undefined) {
      const labels = [...new Set(input.labels.map((l) => l.trim()).filter(Boolean))]
      f.labels = labels.length > 0 ? labels : undefined
    }
    if (input.assignee !== undefined) {
      f.assignee = input.assignee
        ? resolveAssignee(input.assignee, this.people(principal))
        : undefined
    }
    if (input.order !== undefined) f.order = input.order ?? undefined
    if (input.source !== undefined) f.source = input.source
    return f
  }

  /** Read → edit → commit, unchanged-guarded and retried on a concurrent change. */
  async #edit(
    principal: Principal,
    space: string,
    id: string,
    verb: string,
    via: string | undefined,
    edit: (
      cur: { content: string; fm: TaskFrontmatter; notes: string },
      blobOid: string,
    ) => Promise<string | null>,
    relation?: TaskPatch,
  ): Promise<TaskView> {
    for (let attempt = 1; ; attempt++) {
      const snapshot = relation ? await this.#familySnapshot(space) : null
      const file = snapshot ? this.#familyFile(snapshot, id) : await this.#read(space, id)
      const cur = { content: file.content, fm: file.record.fm, notes: file.notes }
      let text: string | null
      try {
        text = await edit(cur, file.record.blobOid)
      } catch (err) {
        if (err instanceof FrontmatterError) throw new HotsauceError('bad_request', err.message)
        throw err
      }
      if (text === null) {
        return toView(file.record, file.notes, principal, await this.#personal(principal))
      }
      const changes = [{ path: file.record.path, content: text }]
      if (snapshot) {
        const fm = parseTask(parseFrontmatter(text).data)
        if (!fm) throw new HotsauceError('bad_request', 'Invalid task')
        const inherited = this.#parentFields(snapshot, id, fm.parent, relation ?? {})
        text = patchFrontmatter(text, inherited)
        changes[0] = { path: file.record.path, content: text }
        const next = parseTask(parseFrontmatter(text).data)
        if (next && !next.parent) {
          for (const child of snapshot.tasks.filter((t) => t.record.fm.parent === id)) {
            if (
              child.record.fm.project === next.project &&
              child.record.fm.section === next.section
            )
              continue
            changes.push({
              path: child.record.path,
              content: patchFrontmatter(child.content, {
                project: next.project,
                section: next.section,
              }),
            })
          }
        }
      }
      const title = parseTask(parseFrontmatter(text).data)?.title ?? cur.fm.title
      try {
        await this.#commit(principal, space, {
          changes,
          verb,
          title,
          via,
          unchanged: { path: file.record.path, blobOid: file.record.blobOid },
          ...(snapshot ? { guards: [{ path: 'tasks', blobOid: snapshot.treeOid }] } : {}),
        })
        return this.get(principal, space, id)
      } catch (err) {
        if (
          !(err instanceof HotsauceError && err.code === 'conflict') ||
          attempt >= WRITE_ATTEMPTS
        ) {
          throw err
        }
      }
    }
  }

  /**
   * Moves the task file into the trash in one commit, retried on a concurrent change.
   * `beforeCommit` sees the content about to be trashed (a move keeps its copy up to date).
   */
  async #trash(
    principal: Principal,
    space: string,
    id: string,
    verb: 'delete' | 'move',
    via: string | undefined,
    beforeCommit?: (content: string) => Promise<void>,
  ): Promise<{ result: CommitResult; trashPath: string }> {
    const day = isoNow(this.#now()).slice(0, 10)
    for (let attempt = 1; ; attempt++) {
      const snapshot = await this.#familySnapshot(space)
      const file = this.#familyFile(snapshot, id)
      if (
        verb === 'move' &&
        (file.record.fm.parent || snapshot.tasks.some((t) => t.record.fm.parent === id))
      )
        throw new HotsauceError(
          'conflict',
          'This task gained subtasks while moving; reload and try again',
        )
      await beforeCommit?.(file.content)
      let trashPath = `${SPACE_LAYOUT.trash}/${day}/${file.record.path}`
      if (await this.#exists(space, trashPath)) {
        trashPath = `${SPACE_LAYOUT.trash}/${day}-${id.slice(-8)}/${file.record.path}`
      }
      try {
        const result = await this.#commit(principal, space, {
          changes: [
            { path: trashPath, content: file.content },
            { path: file.record.path, content: null },
            // A deleted task takes its conversation with it (ARCHITECTURE §27.1). One moved to a
            // personal space keeps it in the team space, out of sight until it is moved back.
            ...(verb === 'delete' ? commentRemovals(this.#index, space, [file.record.path]) : []),
          ],
          verb,
          title: file.record.fm.title,
          via,
          unchanged: { path: file.record.path, blobOid: file.record.blobOid },
          guards: [{ path: 'tasks', blobOid: snapshot.treeOid }],
        })
        return { result, trashPath }
      } catch (err) {
        if (
          !(err instanceof HotsauceError && err.code === 'conflict') ||
          attempt >= WRITE_ATTEMPTS
        ) {
          throw err
        }
      }
    }
  }

  async #commit(
    principal: Principal,
    space: string,
    args: {
      changes: Array<{ path: string; content: string | null }>
      verb?: string
      title?: string
      message?: string
      via: string | undefined
      unchanged?: { path: string; blobOid: string | null }
      guards?: Array<{ path: string; blobOid: string | null }>
      sectionCatalog?: boolean
    },
  ): Promise<CommitResult> {
    const message = withVia(
      args.message ??
        formatCommitMessage({ app: 'tasks', verb: args.verb ?? 'edit', title: args.title ?? '' }),
      args.via,
    )
    const guards = args.guards ?? []
    const changes = [...args.changes]
    // Add implicit sections in the same commit, including quick add and bulk imports.
    if (args.sectionCatalog !== false) {
      const additions = new Map<string, Set<string>>()
      for (const change of changes) {
        if (!change.content || !taskIdOf(change.path)) continue
        const task = parseTask(parseFrontmatter(change.content).data)
        if (!task?.section) continue
        const path = `.hearth/tasks/sections/${sectionKey(space, task.project ?? '')}.json`
        const names = additions.get(path) ?? new Set<string>()
        names.add(task.section)
        additions.set(path, names)
      }
      for (const [path, names] of additions) {
        const file = await this.#sectionFile(space, path)
        const saved: unknown = file ? JSON.parse(file.content) : []
        if (!Array.isArray(saved) || !saved.every((n) => typeof n === 'string'))
          throw new HotsauceError('conflict', 'Invalid section list')
        guards.push({ path, blobOid: file?.blobOid ?? null })
        const all = new Set([...saved, ...names])
        if (all.size > saved.length)
          changes.push({ path, content: `${JSON.stringify([...all])}\n` })
      }
    }
    const result = await this.#git.commit(space, {
      changes,
      guards,
      author: { name: principal.name, email: principal.email },
      message,
      ...(args.unchanged ? { unchanged: args.unchanged } : {}),
    })
    await this.#syncer.afterHeadChanged(space)
    return result
  }

  async #viewOf(
    principal: Principal,
    space: string,
    path: string,
    text: string,
    result: CommitResult,
  ): Promise<TaskView> {
    if (result.status === 'conflict') throw new HotsauceError('internal', 'Unexpected conflict')
    const parsed = parseFrontmatter(text)
    const fm = parseTask(parsed.data)
    const id = taskIdOf(path)
    if (!fm || !id) throw new HotsauceError('internal', `${path} isn’t a task after writing it`)
    return toView(
      { space, path, id, blobOid: result.blobOid, fm },
      notesOf(parsed.body),
      principal,
      await this.#personal(principal),
    )
  }

  /**
   * Ticks (or, reopening, unticks) the meeting line a task came from. A note that moved on is
   * logged and left alone.
   */
  async #tickMeetingItem(
    principal: Principal,
    source: TaskSource | null,
    verb: 'complete' | 'reopen' = 'complete',
  ): Promise<void> {
    if (source?.kind !== 'meeting' || !source.space || !source.path || !source.line) return
    if (!source.text || !this.#spaces.canAccess(principal, source.space)) return
    try {
      await (verb === 'reopen' ? reopenActionItem : completeActionItem)(
        {
          git: this.#git,
          afterCommit: async (space) => {
            await this.#syncer.afterHeadChanged(space)
          },
        },
        principal,
        { space: source.space, path: source.path, line: source.line, text: source.text },
      )
    } catch (err) {
      this.#log(
        `tasks: couldn't tick ${source.space}:${source.path}#L${source.line}: ${err instanceof Error ? err.message : err}`,
      )
    }
  }
}

function personalOf(spaces: Space[]): Set<string> {
  return new Set(spaces.filter((s) => s.kind === 'personal').map((s) => s.name))
}

function touchesText(patch: TaskPatch): boolean {
  return patch.title !== undefined || patch.notes !== undefined
}

/** `readFile` from the index's body of each file: the text after the frontmatter. */
function indexReader(index: Pick<Index, 'bodyAt'>): Pick<GitStore, 'readFile'> {
  return {
    readFile: async (space, path) => {
      const at = index.bodyAt(space, path)
      if (at === null) throw new HotsauceError('not_found', `${path} is not indexed`)
      // Blank lines where the frontmatter was, so to-do line numbers are the file's own.
      const content = '\n'.repeat(at.line - 1) + at.body
      return { content, blobOid: '' } as Awaited<ReturnType<GitStore['readFile']>>
    },
  }
}
