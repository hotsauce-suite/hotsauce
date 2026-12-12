// Catch me up (docs/PLAN-catch-up.md): when a member last opened each doc, kept as one JSON file in
// their personal space, `.hearth/visits.json`, and the rule for which commits are new to them.
// Everything here is pure.

import { z } from 'zod'

export const VISITS_PATH = '.hearth/visits.json'
/** Visits past this many are dropped when the file is written, the oldest first. */
export const MAX_VISITS = 2_000

/** The doc's newest commit when the member last opened it, and when that was (ISO). */
export interface Visit {
  commit: string
  at: string
}

export interface VisitsState {
  schema: 1
  /** By `visitKey`. */
  docs: Record<string, Visit>
}

export const emptyVisits = (): VisitsState => ({ schema: 1, docs: {} })

/** A doc is known by its `id` when it has one (so a rename keeps the visit), else its path. */
export function visitKey(space: string, idOrPath: string): string {
  return `${space}:${idOrPath}`
}

const Oid = z.string().regex(/^[0-9a-f]{7,64}$/)
const Instant = z
  .string()
  .max(40)
  .refine((s) => !Number.isNaN(Date.parse(s)))
const RawVisit = z.looseObject({ commit: z.unknown(), at: z.unknown() })
const RawState = z.looseObject({ schema: z.literal(1), docs: z.record(z.string(), z.unknown()) })

/** Reads the file (or a parsed value). Anything not understood reads as empty: never an error. */
export function parseVisits(input: string | unknown): VisitsState {
  let data: unknown = input
  if (typeof input === 'string') {
    try {
      data = JSON.parse(input)
    } catch {
      return emptyVisits()
    }
  }
  const raw = RawState.safeParse(data)
  if (!raw.success) return emptyVisits()
  const docs: Record<string, Visit> = {}
  for (const [key, value] of Object.entries(raw.data.docs)) {
    if (key.length > 600 || !key.includes(':')) continue
    const v = RawVisit.safeParse(value)
    if (!v.success) continue
    const commit = Oid.safeParse(v.data.commit)
    const at = Instant.safeParse(v.data.at)
    if (!commit.success || !at.success) continue
    docs[key] = { commit: commit.data, at: new Date(at.data).toISOString() }
  }
  return { schema: 1, docs }
}

/** The file's text: keys sorted, at most `MAX_VISITS` (the most recent kept). */
export function serializeVisits(state: VisitsState): string {
  const clean = parseVisits(state)
  const entries = Object.entries(clean.docs)
    .sort((a, b) => b[1].at.localeCompare(a[1].at) || a[0].localeCompare(b[0]))
    .slice(0, MAX_VISITS)
    .sort((a, b) => a[0].localeCompare(b[0]))
  return `${JSON.stringify({ schema: 1, docs: Object.fromEntries(entries) }, null, 2)}\n`
}

/** The visits after opening a doc whose newest commit is `commit`, at `now`. */
export function recordVisit(
  state: VisitsState,
  key: string,
  commit: string,
  now: Date,
): VisitsState {
  return { schema: 1, docs: { ...state.docs, [key]: { commit, at: now.toISOString() } } }
}

/** One commit that touched the doc, as `catchUpSince` needs it. */
export interface DocCommit {
  oid: string
  /** Author address. */
  email: string
  /** Author date, ISO. */
  date: string
  /** True when an AI tool made it (a `Hotsauce-Via` trailer), even under the member's name. */
  via: boolean
}

export interface CatchUpRange {
  /** The commits that are new to the member, newest first. Never empty. */
  commits: DocCommit[]
  /** Where the changes start (the diff's `from`), or null when nothing older is known. */
  base: string | null
  /** The doc's newest commit (the diff's `to`). */
  head: string
}

/**
 * What changed in a doc since the member's visit (R2). `commits` is the doc's history, newest
 * first. Null when there is nothing to show: no visit yet, or nothing new since.
 */
export function catchUpSince(
  commits: readonly DocCommit[],
  visit: Visit | undefined,
  me: string,
): CatchUpRange | null {
  const head = commits[0]
  if (!head || !visit || visit.commit === head.oid) return null
  const seenAt = commits.findIndex((c) => c.oid === visit.commit)
  let newer: DocCommit[]
  let base: string | null
  if (seenAt >= 0) {
    newer = commits.slice(0, seenAt)
    base = visit.commit
  } else {
    // The visit's commit has left the doc's history (rewritten, or older than we read): go by date.
    const since = Date.parse(visit.at)
    let i = 0
    while (i < commits.length && Date.parse(commits[i]?.date ?? '') > since) i++
    newer = commits.slice(0, i)
    base = commits[i]?.oid ?? null
  }
  // The member's own edits move the line forward: whatever came before them, they have seen.
  const self = me.toLowerCase()
  const mine = newer.findIndex((c) => c.email.toLowerCase() === self && !c.via)
  if (mine >= 0) {
    base = newer[mine]?.oid ?? base
    newer = newer.slice(0, mine)
  }
  if (newer.length === 0) return null
  return { commits: newer, base, head: head.oid }
}
