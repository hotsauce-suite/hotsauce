// Needs you (docs/PLAN-needs-you.md): the top of Today, what is waiting on the member to act.
// Marks (seen, Done, Later) share For you's file, `.hearth/for-you.json`, so a mention marked in
// one place is marked in the other. A mention keeps its item's id; everything else Needs you lists
// is kept under a key that says what it is, which can never be an item's id (it holds a colon).

import { isCommentableId } from './comments.js'

/** The kinds of things Needs you lists besides mentions. */
export type NeedsYouKind = 'due' | 'sign' | 'checkin' | 'form' | 'wait'

/**
 * The small-updates line's key: its Done is the member's last Clear all. It holds a colon, so no
 * item's id can be the same.
 */
export const NEEDS_YOU_UPDATES_KEY = 'updates:all'

// `+` lets an email like sam+work@… be a part; no part holds `/` or `:`, so a key is never a path.
const PART = /^[A-Za-z0-9][A-Za-z0-9_.@+-]{0,79}$/
const KINDS: readonly NeedsYouKind[] = ['due', 'sign', 'checkin', 'form', 'wait']

/**
 * The key a mark is kept under: `due:<task id>`, `sign:<space>:<envelope id>`,
 * `checkin:<check-in id>:<round date>`, `form:<space>:<form id>`, `wait:<item id>:<email>`
 * (docs/PLAN-waiting.md). Throws on a part that isn't a
 * plain name, so a key is never a path.
 */
export function needsYouKey(kind: NeedsYouKind, ...parts: string[]): string {
  if (parts.length === 0 || parts.length > 2 || !parts.every((p) => PART.test(p))) {
    throw new Error(`Not a Needs you key: ${kind}:${parts.join(':')}`)
  }
  return [kind, ...parts].join(':')
}

/** Whether a string is a key Needs you keeps marks under (not a mention's item id). */
export function isNeedsYouKey(key: string): boolean {
  if (key === NEEDS_YOU_UPDATES_KEY) return true
  const [kind, ...parts] = key.split(':')
  return (
    KINDS.includes(kind as NeedsYouKind) &&
    parts.length >= 1 &&
    parts.length <= 2 &&
    parts.every((p) => PART.test(p))
  )
}

/** Whether marks may be kept under this key: a mention's item, or one of Needs you's keys. */
export function isMarkKey(key: string): boolean {
  return isCommentableId(key) || isNeedsYouKey(key)
}

/**
 * When a task due on `day` (YYYY-MM-DD, or with a time) entered Needs you: the first moment that
 * day exists anywhere (UTC+14). It is before the member's own start of that day wherever they are,
 * so a Later or Done set on that day always holds until the due date changes.
 */
export function dueDayStart(day: string): string {
  return new Date(`${day.slice(0, 10)}T00:00:00+14:00`).toISOString()
}
