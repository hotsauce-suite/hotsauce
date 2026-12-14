// Tidy suggestions (docs/PLAN-tidy.md): Links, Tasks and Files each notice their own clutter
// ("14 pages unread for 2 months") and put it away only when the member confirms. What was put
// away, and which suggestions the member said "Not now" to, is one JSON file in their personal
// space, `.hearth/tidy.json`. Everything here is pure.

import { z } from 'zod'

export const TIDY_PATH = '.hearth/tidy.json'
export const TIDY_APPS = ['links', 'tasks', 'files'] as const
export type TidyApp = (typeof TIDY_APPS)[number]

/** The line at the top of an app shows from this many items; the ⋯ menu shows any number (Q4). */
export const TIDY_SHOW_FROM = 5
/** A link saved this many days ago and never opened is clutter (Q1). */
export const STALE_LINK_DAYS = 60
/** An undated task made this many days ago is clutter (Q2). */
export const STALE_TASK_DAYS = 30
/** "Not now" hides an app's line this long (Q5). */
export const TIDY_SNOOZE_DAYS = 30
/** "Recently tidied" keeps a batch this long (Q6). */
export const TIDY_KEEP_DAYS = 30
/** Batches kept at most, newest first. */
export const MAX_TIDY_RUNS = 30
/** Items in one suggestion at most. */
export const MAX_TIDY_ITEMS = 200

const DAY_MS = 86_400_000

export interface TidyRef {
  space: string
  id: string
}

export interface TidyRunItem extends TidyRef {
  title: string
  /** Where a trashed task or file went, to bring it back; absent for a link (it was marked done). */
  trash?: string | undefined
}

export interface TidyRun {
  id: string
  app: TidyApp
  /** When it was tidied (ISO). */
  at: string
  items: TidyRunItem[]
  /** When it was brought back (ISO); absent while it is still put away. */
  undone?: string | undefined
}

export interface TidyFile {
  schema: 1
  /** Per app, until when (ISO) its line stays hidden. */
  snoozed: Partial<Record<TidyApp, string>>
  runs: TidyRun[]
}

export const emptyTidyFile = (): TidyFile => ({ schema: 1, snoozed: {}, runs: [] })

export const isTidyApp = (v: unknown): v is TidyApp =>
  typeof v === 'string' && (TIDY_APPS as readonly string[]).includes(v)

const Instant = z
  .string()
  .max(40)
  .refine((s) => !Number.isNaN(Date.parse(s)))
const Text = z.string().min(1).max(400)
const RawItem = z.object({
  space: z.string().min(1).max(200),
  id: z.string().min(1).max(100),
  title: z.string().max(400).catch(''),
  trash: z.string().max(600).optional().catch(undefined),
})
const RawRun = z.looseObject({
  id: Text,
  app: z.enum(TIDY_APPS),
  at: Instant,
  items: z.array(z.unknown()),
  undone: Instant.optional().catch(undefined),
})

/** Reads the file (or a parsed value). Anything not understood reads as empty (R1). */
export function parseTidyFile(input: string | unknown): TidyFile {
  let data: unknown = input
  if (typeof input === 'string') {
    try {
      data = JSON.parse(input)
    } catch {
      return emptyTidyFile()
    }
  }
  if (!data || typeof data !== 'object' || (data as { schema?: unknown }).schema !== 1)
    return emptyTidyFile()
  const raw = data as { snoozed?: unknown; runs?: unknown }
  const snoozed: TidyFile['snoozed'] = {}
  if (raw.snoozed && typeof raw.snoozed === 'object') {
    for (const [app, until] of Object.entries(raw.snoozed)) {
      if (isTidyApp(app) && Instant.safeParse(until).success) snoozed[app] = until as string
    }
  }
  const runs: TidyRun[] = []
  for (const r of Array.isArray(raw.runs) ? raw.runs : []) {
    const run = RawRun.safeParse(r)
    if (!run.success) continue
    const items = run.data.items.flatMap((i) => {
      const item = RawItem.safeParse(i)
      if (!item.success) return []
      const out: TidyRunItem = {
        space: item.data.space,
        id: item.data.id,
        title: item.data.title,
      }
      if (item.data.trash) out.trash = item.data.trash
      return [out]
    })
    const out: TidyRun = { id: run.data.id, app: run.data.app, at: run.data.at, items }
    if (run.data.undone) out.undone = run.data.undone
    runs.push(out)
  }
  return { schema: 1, snoozed, runs }
}

/** Stable text: keys in a fixed order, runs newest first, two-space indent, one final newline. */
export function serializeTidyFile(file: TidyFile): string {
  const snoozed: Record<string, string> = {}
  for (const app of TIDY_APPS) {
    const until = file.snoozed[app]
    if (until) snoozed[app] = until
  }
  const runs = [...file.runs]
    .sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id))
    .map((r) => ({
      id: r.id,
      app: r.app,
      at: r.at,
      items: r.items.map((i) => ({
        space: i.space,
        id: i.id,
        title: i.title,
        ...(i.trash ? { trash: i.trash } : {}),
      })),
      ...(r.undone ? { undone: r.undone } : {}),
    }))
  return `${JSON.stringify({ schema: 1, snoozed, runs }, null, 2)}\n`
}

/** Drops batches older than TIDY_KEEP_DAYS and snoozes that have passed; keeps MAX_TIDY_RUNS. */
export function pruneTidyFile(file: TidyFile, now: Date): TidyFile {
  const cutoff = new Date(now.getTime() - TIDY_KEEP_DAYS * DAY_MS).toISOString()
  const snoozed: TidyFile['snoozed'] = {}
  for (const app of TIDY_APPS) {
    const until = file.snoozed[app]
    if (until && Date.parse(until) > now.getTime()) snoozed[app] = until
  }
  const runs = file.runs
    .filter((r) => Date.parse(r.at) >= Date.parse(cutoff))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, MAX_TIDY_RUNS)
  return { schema: 1, snoozed, runs }
}

/** Whether "Not now" still hides the app's line. */
export function isSnoozed(file: TidyFile, app: TidyApp, now: Date): boolean {
  const until = file.snoozed[app]
  return until !== undefined && Date.parse(until) > now.getTime()
}

export function snoozeUntil(now: Date): string {
  return new Date(now.getTime() + TIDY_SNOOZE_DAYS * DAY_MS).toISOString()
}

// ── the rules (R2) ──────────────────────────────────────────────────────────

export interface TidyLinkCandidate extends TidyRef {
  savedBy: string
  saved: string
  archived: boolean
  /** True once the member has opened it (they have a reading place). */
  opened: boolean
}

/** Q1: the member's own saves, not done, never opened, saved STALE_LINK_DAYS+ days ago. Oldest first. */
export function staleLinks<T extends TidyLinkCandidate>(links: T[], me: string, now: Date): T[] {
  const cutoff = now.getTime() - STALE_LINK_DAYS * DAY_MS
  const who = me.toLowerCase()
  return links
    .filter(
      (l) =>
        l.savedBy.toLowerCase() === who &&
        !l.archived &&
        !l.opened &&
        Number.isFinite(Date.parse(l.saved)) &&
        Date.parse(l.saved) <= cutoff,
    )
    .sort((a, b) => a.saved.localeCompare(b.saved) || a.id.localeCompare(b.id))
    .slice(0, MAX_TIDY_ITEMS)
}

export interface TidyTaskCandidate extends TidyRef {
  status: 'open' | 'done'
  due: string | null
  recur: string | null
  createdBy: string
  assignee: string | null
  created: string
}

/**
 * Q2: open tasks the member made, with no due date, not repeating, not assigned to anyone else,
 * made STALE_TASK_DAYS+ days ago. Oldest first.
 */
export function staleTasks<T extends TidyTaskCandidate>(tasks: T[], me: string, now: Date): T[] {
  const cutoff = now.getTime() - STALE_TASK_DAYS * DAY_MS
  const who = me.toLowerCase()
  return tasks
    .filter(
      (t) =>
        t.status === 'open' &&
        !t.due &&
        !t.recur &&
        t.createdBy.toLowerCase() === who &&
        (t.assignee === null || t.assignee.toLowerCase() === who) &&
        Number.isFinite(Date.parse(t.created)) &&
        Date.parse(t.created) <= cutoff,
    )
    .sort((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id))
    .slice(0, MAX_TIDY_ITEMS)
}

export interface TidyFileCandidate extends TidyRef {
  /** The folder in Files; copies other apps keep (Links' PDFs, form answers) are left alone. */
  folder: string
  sha256: string
  createdBy: string
  createdAt: string
  /** A file that deletes itself is left alone. */
  deleteAfter: string | null
}

/** Folders other apps fill with files they point at: a copy there is never "extra". */
export const TIDY_KEPT_FOLDERS = ['Links', 'Forms']

const inKeptFolder = (folder: string) =>
  TIDY_KEPT_FOLDERS.some((k) => folder === k || folder.startsWith(`${k}/`))

/**
 * Q3: extra copies of the same bytes the member uploaded into the same space. The oldest copy
 * stays (ties: the smaller id); every other copy is returned, oldest first. Files in the folders
 * Links and Forms keep (TIDY_KEPT_FOLDERS) are neither offered nor counted.
 */
export function duplicateFiles<T extends TidyFileCandidate>(files: T[], me: string): T[] {
  const who = me.toLowerCase()
  const groups = new Map<string, T[]>()
  for (const f of files) {
    if (f.createdBy.toLowerCase() !== who || f.deleteAfter !== null || inKeptFolder(f.folder))
      continue
    const key = `${f.space}\u0000${f.sha256}`
    const list = groups.get(key)
    if (list) list.push(f)
    else groups.set(key, [f])
  }
  const extra: T[] = []
  for (const list of groups.values()) {
    if (list.length < 2) continue
    list.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    extra.push(...list.slice(1))
  }
  return extra
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .slice(0, MAX_TIDY_ITEMS)
}

/** The suggestion's words: "14 pages unread for 2 months". */
export function tidyLabel(app: TidyApp, count: number): string {
  const n = (one: string, many: string) => `${count} ${count === 1 ? one : many}`
  if (app === 'links') return `${n('page', 'pages')} unread for 2 months`
  if (app === 'tasks') return `${n('task', 'tasks')} with no date for 30 days`
  return `${n('duplicate copy', 'duplicate copies')} of your files`
}

/** The button's verb: links are archived (marked done), tasks and files go to the trash. */
export function tidyVerb(app: TidyApp): 'Archive' | 'Move to Trash' {
  return app === 'links' ? 'Archive' : 'Move to Trash'
}

/** `.trash/<day>/<path>` → `<path>`; null for anything that isn't in the trash. */
export function untrashedPath(trashPath: string): string | null {
  const m = /^\.trash\/[^/]+\/(.+)$/.exec(trashPath)
  return m?.[1] && !m[1].split('/').includes('..') ? m[1] : null
}
