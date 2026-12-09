import { describe, expect, it } from 'vitest'
import { MAC_ACTIVE_MS, MacAwareSender, MacNotices, maybeOnMac, platformOf } from './mac.js'
import { FakePushSender, type ReminderPayload } from './sender.js'
import type { Subscriber } from './store.js'

const CHROME_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36'
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
const ANDROID =
  'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'

const principal = (userId: string) => ({
  userId,
  email: `${userId}@example.com`,
  name: userId,
  handle: userId,
  isAdmin: false,
})
const sub = (endpoint: string, userId = 'u1', platform?: Subscriber['platform']): Subscriber => ({
  principal: principal(userId),
  subscription: { endpoint, keys: { p256dh: 'p', auth: 'a' } },
  ...(platform ? { platform } : {}),
})
const CHROME_EP = 'https://fcm.googleapis.com/fcm/send/abc'
const APPLE_EP = 'https://web.push.apple.com/xyz'
const briefcast: ReminderPayload = {
  title: 'Your Briefcast is ready',
  body: 'Briefcast for Wednesday, December 9',
  url: '/briefcast',
  tag: 'briefcast-2026-12-09',
}

function setup(subscribers: Subscriber[]) {
  let now = 1_000_000
  const clock = {
    advance: (ms: number) => {
      now += ms
    },
  }
  const notices = new MacNotices(() => now)
  const browsers = new FakePushSender()
  const sender = new MacAwareSender(browsers, { subscribers: async () => subscribers }, notices)
  const sendAll = async (payload: ReminderPayload) => {
    for (const s of subscribers) await sender.send(s.subscription, payload)
  }
  return { notices, browsers, sender, sendAll, clock }
}

describe('platformOf', () => {
  it('reads the platform from a User-Agent', () => {
    expect(platformOf(CHROME_MAC)).toBe('mac')
    expect(platformOf(IPHONE)).toBe('ios')
    expect(platformOf(ANDROID)).toBe('android')
    expect(platformOf('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('windows')
    expect(platformOf(undefined)).toBeUndefined()
  })

  it("counts a subscription from before platforms were kept as the Mac's only on Chrome", () => {
    expect(maybeOnMac(undefined, CHROME_EP)).toBe(true)
    expect(maybeOnMac(undefined, APPLE_EP)).toBe(false)
    expect(maybeOnMac('ios', CHROME_EP)).toBe(false)
    expect(maybeOnMac('mac', APPLE_EP)).toBe(true)
  })
})

describe('MacAwareSender', () => {
  it('sends to every browser while no Mac app is running', async () => {
    const { browsers, sendAll } = setup([sub(CHROME_EP, 'u1', 'mac'), sub(APPLE_EP, 'u1', 'ios')])
    await sendAll(briefcast)
    expect(browsers.sent.map((s) => s.endpoint)).toEqual([CHROME_EP, APPLE_EP])
  })

  it("skips the Mac's browser while the Mac app runs, and keeps the phone", async () => {
    const { browsers, notices, sendAll } = setup([
      sub(CHROME_EP, 'u1', 'mac'),
      sub(APPLE_EP, 'u1', 'ios'),
    ])
    const start = notices.since('u1', undefined).cursor
    notices.seen('u1')
    await sendAll(briefcast)
    expect(browsers.sent.map((s) => s.endpoint)).toEqual([APPLE_EP])
    const { notices: list } = notices.since('u1', start)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ title: briefcast.title, url: '/briefcast' })
  })

  it('stops skipping once the Mac app has been quiet for a while', async () => {
    const { browsers, notices, sendAll, clock } = setup([sub(CHROME_EP, 'u1', 'mac')])
    notices.seen('u1')
    clock.advance(MAC_ACTIVE_MS + 1)
    await sendAll(briefcast)
    expect(browsers.sent).toHaveLength(1)
  })

  it("doesn't show the Mac app a notification the Mac's browser already showed", async () => {
    const { notices, sendAll } = setup([sub(CHROME_EP, 'u1', 'mac')])
    const start = notices.since('u1', undefined).cursor
    await sendAll(briefcast)
    notices.seen('u1')
    const later = notices.since('u1', start)
    expect(later.notices).toEqual([])
    expect(later.cursor).toBeGreaterThan(start)
  })

  it("keeps each member's notices to themselves, and Settings' test to the browser", async () => {
    const subs = [sub(CHROME_EP, 'u1', 'mac'), sub('https://fcm.googleapis.com/b', 'u2', 'mac')]
    const { notices, sender } = setup(subs)
    notices.seen('u1')
    notices.seen('u2')
    const start = notices.since('u2', undefined).cursor
    await sender.send(subs[0]!.subscription, briefcast)
    await sender.send(subs[1]!.subscription, { ...briefcast, tag: 'test' }, { browserOnly: true })
    expect(notices.since('u2', start).notices).toEqual([])
    expect(notices.since('u1', start).notices).toHaveLength(1)
  })
})

describe('MacNotices', () => {
  it("gives a new app only where to start, then what's new", () => {
    let now = 5_000
    const notices = new MacNotices(() => now)
    notices.add('u1', briefcast, false)
    const first = notices.since('u1', undefined)
    expect(first.notices).toEqual([])
    now += 1_000
    notices.add('u1', { ...briefcast, tag: 'mention-1', url: '/docs/a' }, false)
    const next = notices.since('u1', first.cursor)
    expect(next.notices.map((n) => n.tag)).toEqual(['mention-1'])
    expect(notices.since('u1', next.cursor).notices).toEqual([])
  })

  it('counts several browsers getting one notification as one', () => {
    const notices = new MacNotices(() => 9_000)
    const start = notices.since('u1', undefined).cursor
    notices.add('u1', briefcast, false)
    notices.add('u1', briefcast, false)
    expect(notices.since('u1', start).notices).toHaveLength(1)
  })
})

describe('MacAwareSender, edge cases', () => {
  it("quiets the Mac's browser for meetings when the app makes its own reminders", async () => {
    const phone = sub(APPLE_EP, 'u1', 'ios')
    const { browsers, notices, sendAll } = setup([sub(CHROME_EP, 'u1', 'mac'), phone])
    const start = notices.since('u1', undefined).cursor
    notices.seen('u1', true)
    await sendAll({ ...briefcast, tag: 'meeting-abc', url: '/meetings' })
    expect(browsers.sent.map((s) => s.endpoint)).toEqual([APPLE_EP])
    expect(notices.since('u1', start).notices).toEqual([])
  })

  it('shows meeting reminders in the app when its own are off', async () => {
    const { browsers, notices, sendAll } = setup([sub(CHROME_EP, 'u1', 'mac')])
    const start = notices.since('u1', undefined).cursor
    notices.seen('u1', false)
    await sendAll({ ...briefcast, tag: 'meeting-abc', url: '/meetings' })
    expect(browsers.sent).toEqual([])
    expect(notices.since('u1', start).notices.map((n) => n.tag)).toEqual(['meeting-abc'])
  })

  it('drops a meeting reminder the app missed for more than a few minutes', async () => {
    const { notices, sendAll, clock } = setup([sub(APPLE_EP, 'u1', 'ios')])
    const start = notices.since('u1', undefined).cursor
    await sendAll({ ...briefcast, tag: 'meeting-abc', url: '/meetings' })
    await sendAll(briefcast)
    clock.advance(6 * 60_000)
    expect(notices.since('u1', start).notices.map((n) => n.tag)).toEqual([briefcast.tag])
  })

  it("keeps an old Chrome subscription when the member's Mac browser is known", async () => {
    const phone = 'https://fcm.googleapis.com/fcm/send/old-android'
    const { browsers, notices, sendAll } = setup([sub(CHROME_EP, 'u1', 'mac'), sub(phone, 'u1')])
    notices.seen('u1')
    await sendAll(briefcast)
    expect(browsers.sent.map((s) => s.endpoint)).toEqual([phone])
  })

  it('lets the app show one the Mac browser failed to take', async () => {
    const { browsers, notices, sendAll } = setup([sub(CHROME_EP, 'u1', 'mac')])
    const start = notices.since('u1', undefined).cursor
    browsers.gone.add(CHROME_EP)
    await sendAll(briefcast)
    expect(notices.since('u1', start).notices).toHaveLength(1)
  })
})
