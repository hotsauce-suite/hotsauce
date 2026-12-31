import {
  MAX_DECK_TITLE,
  MAX_LINK_NAME,
  MAX_PASSCODE,
  MAX_SEND_PAGES,
  MAX_SEND_PDF_BYTES,
  MAX_TRACK_CHUNK_MS,
} from '@hotsauce/format'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { getCookie, setCookie } from 'hono/cookie'
import { z } from 'zod'
import { HotsauceError } from '../errors.js'
import { contentDisposition } from '../meetings/audio/index.js'
import { VIEWER_SESSION_MS } from '../send/index.js'
import { requestClientIp } from './booking.js'
import type { AppDeps, AppEnv } from './env.js'
import { viaFor } from './tokens.js'
import { valid } from './validate.js'

/** Public viewer API prefix (`isPublic` in middleware.ts): no Hotsauce sign-in required. */
export const SEND_VIEW_PREFIX = '/api/send-view/'
/** Direct PDF upload path; carries its own 52 MB body limit in `limitBody`. */
export const SEND_UPLOAD_PATH = '/api/send/upload'

const SESSION_COOKIE = 'hs_send_session'

const Space = z.string().min(1).max(100)
const DeckParams = z.object({ space: Space, id: z.string().min(1).max(40) })
const LinkParams = DeckParams.extend({ linkId: z.string().min(1).max(40) })
const TokenParam = z.object({ token: z.string().min(1).max(100) })

const CreateFromFile = z.object({
  fileSpace: Space,
  fileId: z.string().min(1).max(40),
  title: z.string().max(MAX_DECK_TITLE).optional(),
  space: Space.optional(),
})

const RenameDeck = z.object({
  title: z.string().min(1).max(MAX_DECK_TITLE),
})

const MoveDeck = z.object({
  toSpace: Space,
})

const CreateLink = z.object({
  name: z.string().min(1).max(MAX_LINK_NAME),
  requireEmail: z.boolean().optional(),
  passcode: z.string().max(MAX_PASSCODE).nullable().optional(),
  expiresAt: z.string().max(64).nullable().optional(),
  allowDownload: z.boolean().optional(),
})

const UpdateLink = z.object({
  name: z.string().min(1).max(MAX_LINK_NAME).optional(),
  active: z.boolean().optional(),
  requireEmail: z.boolean().optional(),
  passcode: z.string().max(MAX_PASSCODE).nullable().optional(),
  expiresAt: z.string().max(64).nullable().optional(),
  allowDownload: z.boolean().optional(),
})

const UnlockBody = z.object({
  email: z.string().max(320).optional(),
  passcode: z.string().max(MAX_PASSCODE).optional(),
})

const TrackBody = z.object({
  page: z.number().int().min(1).max(MAX_SEND_PAGES),
  durationMs: z.number().min(0).max(MAX_TRACK_CHUNK_MS),
})

const uploadLimit = () =>
  bodyLimit({
    maxSize: MAX_SEND_PDF_BYTES + 2 * 1024 * 1024,
    onError: () => {
      throw new HotsauceError('bad_request', 'This PDF is over 50 MB, too large for Send', {
        status: 413,
      })
    },
  })

const smallPublicBody = () =>
  bodyLimit({
    maxSize: 16 * 1024,
    onError: () => {
      throw new HotsauceError('bad_request', 'Request body is too large', { status: 413 })
    },
  })

const noStore = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
} as const

function pdfFilename(name: string): string {
  const cleaned = name.replace(/[\r\n]/g, ' ').trim() || 'document.pdf'
  return cleaned.toLowerCase().endsWith('.pdf') ? cleaned : `${cleaned}.pdf`
}

/** Authenticated Hotsauce Send routes: decks, direct PDF uploads, links, and analytics. */
export function sendRoutes(deps: Pick<AppDeps, 'send'>) {
  const { send } = deps
  return new Hono<AppEnv>()
    .get('/send', (c) => c.json({ decks: send.list(c.get('principal')) }))
    .post('/send', valid('json', CreateFromFile), async (c) => {
      const p = c.get('principal')
      return c.json({ deck: await send.createFromFile(p, c.req.valid('json'), viaFor(p)) })
    })
    .post('/send/upload', uploadLimit(), async (c) => {
      const p = c.get('principal')
      const form = await c.req.formData().catch(() => {
        throw new HotsauceError('bad_request', 'Send a PDF file in multipart form data')
      })
      const file = form.get('file')
      if (!(file instanceof File)) {
        throw new HotsauceError('bad_request', 'Choose a PDF file to upload')
      }
      const titleRaw = form.get('title')
      const spaceRaw = form.get('space')
      const title = typeof titleRaw === 'string' && titleRaw.trim() ? titleRaw : undefined
      const space = typeof spaceRaw === 'string' && spaceRaw.trim() ? spaceRaw : undefined
      const bytes = new Uint8Array(await file.arrayBuffer())
      const deck = await send.createFromUpload(
        p,
        { name: file.name || 'document.pdf', bytes, title, space },
        viaFor(p),
      )
      return c.json({ deck })
    })
    .get('/send/:space/:id', valid('param', DeckParams), async (c) => {
      const { space, id } = c.req.valid('param')
      return c.json({ deck: await send.get(c.get('principal'), space, id) })
    })
    .patch('/send/:space/:id', valid('param', DeckParams), valid('json', RenameDeck), async (c) => {
      const { space, id } = c.req.valid('param')
      const p = c.get('principal')
      return c.json({ deck: await send.rename(p, space, id, c.req.valid('json').title, viaFor(p)) })
    })
    .post(
      '/send/:space/:id/move',
      valid('param', DeckParams),
      valid('json', MoveDeck),
      async (c) => {
        const { space, id } = c.req.valid('param')
        const p = c.get('principal')
        return c.json({
          deck: await send.move(p, space, id, c.req.valid('json').toSpace, viaFor(p)),
        })
      },
    )
    .delete('/send/:space/:id', valid('param', DeckParams), async (c) => {
      const { space, id } = c.req.valid('param')
      const p = c.get('principal')
      await send.remove(p, space, id, viaFor(p))
      return c.body(null, 204)
    })
    .get('/send/:space/:id/source.pdf', valid('param', DeckParams), async (c) => {
      const { space, id } = c.req.valid('param')
      const { body, size } = await send.sourceStream(c.get('principal'), space, id)
      const headers: Record<string, string> = {
        'Content-Type': 'application/pdf',
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      }
      if (size > 0) headers['Content-Length'] = String(size)
      return c.body(body, 200, headers)
    })
    .post(
      '/send/:space/:id/links',
      valid('param', DeckParams),
      valid('json', CreateLink),
      async (c) => {
        const { space, id } = c.req.valid('param')
        const p = c.get('principal')
        return c.json(await send.createLink(p, space, id, c.req.valid('json'), viaFor(p)))
      },
    )
    .patch(
      '/send/:space/:id/links/:linkId',
      valid('param', LinkParams),
      valid('json', UpdateLink),
      async (c) => {
        const { space, id, linkId } = c.req.valid('param')
        const p = c.get('principal')
        return c.json({
          deck: await send.updateLink(p, space, id, linkId, c.req.valid('json'), viaFor(p)),
        })
      },
    )
    .delete('/send/:space/:id/links/:linkId', valid('param', LinkParams), async (c) => {
      const { space, id, linkId } = c.req.valid('param')
      const p = c.get('principal')
      return c.json({ deck: await send.deleteLink(p, space, id, linkId, viaFor(p)) })
    })
}

/** Requests to Send viewer links from one address, per window. */
const SEND_LINK_REQUESTS = 300
const SEND_LINK_WINDOW_MS = 10 * 60_000

/** Public viewer API for `/d/<token>` (no Hotsauce sign-in). */
export function sendViewRoutes(deps: Pick<AppDeps, 'send' | 'config'>) {
  const { send, config } = deps
  const secureCookie = config.PUBLIC_URL.startsWith('https://')
  const seen = new Map<string, { count: number; until: number }>()

  return new Hono<AppEnv>()
    .use('/send-view/*', async (c, next) => {
      const ip = requestClientIp(c) ?? 'unknown'
      const now = Date.now()
      const hit = seen.get(ip)
      if (!hit || hit.until < now) {
        if (seen.size >= 10_000) {
          for (const [k, v] of seen) {
            if (v.until < now) seen.delete(k)
          }
          while (seen.size >= 10_000) {
            const oldest = seen.keys().next().value
            if (oldest === undefined) break
            seen.delete(oldest)
          }
        }
        seen.set(ip, { count: 1, until: now + SEND_LINK_WINDOW_MS })
      } else if (++hit.count > SEND_LINK_REQUESTS) {
        throw new HotsauceError(
          'rate_limited',
          'Too many tries. Wait a few minutes and open the link again.',
          { status: 429 },
        )
      }
      await next()
    })
    .get('/send-view/:token', valid('param', TokenParam), async (c) => {
      const { token } = c.req.valid('param')
      const sessionId = getCookie(c, SESSION_COOKIE) ?? null
      return c.json(await send.publicInfo(token, sessionId), 200, noStore)
    })
    .post(
      '/send-view/:token/unlock',
      smallPublicBody(),
      valid('param', TokenParam),
      valid('json', UnlockBody),
      async (c) => {
        const { token } = c.req.valid('param')
        const body = c.req.valid('json')
        const { session, view } = await send.publicUnlock(token, body, {
          ip: requestClientIp(c),
          userAgent: c.req.header('user-agent') ?? null,
        })
        setCookie(c, SESSION_COOKIE, session.id, {
          httpOnly: true,
          sameSite: 'Lax',
          secure: secureCookie,
          path: `/api/send-view/${token}`,
          maxAge: Math.floor(VIEWER_SESSION_MS / 1000),
        })
        return c.json(view, 200, noStore)
      },
    )
    .get('/send-view/:token/pdf', valid('param', TokenParam), async (c) => {
      const { token } = c.req.valid('param')
      const sessionId = getCookie(c, SESSION_COOKIE) ?? null
      const download = c.req.query('download') === '1'
      const { body, size, filename } = await send.publicPdfStream(token, sessionId, download)
      const headers: Record<string, string> = {
        'Content-Type': 'application/pdf',
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      }
      if (size > 0) headers['Content-Length'] = String(size)
      if (download) {
        headers['Content-Disposition'] = contentDisposition(pdfFilename(filename))
      }
      return c.body(body, 200, headers)
    })
    .post('/send-view/:token/track', smallPublicBody(), valid('param', TokenParam), async (c) => {
      const { token } = c.req.valid('param')
      const sessionId = getCookie(c, SESSION_COOKIE) ?? null
      // Accepts both JSON fetch and `navigator.sendBeacon` (which may send text/plain).
      let raw: unknown
      try {
        const text = await c.req.text()
        raw = text ? JSON.parse(text) : {}
      } catch {
        throw new HotsauceError('bad_request', 'Invalid JSON body')
      }
      const parsed = TrackBody.safeParse(raw)
      if (!parsed.success) {
        throw new HotsauceError('bad_request', 'Invalid tracking payload')
      }
      return c.json(await send.publicTrack(token, sessionId, parsed.data), 200, noStore)
    })
}
