import { addDays, dueInstant, isTimed, TaskFrontmatter, type TaskSource } from '@hotsauce/format'
import { z } from 'zod'
import { isMemberEmail, type Principal, sameMemberEmail } from '../auth/index.js'
import { HotsauceError } from '../errors.js'
import type { GitStore } from '../git/index.js'
import type { Index } from '../index/index.js'
import { type Space, type SpaceService, TEAM_SPACE } from '../spaces/index.js'
import type { Syncer } from '../sync/index.js'

export const MAX_TASK_LIST = 500
export const WRITE_ATTEMPTS = 3
export const DUE = /^\d{4}-\d{2}-\d{2}(?:T([01]\d|2[0-3]):[0-5]\d)?$/
export const TASK_ID = /^[0-9A-Z]{26}$/
export const CompletionFields = z.object({
  status: z.enum(['open', 'done']).optional(),
  due: z.string().nullable().optional(),
  completed: z.string().nullable().optional(),
  completed_by: z.string().nullable().optional(),
  completion_id: z.string().nullable().optional(),
})
export const CompletionRecord = z.object({
  task: z.string().regex(TASK_ID),
  changes: z.array(
    z.object({ id: z.string().regex(TASK_ID), before: CompletionFields, after: CompletionFields }),
  ),
})
export const COMPLETION_KEYS = [
  'status',
  'due',
  'completed',
  'completed_by',
  'completion_id',
] as const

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
export interface TaskRecord {
  space: string
  path: string
  id: string
  blobOid: string
  fm: TaskFrontmatter
}

export interface FamilySnapshot {
  treeOid: string | null
  tasks: Array<{ record: TaskRecord; content: string; notes: string }>
}

export type TasksGit = Pick<
  GitStore,
  'readFile' | 'readTextFiles' | 'commit' | 'readBlobText' | 'readDirectorySnapshot'
>
export type TasksIndex = Pick<
  Index,
  | 'listFiles'
  | 'listPaths'
  | 'search'
  | 'listSpaces'
  | 'bodies'
  | 'bodyAt'
  | 'getFile'
  | 'filesById'
  | 'changeCount'
>

export interface TasksDeps {
  git: TasksGit
  index: TasksIndex
  spaces: Pick<SpaceService, 'visibleSpaces' | 'canAccess'>
  syncer: Pick<Syncer, 'afterHeadChanged'>
  /** Text leaving the space `from`, with its links to files there naming it (services.ts). */
  linksAcross?: (text: string, from: string) => string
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

export function bodyFor(notes: string): string {
  const trimmed = notes.replace(/\s+$/, '').replace(/^(?:[ \t]*\r?\n)+/, '')
  return trimmed ? `\n${trimmed}\n` : '\n'
}

export function singleLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim()
}

export function isoNow(now: Date): string {
  return now.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

export function assertDue(due: string): void {
  // addDays(d, 0) round-trips only a real calendar date (2026-02-30 comes back as March 2).
  if (!DUE.test(due) || addDays(due.slice(0, 10), 0) !== due.slice(0, 10)) {
    throw new HotsauceError(
      'bad_request',
      `Invalid due date: ${due} (use YYYY-MM-DD or YYYY-MM-DDTHH:mm)`,
    )
  }
}

export function safeInstant(due: string, tz: string | null): string | null {
  try {
    return dueInstant(due, tz ?? 'UTC')
  } catch {
    return null
  }
}

export function toView(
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
    // A copy: the record's labels are shared with every list until the task changes.
    labels: [...(fm.labels ?? [])],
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
export function parseTask(data: unknown): TaskFrontmatter | null {
  const parsed = TaskFrontmatter.safeParse(data)
  return parsed.success ? parsed.data : null
}

export function personalOf(spaces: Space[]): Set<string> {
  return new Set(spaces.filter((s) => s.kind === 'personal').map((s) => s.name))
}

export function touchesText(patch: TaskPatch): boolean {
  return patch.title !== undefined || patch.notes !== undefined
}

/** `readFile` from the index's body of each file: the text after the frontmatter. */
export function indexReader(index: Pick<Index, 'bodyAt'>): Pick<GitStore, 'readFile'> {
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
