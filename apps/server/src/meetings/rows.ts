import type { Index } from '../index/index.js'

/** One indexed meeting note as the index lists it: kept frozen, so no caller can change it. */
export interface MeetingRow {
  readonly path: string
  readonly title: string
  /** The note's blob id as indexed (the offline copy's warm-up skips a note it holds at this id). */
  readonly blobOid: string
  /** The parsed frontmatter, or null when the note has none. Any `type`, not only `meeting`. */
  readonly frontmatter: Readonly<Record<string, unknown>> | null
}

export interface SpaceMeetingRows {
  /** In path order, as `listFiles` returns them. */
  readonly meetings: readonly MeetingRow[]
  /** Paths of the space's indexed transcripts. */
  readonly transcripts: ReadonlySet<string>
}

type RowIndex = Pick<Index, 'listFiles' | 'changeCount'>

interface Kept extends SpaceMeetingRows {
  readonly count: number
}

/** Per index, per space: what was read and the change count it was read at. */
const kept = new WeakMap<RowIndex, Map<string, Kept>>()

/**
 * A space's meeting rows and transcript paths, read from the index once and kept until the index
 * says the space changed (`changeCount`), as Tasks keeps its parsed records. Today, Meetings, the
 * calendar, series context and People each read every meeting row, often more than once per page.
 * Only what the index holds is kept: anything per member or per moment (an attendee's home
 * address, which follows the sign-in record) is worked out by the caller on every call.
 * `prefix` narrows to paths under a folder (with its trailing slash), as `listFiles` would.
 */
export function meetingRows(index: RowIndex, space: string, prefix?: string): SpaceMeetingRows {
  const all = spaceRows(index, space)
  if (!prefix) return all
  return {
    meetings: all.meetings.filter((m) => m.path.startsWith(prefix)),
    transcripts: new Set([...all.transcripts].filter((p) => p.startsWith(prefix))),
  }
}

function spaceRows(index: RowIndex, space: string): SpaceMeetingRows {
  // The count before the rows, so rows read after it are never older than the count kept.
  const count = index.changeCount(space)
  let spaces = kept.get(index)
  if (!spaces) {
    spaces = new Map()
    kept.set(index, spaces)
  }
  const had = spaces.get(space)
  if (had && had.count === count) return had
  const meetings = index
    .listFiles({ space, kind: 'meeting' })
    .map(({ path, title, blobOid, frontmatter }) =>
      deepFreeze({ path, title, blobOid, frontmatter }),
    )
  const transcripts = new Set(index.listFiles({ space, kind: 'transcript' }).map((f) => f.path))
  const fresh: Kept = { count, meetings: Object.freeze(meetings), transcripts }
  spaces.set(space, fresh)
  return fresh
}

/** Freezes `value` and everything in it, so a kept row can't be changed through a view of it. */
function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const v of Object.values(value)) deepFreeze(v)
    Object.freeze(value)
  }
  return value
}
