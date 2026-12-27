// Filling the device copy ahead of need (docs/PLAN-offline.md, B4).
//
// While online and idle, the app reads what the member is likely to want offline, through the
// ordinary API client (which keeps each answer): the Tasks views, Notes, unread Links, Today,
// the Docs tree, then each doc opened in the last 30 days, each starred doc, each unread link
// with its saved page and each meeting note from the last 30 days. One read at a time, in one
// tab, never alongside a save, never on mobile data or in "save data" mode, never offline, and
// never while the page is hidden (a background tab or the Mac app's hidden window).
//
// Nothing is fetched twice for no reason: a file the Docs tree, Recents, Stars or the Meetings list
// shows at the same version the device already holds, and an unread link the Links list shows
// unchanged (its file's version, your reading place), is only marked used (so it doesn't age out),
// and a page load within 15 minutes of the last finished warm-up for the same member skips its
// first round.

import { api, fileCopyAddress } from '../api/client'
import { type LinkView, linkCopyAddress, linksApi, type ReadingPlace } from '../api/links'
import { meetingsApi } from '../api/meetings'
import { notesApi } from '../api/notes'
import { memberTimeZone, tasksApi } from '../api/tasks'
import { todayApi } from '../api/today'
import { type TaskViewSpec, todayIn, viewQuery } from '../apps/tasks/logic'
import { isOnline } from './connection'
import {
  copiesAllowed,
  copyEpoch,
  copyOwner,
  isFromDevice,
  lastWarmed,
  markCopyCurrent,
  noteWarmed,
  readCopy,
} from './deviceCopy'
import { writesInFlight } from './leaveGuards'
import { pageHidden, whenVisible } from './pageVisibility'
import { DOCS_ROOT } from './paths'

export const WARM_EVERY_MS = 15 * 60 * 1000
const RECENT_MS = 30 * 24 * 60 * 60 * 1000
/** Most reads in one warm-up (skipped ones included), so a huge workspace never turns it into a
 * download. */
export const WARM_MAX_READS = 150

/** What a read answers when the device already held it at the current version: no request made. */
const SKIPPED = Symbol('skipped')

type Read = () => Promise<unknown>

/** Whether the device holds `space`/`path` at `blobOid`; if so, marks it current (saved and used
 * now), as a fresh read would have. */
async function heldAt(space: string, path: string, blobOid: string): Promise<boolean> {
  const who = copyOwner()
  const address = fileCopyAddress(space, path)
  if (!who || !address) return false
  const kept = await readCopy(who, address).catch(() => null)
  if ((kept?.body as { blobOid?: unknown } | undefined)?.blobOid !== blobOid) return false
  await markCopyCurrent(who, address).catch(() => {})
  return true
}

const samePlace = (a: ReadingPlace | null | undefined, b: ReadingPlace | null) =>
  a === b ||
  (!!a &&
    !!b &&
    a.anchor === b.anchor &&
    a.percent === b.percent &&
    a.furthest === b.furthest &&
    a.updated === b.updated)

/** Whether the device holds this unread link as the list shows it now (same version of its file,
 * same reading place, same fetch status); if so, marks it current, as a fresh read would have. */
async function linkHeld(link: LinkView): Promise<boolean> {
  const who = copyOwner()
  const address = linkCopyAddress(link.space, link.id)
  if (!who || !address || !link.blobOid) return false
  const kept = (await readCopy(who, address).catch(() => null))?.body as
    | Partial<LinkView>
    | undefined
  if (
    !kept ||
    kept.blobOid !== link.blobOid ||
    !samePlace(kept.reading, link.reading) ||
    kept.status !== link.status ||
    kept.fetchError !== link.fetchError
  )
    return false
  await markCopyCurrent(who, address).catch(() => {})
  return true
}

/** Whether the connection asks to be spared: "save data", or a mobile-data connection. */
function spareConnection(): boolean {
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean; type?: string } })
    .connection
  return conn?.saveData === true || conn?.type === 'cellular'
}

/** The reads one warm-up makes, in order: the lists first, then what they point to (docs
 * opened in the last 30 days, starred docs, unread links, recent meeting notes). A file that the
 * Docs tree (read earlier in the same round), Recents, Stars or the Meetings list shows at the
 * version the device holds is not re-read. Only lists the server answered count. */
export async function warmReads(now = new Date(), onShort: () => void = () => {}): Promise<Read[]> {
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
  // Each file's current version, as the server lists it: Recents, Stars and the Meetings list
  // (below), then the Docs tree (one level: docs/ itself), which reads git and so wins.
  const listed = new Map<string, string>()
  for (const space of me.spaces)
    reads.push(async () => {
      const entries = await api.tree(space.name, DOCS_ROOT)
      // An answer from the device copy says nothing about what the server has now.
      if (isFromDevice(entries)) return entries
      for (const e of entries)
        if (e.type === 'file' && e.oid) listed.set(`${space.name}\n${e.path}`, e.oid)
      return entries
    })

  const at = now.getTime()
  const seen = new Set<string>()
  const file = (space: string, path: string) => {
    const k = `${space}\n${path}`
    if (seen.has(k) || !/\.md$/i.test(path)) return
    seen.add(k)
    reads.push(async () => {
      const oid = listed.get(k)
      if (oid && (await heldAt(space, path, oid))) return SKIPPED
      return api.readFile(space, path)
    })
  }
  // A list that failed, or came from the device copy, means this round can't count as complete.
  const short =
    <T>(empty: T) =>
    (): T => {
      onShort()
      return empty
    }
  const fresh = <T>(list: T): T => {
    if (isFromDevice(list)) onShort()
    return list
  }
  // Each list read once: kept as it's read, and what it points to follows.
  const [recents, stars, links, meetings] = await Promise.all([
    api.recents().then(fresh, short([])),
    api.stars().then(fresh, short([])),
    linksApi.list({ view: 'unread' }).then(fresh, short({ links: [] })),
    meetingsApi.list({}).then(fresh, short([])),
  ])
  // An answer from the device copy (offline, or after an error) says nothing about the server now.
  const versions = (items: ReadonlyArray<{ space: string; path: string; blobOid?: unknown }>) => {
    if (isFromDevice(items)) return
    for (const i of items)
      if (typeof i.blobOid === 'string' && i.blobOid) listed.set(`${i.space}\n${i.path}`, i.blobOid)
  }
  versions(recents)
  versions(stars)
  versions(meetings)
  for (const r of recents) if (at - Date.parse(r.openedAt) <= RECENT_MS) file(r.space, r.path)
  for (const s of stars) file(s.space, s.path)
  // A link the device holds as the list shows it (an answer from the server) isn't read again.
  const linksListed = !isFromDevice(links)
  for (const l of links.links.slice(0, 30))
    reads.push(async () => {
      if (linksListed && (await linkHeld(l))) return SKIPPED
      return linksApi.get(l.space, l.id)
    })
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

/** One warm-up; resolves to how many requests it made. Stops at the first sign of trouble. */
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
  const who = copyOwner()
  const since = copyEpoch()
  let made = 0
  let done = 0
  /** A read failed or was answered from the device: the round didn't refresh everything. */
  let short = false
  const reads = await warmReads(new Date(), () => {
    short = true
  })
  for (const read of reads) {
    if (done >= WARM_MAX_READS || pageHidden() || !isOnline() || !copyOwner() || !copiesAllowed())
      break
    // Never alongside a save: wait for it to be answered.
    while (writesInFlight()) await new Promise((r) => setTimeout(r, 250))
    if (!copiesAllowed() || !copyOwner()) break
    done += 1
    const answer = await read().then(
      (body) => body,
      () => {
        short = true
      },
    )
    if (answer === SKIPPED) continue
    if (isFromDevice(answer)) short = true
    made += 1
    if (pause > 0) await new Promise((r) => setTimeout(r, pause))
  }
  // A round that ran to the end (or to its cap) for the same member, with nothing between (no
  // sign-out, no wipe), every read answered by the server: a reload soon can skip one.
  const finished = done === reads.length || done >= WARM_MAX_READS
  if (who && copyOwner() === who && copyEpoch() === since && finished && !short && isOnline())
    noteWarmed(who)
  return made
}

/** How long until the first round is due: 0, or what's left of 15 minutes since the last finished
 * round for the member signed in, while the device still holds their copy. */
async function firstRoundIn(now = Date.now()): Promise<number> {
  const who = copyOwner()
  const last = who ? await lastWarmed(who).catch(() => null) : null
  if (last === null) return 0
  const left = last + WARM_EVERY_MS - now
  return left > 0 && left <= WARM_EVERY_MS ? left : 0
}

/** Warms the copy soon after start (once the app is idle) and every 15 minutes while open. A
 * warm-up that falls due while the page is hidden waits until it's visible again. */
export function startWarmingCopy(): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  let cancelVisible: (() => void) | null = null
  let stopped = false
  const schedule = (ms: number, first = false) => {
    timer = setTimeout(() => {
      if (stopped) return
      const run = () =>
        void (async () => {
          // Reloaded soon after a round: skip this one and wait out the rest of the 15 minutes.
          const wait = first ? await firstRoundIn() : 0
          if (stopped) return
          if (wait > 0) return schedule(wait)
          await warmDeviceCopy()
          if (!stopped) schedule(WARM_EVERY_MS)
        })().catch(() => !stopped && schedule(WARM_EVERY_MS))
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
  schedule(10_000, true)
  return () => {
    stopped = true
    if (timer) clearTimeout(timer)
    cancelVisible?.()
  }
}
