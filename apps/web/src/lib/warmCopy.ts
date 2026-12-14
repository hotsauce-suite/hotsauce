// Filling the device copy ahead of need (docs/PLAN-offline.md, B4).
//
// While online and idle, the app reads what the member is likely to want offline, through the
// ordinary API client (which keeps each answer): the Tasks views, Notes, unread Links, Today,
// the Docs tree, then each doc opened in the last 30 days, each starred doc, each unread link
// with its saved page and each meeting note from the last 30 days. One read at a time, on a
// connection that isn't metered or in "save data" mode, and never while offline.

import { api } from '../api/client'
import { linksApi } from '../api/links'
import { meetingsApi } from '../api/meetings'
import { notesApi } from '../api/notes'
import { memberTimeZone, tasksApi } from '../api/tasks'
import { todayApi } from '../api/today'
import { type TaskViewSpec, todayIn, viewQuery } from '../apps/tasks/logic'
import { isOnline } from './connection'
import { copiesAllowed, copyOwner } from './deviceCopy'
import { DOCS_ROOT } from './paths'

export const WARM_EVERY_MS = 15 * 60 * 1000
const RECENT_MS = 30 * 24 * 60 * 60 * 1000
/** Most reads in one warm-up, so a huge workspace never turns it into a download. */
export const WARM_MAX_READS = 150

type Read = () => Promise<unknown>

/** Whether the connection asks to be spared (a metered or "save data" connection). */
function spareConnection(): boolean {
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean; type?: string } })
    .connection
  return conn?.saveData === true
}

/** The reads one warm-up makes, in order: lists first, then what they point to. */
export async function warmReads(now = new Date()): Promise<Read[]> {
  const today = todayIn(memberTimeZone(), now)
  const views: TaskViewSpec[] = [
    { id: 'inbox' },
    { id: 'today' },
    { id: 'upcoming' },
    { id: 'all' },
  ]
  const first: Read[] = [
    ...views.map((v) => () => tasksApi.list(viewQuery(v, now, today))),
    () => tasksApi.projects(),
    () => tasksApi.people(),
    () => notesApi.list({ view: 'board' }),
    () => notesApi.labels(),
    () => linksApi.list({ view: 'unread' }),
    () => linksApi.tags(),
    () => todayApi.get(now),
    () => todayApi.layout(),
    () => meetingsApi.list({}),
  ]
  const me = await api.me()
  for (const space of me.spaces) first.push(() => api.tree(space.name, DOCS_ROOT))
  return first
}

/** The reads that follow from what the lists said: docs, links and meeting notes. */
export async function followReads(now = Date.now()): Promise<Read[]> {
  const reads: Read[] = []
  const seen = new Set<string>()
  const file = (space: string, path: string) => {
    const k = `${space}\n${path}`
    if (seen.has(k) || !/\.md$/i.test(path)) return
    seen.add(k)
    reads.push(() => api.readFile(space, path))
  }
  const [recents, stars, links, meetings] = await Promise.all([
    api.recents().catch(() => []),
    api.stars().catch(() => []),
    linksApi.list({ view: 'unread' }).catch(() => ({ links: [] })),
    meetingsApi.list({}).catch(() => []),
  ])
  for (const r of recents) if (now - Date.parse(r.openedAt) <= RECENT_MS) file(r.space, r.path)
  for (const s of stars) file(s.space, s.path)
  for (const l of links.links.slice(0, 30)) reads.push(() => linksApi.get(l.space, l.id))
  for (const m of meetings) {
    const at = Date.parse(m.date)
    if (Number.isFinite(at) && now - at <= RECENT_MS) file(m.space, m.path)
  }
  return reads
}

let running = false

/** One warm-up; resolves to how many reads it made. Stops at the first sign of trouble. */
export async function warmDeviceCopy(opts: { pauseMs?: number } = {}): Promise<number> {
  if (running || !copiesAllowed() || !copyOwner() || !isOnline() || spareConnection()) return 0
  running = true
  const pause = opts.pauseMs ?? 200
  let made = 0
  try {
    const queue = [...(await warmReads())]
    const step = async (read: Read): Promise<boolean> => {
      if (made >= WARM_MAX_READS || !isOnline() || !copyOwner()) return false
      made += 1
      await read().catch(() => {})
      if (pause > 0) await new Promise((r) => setTimeout(r, pause))
      return true
    }
    for (const read of queue) if (!(await step(read))) return made
    for (const read of await followReads()) if (!(await step(read))) return made
    return made
  } catch {
    return made
  } finally {
    running = false
  }
}

/** Warms the copy soon after start (once the app is idle) and every 15 minutes while open. */
export function startWarmingCopy(): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  const schedule = (ms: number) => {
    timer = setTimeout(() => {
      if (stopped) return
      const run = () => void warmDeviceCopy().finally(() => !stopped && schedule(WARM_EVERY_MS))
      const idle = (window as Window & { requestIdleCallback?: (cb: () => void) => number })
        .requestIdleCallback
      if (idle) idle(run)
      else run()
    }, ms)
  }
  schedule(10_000)
  return () => {
    stopped = true
    if (timer) clearTimeout(timer)
  }
}
