// Filling the device copy ahead of need (docs/PLAN-offline.md, B4).
//
// While online and idle, the app reads what the member is likely to want offline, through the
// ordinary API client (which keeps each answer): the Tasks views, Notes, unread Links, Today,
// the Docs tree, then each doc opened in the last 30 days, each starred doc, each unread link
// with its saved page and each meeting note from the last 30 days. One read at a time, in one
// tab, never alongside a save, never on mobile data or in "save data" mode, never offline, and
// never while the page is hidden (a background tab or the Mac app's hidden window).

import { api } from '../api/client'
import { linksApi } from '../api/links'
import { meetingsApi } from '../api/meetings'
import { notesApi } from '../api/notes'
import { memberTimeZone, tasksApi } from '../api/tasks'
import { todayApi } from '../api/today'
import { type TaskViewSpec, todayIn, viewQuery } from '../apps/tasks/logic'
import { isOnline } from './connection'
import { copiesAllowed, copyOwner } from './deviceCopy'
import { writesInFlight } from './leaveGuards'
import { pageHidden, whenVisible } from './pageVisibility'
import { DOCS_ROOT } from './paths'

export const WARM_EVERY_MS = 15 * 60 * 1000
const RECENT_MS = 30 * 24 * 60 * 60 * 1000
/** Most reads in one warm-up, so a huge workspace never turns it into a download. */
export const WARM_MAX_READS = 150

type Read = () => Promise<unknown>

/** Whether the connection asks to be spared: "save data", or a mobile-data connection. */
function spareConnection(): boolean {
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean; type?: string } })
    .connection
  return conn?.saveData === true || conn?.type === 'cellular'
}

/** The reads one warm-up makes, in order: the lists first, then what they point to (docs
 * opened in the last 30 days, starred docs, unread links, recent meeting notes). */
export async function warmReads(now = new Date()): Promise<Read[]> {
  const today = todayIn(memberTimeZone(), now)
  const views: TaskViewSpec[] = [
    { id: 'inbox' },
    { id: 'today' },
    { id: 'upcoming' },
    { id: 'all' },
  ]
  const reads: Read[] = [
    ...views.map((v) => () => tasksApi.list(viewQuery(v, now, today))),
    () => tasksApi.projects(),
    () => tasksApi.people(),
    () => notesApi.list({ view: 'board' }),
    () => notesApi.labels(),
    () => linksApi.tags(),
    () => todayApi.get(now),
    () => todayApi.layout(),
    () => meetingsApi.folders(),
  ]
  const me = await api.me()
  if (me.settings.deviceCopies === false) return []
  for (const space of me.spaces) reads.push(() => api.tree(space.name, DOCS_ROOT))

  const at = now.getTime()
  const seen = new Set<string>()
  const file = (space: string, path: string) => {
    const k = `${space}\n${path}`
    if (seen.has(k) || !/\.md$/i.test(path)) return
    seen.add(k)
    reads.push(() => api.readFile(space, path))
  }
  // Each list read once: kept as it's read, and what it points to follows.
  const [recents, stars, links, meetings] = await Promise.all([
    api.recents().catch(() => []),
    api.stars().catch(() => []),
    linksApi.list({ view: 'unread' }).catch(() => ({ links: [] })),
    meetingsApi.list({}).catch(() => []),
  ])
  for (const r of recents) if (at - Date.parse(r.openedAt) <= RECENT_MS) file(r.space, r.path)
  for (const s of stars) file(s.space, s.path)
  for (const l of links.links.slice(0, 30)) reads.push(() => linksApi.get(l.space, l.id))
  for (const m of meetings) {
    const when = Date.parse(m.date)
    if (Number.isFinite(when) && at - when <= RECENT_MS) file(m.space, m.path)
  }
  return reads
}

/** Only one open tab warms the copy at a time; the others skip their turn. */
function asLeader<T>(fn: () => Promise<T>, otherwise: T): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
  if (!locks?.request) return fn()
  return locks.request('hotsauce-warm-copy', { ifAvailable: true }, (lock) =>
    lock ? fn() : otherwise,
  ) as Promise<T>
}

let running = false

/** One warm-up; resolves to how many reads it made. Stops at the first sign of trouble. */
export async function warmDeviceCopy(opts: { pauseMs?: number } = {}): Promise<number> {
  if (
    running ||
    pageHidden() ||
    !copiesAllowed() ||
    !copyOwner() ||
    !isOnline() ||
    spareConnection()
  )
    return 0
  running = true
  try {
    return await asLeader(() => warmAll(opts.pauseMs ?? 200), 0)
  } catch {
    return 0
  } finally {
    running = false
  }
}

async function warmAll(pause: number): Promise<number> {
  let made = 0
  for (const read of await warmReads()) {
    if (made >= WARM_MAX_READS || pageHidden() || !isOnline() || !copyOwner() || !copiesAllowed())
      break
    // Never alongside a save: wait for it to be answered.
    while (writesInFlight()) await new Promise((r) => setTimeout(r, 250))
    if (!copiesAllowed() || !copyOwner()) break
    made += 1
    await read().catch(() => {})
    if (pause > 0) await new Promise((r) => setTimeout(r, pause))
  }
  return made
}

/** Warms the copy soon after start (once the app is idle) and every 15 minutes while open. A
 * warm-up that falls due while the page is hidden waits until it's visible again. */
export function startWarmingCopy(): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  let cancelVisible: (() => void) | null = null
  let stopped = false
  const schedule = (ms: number) => {
    timer = setTimeout(() => {
      if (stopped) return
      const run = () => void warmDeviceCopy().finally(() => !stopped && schedule(WARM_EVERY_MS))
      const idle = (window as Window & { requestIdleCallback?: (cb: () => void) => number })
        .requestIdleCallback
      cancelVisible = whenVisible(() => {
        cancelVisible = null
        if (stopped) return
        if (idle) idle(run)
        else run()
      })
    }, ms)
  }
  schedule(10_000)
  return () => {
    stopped = true
    if (timer) clearTimeout(timer)
    cancelVisible?.()
  }
}
