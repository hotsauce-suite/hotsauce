import type { PendingMove } from './address.js'
import type { OrgStore } from './store.js'
import { blockedInternalHost } from './test-keys.js'

/**
 * Applying a move to a new address (docs/PLAN-change-address.md R4), now or once Clerk answers at
 * the new address (a pending move). The caller restarts the server afterwards.
 */

export interface MoveRequest {
  url: string
  clerkPublishableKey: string
  allowEmailDomain: boolean
  emailDomain: string | null
}

/**
 * Saves the move: the new address, the current host added to the old addresses (pages there
 * forward), the key, and the new email domain when asked. Returns a function that undoes it.
 */
export function saveMove(org: OrgStore, currentUrl: string, req: MoveRequest): () => void {
  const before = org.snapshot()
  const s = org.settings()
  // Hostnames, never host:port: the forwarding compares the Host header without its port.
  const newHost = new URL(req.url).hostname.toLowerCase()
  const currentHost = new URL(currentUrl).hostname.toLowerCase()
  const old = [...(s.addressMove?.oldHosts ?? []), currentHost]
    .map((h) => h.toLowerCase())
    .filter((h, i, all) => h !== newHost && all.indexOf(h) === i)
  const domains =
    req.allowEmailDomain && req.emailDomain && !s.allowedDomains.includes(req.emailDomain)
      ? [...s.allowedDomains, req.emailDomain]
      : s.allowedDomains
  const addedEmailDomains = [
    ...(s.addressMove?.addedEmailDomains ?? []),
    ...(req.allowEmailDomain && req.emailDomain ? [req.emailDomain.toLowerCase()] : []),
  ].filter((d, i, all) => all.indexOf(d) === i)
  org.saveSettings({
    addressMove: {
      url: req.url,
      oldHosts: old,
      clerkPublishableKey: req.clerkPublishableKey,
      addedEmailDomains,
      movedAt: new Date().toISOString(),
    },
    addressPending: null,
    allowedDomains: domains,
  })
  return () => org.restore(before)
}

export interface PendingWatchDeps {
  org: OrgStore
  currentUrl: string
  fetch: typeof fetch
  /** Problems the server would have starting with the saved settings; empty when fine. */
  problems: () => string[]
  restart: () => void
  emailDomain: (url: string) => string | null
  intervalMs?: number
  /** A pending move is dropped after this long without Clerk moving (default two hours). */
  maxMs?: number
  log?: (line: string) => void
}

/** Whether Clerk answers at `clerkHost` and calls `url`'s host its home. */
export async function clerkHasMoved(f: typeof fetch, clerkHost: string, url: string) {
  const endpoint = `https://${clerkHost}/v1/environment`
  if (await blockedInternalHost(endpoint, f === fetch)) return false
  try {
    const res = await f(endpoint, {
      headers: { accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
    })
    if (res.status !== 200) return false
    const body = (await res.json()) as { display_config?: { home_url?: unknown } }
    const home = body.display_config?.home_url
    return typeof home === 'string' && new URL(home).hostname === new URL(url).hostname
  } catch {
    return false
  }
}

export interface PendingWatch {
  /** Checks now, rather than at the next interval. */
  tick: () => Promise<void>
  stop: () => void
}

/**
 * Checks the pending move every few seconds; when Clerk has moved, saves the move and restarts.
 * Safe to start when nothing is pending: it idles. Start one per server.
 */
export function watchPendingMove(d: PendingWatchDeps): PendingWatch {
  const every = d.intervalMs ?? 10_000
  const maxMs = d.maxMs ?? 2 * 60 * 60 * 1000
  const log = d.log ?? ((l: string) => console.log(l))
  let stopped = false
  let busy = false
  const tick = async () => {
    if (stopped || busy) return
    const pending: PendingMove | null = d.org.settings().addressPending
    if (!pending) return
    busy = true
    try {
      if (Date.now() - Date.parse(pending.since) > maxMs) {
        d.org.saveSettings({ addressPending: null })
        log(`Address move to ${pending.url} dropped: Clerk didn't move within two hours`)
        return
      }
      if (pending.error) return
      if (!(await clerkHasMoved(d.fetch, pending.clerkHost, pending.url))) return
      // The admin may have called it off, or armed another move, while Clerk was asked.
      const now = d.org.settings().addressPending
      if (!now || now.since !== pending.since || now.url !== pending.url) return
      const undo = saveMove(d.org, d.currentUrl, {
        url: pending.url,
        clerkPublishableKey: pending.clerkPublishableKey,
        allowEmailDomain: pending.allowEmailDomain,
        emailDomain: d.emailDomain(pending.url),
      })
      const problems = d.problems()
      if (problems.length > 0) {
        // Kept, with the reason, so Settings shows it rather than the move quietly vanishing.
        undo()
        d.org.saveSettings({ addressPending: { ...pending, error: problems.join('; ') } })
        log(`Address move to ${pending.url} not applied: ${problems.join('; ')}`)
        return
      }
      log(`Clerk moved to ${pending.clerkHost}: switching to ${pending.url}`)
      stopped = true
      d.restart()
    } finally {
      busy = false
    }
  }
  const timer = setInterval(() => void tick(), every)
  timer.unref?.()
  void tick()
  return {
    tick,
    stop: () => {
      stopped = true
      clearInterval(timer)
    },
  }
}
