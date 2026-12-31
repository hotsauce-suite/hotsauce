import { BlockList, isIP } from 'node:net'
import { getConnInfo } from '@hono/node-server/conninfo'
import { BOOKING_LENGTHS, MAX_BOOKING_QUESTIONS } from '@hotsauce/format'
import { type Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { HotsauceError } from '../errors.js'
import type { AppDeps, AppEnv } from './env.js'
import { valid } from './validate.js'

/** Prefix of the signed-out booking page's API (`isPublic` in middleware.ts). */
export const PUBLIC_BOOKING_PREFIX = '/api/book/'

const Slug = z.object({ slug: z.string().min(1).max(50) })
const Window = z.tuple([z.string().max(5), z.string().max(5)])
const Day = z.array(Window).max(4)

const LinkInput = z.object({
  title: z.string().max(120),
  minutes: z.number().refine((n) => (BOOKING_LENGTHS as readonly number[]).includes(n)),
  tz: z.string().max(64),
  hours: z.object({ sun: Day, mon: Day, tue: Day, wed: Day, thu: Day, fri: Day, sat: Day }),
  bufferBefore: z.number().int(),
  bufferAfter: z.number().int(),
  noticeMinutes: z.number().int(),
  horizonDays: z.number().int(),
  dailyCap: z.number().int().nullable(),
  questions: z.array(z.string().max(200)).max(MAX_BOOKING_QUESTIONS),
  description: z.string().max(1000),
  active: z.boolean(),
  blobOid: z.string().min(1).max(64).nullable(),
})

/** A member's own booking links (ARCHITECTURE §19.4). */
export function bookingRoutes(deps: Pick<AppDeps, 'bookings'>) {
  const bookings = deps.bookings
  return new Hono<AppEnv>()
    .get('/booking', async (c) => c.json(await bookings.status(c.get('principal'))))
    .put('/booking/:slug', valid('param', Slug), valid('json', LinkInput), async (c) =>
      c.json(
        await bookings.save(c.get('principal'), c.req.valid('param').slug, c.req.valid('json')),
      ),
    )
    .delete(
      '/booking/:slug',
      valid('param', Slug),
      valid('query', z.object({ blobOid: z.string().min(1).max(64) })),
      async (c) => {
        await bookings.remove(
          c.get('principal'),
          c.req.valid('param').slug,
          c.req.valid('query').blobOid,
        )
        return c.body(null, 204)
      },
    )
}

const PublicLink = z.object({
  handle: z.string().min(1).max(100),
  slug: z.string().min(1).max(50),
})

// The booking page is signed out, so nothing caps its body but this (middleware skips public paths).
const limitBookingBody = bodyLimit({
  maxSize: 16 * 1024,
  onError: () => {
    throw new HotsauceError('bad_request', 'Request body is too large', { status: 413 })
  },
})

/** Addresses a reverse proxy on the same machine or private network connects from. */
const PRIVATE_PROXIES = new BlockList()
for (const [net, bits] of [
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['100.64.0.0', 10],
] as const) {
  PRIVATE_PROXIES.addSubnet(net, bits, 'ipv4')
}
for (const [net, bits] of [
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
] as const) {
  PRIVATE_PROXIES.addSubnet(net, bits, 'ipv6')
}

function isPrivateProxy(ip: string): boolean {
  const v = isIP(ip)
  return v === 4
    ? PRIVATE_PROXIES.check(ip, 'ipv4')
    : v === 6
      ? PRIVATE_PROXIES.check(ip, 'ipv6')
      : false
}

/**
 * The visitor's address for rate limits: Cloudflare's edge sets cf-connecting-ip, Fly's proxy
 * sets fly-client-ip, and self-hosted proxies set the rightmost x-forwarded-for entry (only
 * trusted when the TCP peer is a private proxy, never spoofed Fly/CF headers or leftmost XFF).
 * IPv6 counts per /64, since one home or host holds a whole /64.
 */
export function clientIp(
  header: (name: string) => string | undefined,
  env: Record<string, string | undefined> = process.env,
  peer?: string,
): string | null {
  let raw: string | undefined
  if (env.HOTSAUCE_PLATFORM === 'cloudflare') {
    raw = header('cf-connecting-ip')
  } else if (env.FLY_APP_NAME) {
    raw = header('fly-client-ip')
  } else {
    const from = peer?.replace(/^::ffff:(?=\d+\.)/i, '')
    raw =
      from && !isPrivateProxy(from) ? from : (header('x-forwarded-for')?.split(',').at(-1) ?? from)
  }
  const ip = raw?.trim().replace(/^::ffff:(?=\d+\.)/i, '') || null
  if (!ip || !isIP(ip)) return null
  if (!ip.includes(':')) return ip
  const [head = '', tail = ''] = ip.toLowerCase().split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const groups = ip.includes('::')
    ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right]
    : left
  return `${groups
    .slice(0, 4)
    .map((g) => g.replace(/^0+(?=.)/, ''))
    .join(':')}::/64`
}

/** Extracts the visitor's rate-limit IP from a Hono request context, including the TCP peer when available. */
export function requestClientIp(c: Context): string | null {
  let peer: string | undefined
  try {
    peer = getConnInfo(c).remote.address
  } catch {
    // Tests calling app.request() directly have no Node socket.
  }
  return clientIp((n) => c.req.header(n), process.env, peer)
}

/** The signed-out booking page (ARCHITECTURE §19.4). */
export function publicBookingRoutes(deps: Pick<AppDeps, 'bookings'>) {
  const bookings = deps.bookings
  return new Hono<AppEnv>()
    .get(
      '/book/:handle/:slug',
      valid('param', PublicLink),
      valid(
        'query',
        z.object({ from: z.string().max(40).optional(), to: z.string().max(40).optional() }),
      ),
      async (c) => {
        const { handle, slug } = c.req.valid('param')
        const page = await bookings.page(handle, slug, {
          ...c.req.valid('query'),
          ip: requestClientIp(c),
        })
        c.header('cache-control', 'no-store')
        return c.json(page)
      },
    )
    .post(
      '/book/:handle/:slug',
      limitBookingBody,
      valid('param', PublicLink),
      valid(
        'json',
        z.object({
          start: z.string().max(40),
          name: z.string().max(200),
          email: z.string().max(254),
          answers: z.array(z.string().max(2000)).max(MAX_BOOKING_QUESTIONS).default([]),
          token: z.string().max(4096),
        }),
      ),
      async (c) => {
        const { handle, slug } = c.req.valid('param')
        return c.json(
          await bookings.book(handle, slug, {
            ...c.req.valid('json'),
            ip: requestClientIp(c),
          }),
        )
      },
    )
}
