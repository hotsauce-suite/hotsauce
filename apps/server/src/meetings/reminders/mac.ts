import type { PushOptions, PushSender, ReminderPayload } from './sender.js'
import type { PushSubscription, ReminderStore } from './store.js'

/**
 * Notifications for the Mac app (docs/PLAN-mac-notifications.md). A click on a browser's
 * notification can only open that browser, so while a member's Mac app is running it shows their
 * server notifications itself, and their Mac's browser stops showing the same ones twice.
 *
 * Device state, not member data: it lives in memory, and a restart only means a notification sent
 * before it reaches the browser instead.
 */

/** How long after its last check a Mac app still counts as running (it checks every 30 s). */
export const MAC_ACTIVE_MS = 90_000
/** How long a notification waits for the Mac app, which may be asleep. */
const KEEP_MS = 12 * 60 * 60 * 1000
const MAX_PER_MEMBER = 50
/** Sends of one notification to a member's browsers arrive together. */
const SAME_MS = 60_000

export interface MacNotice {
  /** Rising; the Mac app asks for the ones after the last it showed. */
  id: number
  title: string
  body: string
  /** A page on this site. */
  url: string
  tag: string
  at: number
  /** A browser that could be on the Mac showed it: the app leaves it be, so it shows once. */
  inBrowser: boolean
}

/** The browser a subscription was made in, from its User-Agent when it subscribed. */
export type PushPlatform = 'mac' | 'windows' | 'linux' | 'android' | 'ios' | 'other'

export function platformOf(userAgent: string | undefined): PushPlatform | undefined {
  if (!userAgent) return undefined
  if (/iPhone|iPad|iPod/.test(userAgent)) return 'ios'
  if (/Android/.test(userAgent)) return 'android'
  if (/Macintosh|Mac OS X/.test(userAgent)) return 'mac'
  if (/Windows/.test(userAgent)) return 'windows'
  if (/Linux|CrOS/.test(userAgent)) return 'linux'
  return 'other'
}

/**
 * Whether a subscription could be the browser on the member's Mac. One made before platforms were
 * recorded counts when it's Chrome's push service (the common case: a Mac's Chrome) and the member
 * has no browser known to be on a Mac; a visit to Settings there records the real platform.
 */
export function maybeOnMac(
  platform: PushPlatform | undefined,
  endpoint: string,
  memberHasMac = false,
): boolean {
  if (platform) return platform === 'mac'
  if (memberHasMac) return false
  try {
    return new URL(endpoint).hostname === 'fcm.googleapis.com'
  } catch {
    return false
  }
}

/**
 * Meeting reminders. While the Mac app runs they never show in the Mac's browser either; the app
 * shows them itself, its own (with Join and Take notes, Reminders.swift) when its meeting
 * reminders are on, else these. A reminder is worthless once the meeting has started, so one the
 * app missed (asleep) is dropped after a few minutes.
 */
const MEETING_TAG = /^meeting-/
const MEETING_STALE_MS = 5 * 60_000

export class MacNotices {
  readonly #now: () => number
  readonly #seen = new Map<string, number>()
  /** Members whose Mac app makes its own meeting reminders. */
  readonly #ownMeetings = new Set<string>()
  readonly #notices = new Map<string, MacNotice[]>()
  #next: number

  constructor(now: () => number = Date.now) {
    this.#now = now
    // Above any id a Mac app kept from before a restart, so it never skips a new one.
    this.#next = now()
  }

  /** The Mac app checked in for this member, saying whether it makes its own meeting reminders. */
  seen(userId: string, ownMeetings = false): void {
    this.#seen.set(userId, this.#now())
    if (ownMeetings) this.#ownMeetings.add(userId)
    else this.#ownMeetings.delete(userId)
  }

  /** Whether this member's Mac app makes its own meeting reminders. */
  ownsMeetings(userId: string): boolean {
    return this.#ownMeetings.has(userId)
  }

  /** Whether this member's Mac app is running. */
  active(userId: string): boolean {
    const at = this.#seen.get(userId)
    return at !== undefined && this.#now() - at < MAC_ACTIVE_MS
  }

  /**
   * Keeps a notification for the Mac app. One send per browser comes in for each notification, so
   * a repeat of a tag within a minute is the same one; a later one replaces it.
   */
  add(userId: string, payload: ReminderPayload, inBrowser: boolean): void {
    const now = this.#now()
    const list = this.#notices.get(userId) ?? []
    const same = list.find((n) => n.tag === payload.tag && now - n.at < SAME_MS)
    if (same) {
      same.inBrowser ||= inBrowser
      return
    }
    const kept = list.filter((n) => n.tag !== payload.tag && now - n.at < KEEP_MS)
    kept.push({
      id: ++this.#next,
      title: payload.title,
      body: payload.body,
      url: payload.url,
      tag: payload.tag,
      at: now,
      inBrowser,
    })
    this.#notices.set(userId, kept.slice(-MAX_PER_MEMBER))
  }

  /**
   * What the Mac app hasn't shown: the notices after `after`. Without `after` (the app's first
   * check), none: only where to start, so a new app doesn't replay the day.
   */
  since(userId: string, after: number | undefined): { cursor: number; notices: MacNotice[] } {
    const now = this.#now()
    const all = (this.#notices.get(userId) ?? []).filter((n) => now - n.at < KEEP_MS)
    if (after === undefined) return { cursor: this.#next, notices: [] }
    const newer = all.filter((n) => n.id > after)
    return {
      cursor: Math.max(after, ...newer.map((n) => n.id)),
      notices: newer.filter(
        (n) => !n.inBrowser && !(MEETING_TAG.test(n.tag) && now - n.at > MEETING_STALE_MS),
      ),
    }
  }
}

/**
 * Sends as `inner` does, and also keeps each notification for its member's Mac app. While that
 * app is running, the member's browsers that could be on that Mac are skipped, so the
 * notification shows once and a click opens the app. Phones and other computers still get it.
 */
export class MacAwareSender implements PushSender {
  constructor(
    private readonly inner: PushSender,
    private readonly store: Pick<ReminderStore, 'subscribers'>,
    private readonly mac: MacNotices,
  ) {}

  async send(
    subscription: PushSubscription,
    payload: ReminderPayload,
    opts?: PushOptions,
  ): Promise<'sent' | 'gone'> {
    const all = await this.store.subscribers()
    const subscriber = all.find((s) => s.subscription.endpoint === subscription.endpoint)
    if (!subscriber || opts?.browserOnly) return this.inner.send(subscription, payload, opts)
    const { userId } = subscriber.principal
    const memberHasMac = all.some((s) => s.principal.userId === userId && s.platform === 'mac')
    const onMac = maybeOnMac(subscriber.platform, subscription.endpoint, memberHasMac)
    if (MEETING_TAG.test(payload.tag) && this.mac.ownsMeetings(userId)) {
      // The app reminds of meetings itself: never a second copy, from here or the Mac's browser.
      if (onMac && this.mac.active(userId)) return 'sent'
      return this.inner.send(subscription, payload, opts)
    }
    if (onMac && this.mac.active(userId)) {
      this.mac.add(userId, payload, false)
      return 'sent'
    }
    let result: 'sent' | 'gone'
    try {
      result = await this.inner.send(subscription, payload, opts)
    } catch (err) {
      // The browser didn't show it: the app still can.
      this.mac.add(userId, payload, false)
      throw err
    }
    // Only a Mac browser that took it counts as having shown it.
    this.mac.add(userId, payload, onMac && result === 'sent')
    return result
  }
}
