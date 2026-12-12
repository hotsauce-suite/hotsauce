// Who's waiting on me (docs/PLAN-waiting.md): how long a wait has run, in workdays, and when it is
// ready to nudge. Pure: the server works out the waits from comments and tasks.

import { localNow } from './tasks.js'

/** A wait comes back to the waiter, with a Nudge button, after this many workdays with no reply. */
export const NUDGE_AFTER_WORKDAYS = 3

const DAY_MS = 86_400_000

/**
 * The workdays (Monday to Friday) after the day `since` fell on in `timeZone`, up to and including
 * `today` (the member's date, YYYY-MM-DD). A wait begun on a Monday is 3 workdays old on Thursday;
 * one begun on a Friday is 3 on Wednesday. A bad zone counts in UTC.
 */
export function workdaysSince(since: string, today: string, timeZone: string): number {
  const at = new Date(since)
  if (Number.isNaN(at.getTime()) || !/^\d{4}-\d{2}-\d{2}$/.test(today)) return 0
  let start: string
  try {
    start = localNow(at, timeZone).date
  } catch {
    start = at.toISOString().slice(0, 10)
  }
  const from = Date.parse(`${start}T00:00:00Z`)
  const to = Date.parse(`${today}T00:00:00Z`)
  if (!(to > from)) return 0
  let n = 0
  for (let t = from + DAY_MS; t <= to; t += DAY_MS) {
    const day = new Date(t).getUTCDay()
    if (day !== 0 && day !== 6) n++
    // Waits older than a few months read the same; no need to walk every day.
    if (n > 999) break
  }
  return n
}

/**
 * Whether a wait is ready to nudge: 3 workdays with no reply, and for a task with a due date, only
 * once that date (YYYY-MM-DD, perhaps with a time) is before `today`. A mention (or nudge) made
 * after the due date starts the 3 workdays again, so a nudge on a late task takes it off the list.
 * `since` is when the wait began, an ISO instant.
 */
export function readyToNudge(
  workdays: number,
  today: string,
  due?: string | null,
  since?: string,
): boolean {
  if (!due) return workdays >= NUDGE_AFTER_WORKDAYS
  const day = due.slice(0, 10)
  if (day >= today) return false
  return since && since.slice(0, 10) > day ? workdays >= NUDGE_AFTER_WORKDAYS : true
}

/** The comment Nudge adds, naming the person waited on as `mention` ("@Rajiv Shah"). */
export function nudgeText(mention: string): string {
  return `${mention}, a gentle nudge on this one when you get a moment.`
}
