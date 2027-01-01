import { bodyLimit } from 'hono/body-limit'
import { createMiddleware } from 'hono/factory'
import {
  authenticateDevice,
  deviceTokenFrom,
  MAX_DICTATION_BYTES,
  macAppVersionFrom,
  phoneTokenFrom,
} from '../dictation/index.js'
import { type ErrorCode, HotsauceError } from '../errors.js'
import { FILE_MEDIA_PREFIX } from '../files/index.js'
import { PUBLIC_BOOKING_PREFIX } from './booking.js'
import { BRIEFCAST_FEED_PREFIX } from './briefcast.js'
import { CLIP_MEDIA_PREFIX } from './clips.js'
import type { AppDeps, AppEnv } from './env.js'
import { FEEDBACK_SUBMIT_PATH } from './feedback.js'
import { FORM_FILL_PREFIX } from './forms.js'
import { SEND_UPLOAD_PATH, SEND_VIEW_PREFIX } from './send.js'
import { SHARED_PREFIX } from './shares.js'
import { SIGN_LINK_PREFIX } from './sign.js'

// Above the 10 MB upload limit, which the assets route checks itself.
const MAX_REQUEST_BYTES = 12 * 1024 * 1024
const DICTATION_UPLOAD = '/api/dictation/transcribe'
// A Hotsauce Tasks ramble is a voice note, up to the same 15 MB as a dictation.
const RAMBLE_UPLOAD = '/api/tasks/ramble'

/**
 * The only requests a Hotsauce Dictate device token can make. Anything else with one is refused,
 * so a token lifted from a Mac can dictate and edit the word lists, but never read a document.
 */
function deviceTokenMayCall(method: string, path: string): boolean {
  return (
    (method === 'POST' && path === DICTATION_UPLOAD) ||
    ((method === 'GET' || method === 'PUT') && path === '/api/dictation/words') ||
    // The member's cleanup choice and the models' names, for the Mac to show; only the web changes it.
    (method === 'GET' && path === '/api/dictation/settings') ||
    // Text a Mac heard itself, for "On this Mac only" (docs/PLAN-dictate-models.md, R8).
    (method === 'POST' && path === '/api/dictation/clean') ||
    // Short-lived scoped token so the Mac can stream audio straight to Deepgram's edge.
    (method === 'POST' && path === '/api/dictation/direct-token') ||
    // A Mac disconnecting (or replacing) itself.
    (method === 'DELETE' && path === '/api/dictation/devices/self')
  )
}

/**
 * An iPhone's key lives in plain text inside a shortcut that syncs through iCloud, so it reaches
 * less than a Mac's: dictate, read the cleanup choice, and disconnect itself
 * (docs/PLAN-iphone-dictation.md R2). It can't change the team's word list.
 */
function iphoneTokenMayCall(method: string, path: string): boolean {
  return (
    (method === 'POST' && path === DICTATION_UPLOAD) ||
    (method === 'GET' && path === '/api/dictation/settings') ||
    (method === 'DELETE' && path === '/api/dictation/devices/self')
  )
}

/** Ticking a task off from the Tasks widget (docs/PLAN-android.md R13): `/api/tasks/:space/:id/complete`. */
const PHONE_TASK_COMPLETE = /^\/api\/tasks\/[^/]+\/[^/]+\/complete$/
/** Recording a voice note or in-person meeting from the Android background service. */
const PHONE_SESSION_CONTROL = /^\/api\/meetings\/sessions\/[^/]+\/(stop|pause|resume)$/

/**
 * The only requests a phone's token can make (docs/PLAN-android.md R6, R13): the widgets' own
 * summary, ticking a task off, recording (only with consent), and disconnecting itself. A
 * token lifted from a phone can never read documents, notes, transcripts or dictate.
 */
function phoneTokenMayCall(method: string, path: string): boolean {
  return (
    (method === 'GET' && path === '/api/widgets/today') ||
    (method === 'POST' &&
      (PHONE_TASK_COMPLETE.test(path) ||
        path === '/api/meetings/sessions' ||
        PHONE_SESSION_CONTROL.test(path))) ||
    (method === 'DELETE' && path === '/api/dictation/devices/self')
  )
}

// Reachable without a session: the health checks, host webhooks, and clip media (both carry a
// signature; a <video> element can't send a bearer token).
function isPublic(path: string): boolean {
  return (
    path === '/api/health' ||
    path === '/api/health/backup' ||
    path.startsWith('/api/webhooks/') ||
    // The brand kit (the sign-in page shows it) and the setup wizard, which checks its own token.
    path.startsWith('/api/org/') ||
    path.startsWith('/api/setup/') ||
    path.startsWith(CLIP_MEDIA_PREFIX) ||
    // Hotsauce Files' local bytes: signed URLs, like clip media.
    path.startsWith(FILE_MEDIA_PREFIX) ||
    // A member's private podcast feed: podcast apps can't sign in; the URL's token is the key.
    path.startsWith(BRIEFCAST_FEED_PREFIX) ||
    // The signed-out booking page (ARCHITECTURE §19): Turnstile and rate limits guard booking.
    path.startsWith(PUBLIC_BOOKING_PREFIX) ||
    // Sign's page for people with an emailed link: the link's secret is the key (PLAN-sign R14).
    path.startsWith(SIGN_LINK_PREFIX) ||
    // Send's public viewer for /d/<token>: gated by the link's own email/passcode rules (PLAN-send R4).
    path.startsWith(SEND_VIEW_PREFIX)
  )
}

// Why a member's personal space can't be provisioned right now: another member holds their handle,
// or the Git host is down. Neither should cost them the team space.
const TEAM_ONLY: ReadonlySet<ErrorCode> = new Set(['forbidden', 'host_error', 'push_failed'])

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * Blocks cross-site state-changing browser requests carrying ambient cookies (CSRF defense in
 * depth alongside SameSite). Requests authenticated with an explicit bearer/dev header or hitting
 * public/webhook/form-fill routes are exempt.
 */
export function guardOrigin(deps: Pick<AppDeps, 'config'>) {
  let publicOrigin: string | null = null
  try {
    publicOrigin = new URL(deps.config.PUBLIC_URL).origin
  } catch {
    publicOrigin = null
  }
  return createMiddleware<AppEnv>(async (c, next) => {
    if (SAFE_METHODS.has(c.req.method)) return next()
    if (isPublic(c.req.path) || c.req.path.startsWith(FORM_FILL_PREFIX)) return next()
    if (c.req.header('authorization') || c.req.header('x-hearth-dev-user')) return next()
    const fetchSite = c.req.header('sec-fetch-site')?.toLowerCase()
    if (fetchSite === 'cross-site') {
      throw new HotsauceError('forbidden', 'Cross-site requests are not allowed')
    }
    const origin = c.req.header('origin')
    if (origin) {
      let reqOrigin: string | null = null
      try {
        reqOrigin = new URL(c.req.url).origin
      } catch {
        reqOrigin = null
      }
      const host = c.req.header('host')?.trim()
      const httpsOnly = publicOrigin?.startsWith('https://') ?? false
      const allowed =
        origin === publicOrigin ||
        (origin === reqOrigin && (!httpsOnly || reqOrigin.startsWith('https://'))) ||
        (host !== undefined &&
          (origin === `https://${host}` || (!httpsOnly && origin === `http://${host}`)))
      if (!allowed) {
        throw new HotsauceError('forbidden', 'Cross-site requests are not allowed')
      }
    }
    return next()
  })
}

/**
 * Authenticates every other `/api` request and provisions the member's personal space on their
 * first one (a no-op afterwards). If that fails, the member carries on with the team space alone.
 */
export function authenticate(deps: Pick<AppDeps, 'auth' | 'spaces' | 'dictation'>) {
  // Members already logged as team-only, so a failure is logged once rather than per request.
  const teamOnly = new Set<string>()
  return createMiddleware<AppEnv>(async (c, next) => {
    if (isPublic(c.req.path)) return next()
    // A read-only link or a form's fill page: a session if there is one (the route decides
    // whether it needs it).
    if (c.req.path.startsWith(SHARED_PREFIX) || c.req.path.startsWith(FORM_FILL_PREFIX)) {
      // An outsider's session (domain_not_allowed) counts as none; anything else is a real error.
      const principal = await deps.auth.authenticate(c.req.raw).catch((err: unknown) => {
        if (err instanceof HotsauceError) return null
        throw err
      })
      if (principal) c.set('principal', principal)
      return next()
    }
    const phoneToken = phoneTokenFrom(c.req.header('authorization'))
    if (phoneToken !== null) {
      if (!phoneTokenMayCall(c.req.method, c.req.path)) {
        throw new HotsauceError('unauthorized', 'A phone can only show its widgets')
      }
      const { principal, deviceId } = await authenticateDevice(
        deps.auth,
        deps.dictation.store,
        phoneToken,
        null,
        'phone',
        c.req.path.startsWith('/api/meetings/') ? 'recording' : undefined,
      )
      c.set('principal', principal)
      c.set('deviceId', deviceId)
      return next()
    }
    const deviceToken = deviceTokenFrom(c.req.header('authorization'))
    if (deviceToken !== null) {
      if (!deviceTokenMayCall(c.req.method, c.req.path)) {
        throw new HotsauceError('unauthorized', 'A Dictate device can only dictate')
      }
      // A Mac's Dictate key, or an iPhone's for Apple Shortcuts (docs/PLAN-iphone-dictation.md R2).
      const { principal, deviceId, kind } = await authenticateDevice(
        deps.auth,
        deps.dictation.store,
        deviceToken,
        macAppVersionFrom(c.req.header('hotsauce-app')),
        ['mac', 'iphone'],
      )
      if (kind === 'iphone' && !iphoneTokenMayCall(c.req.method, c.req.path)) {
        throw new HotsauceError('unauthorized', 'An iPhone can only dictate')
      }
      c.set('principal', principal)
      c.set('deviceId', deviceId)
      c.set('deviceKind', kind)
      return next()
    }
    const principal = await deps.auth.authenticate(c.req.raw)
    if (principal === null) throw new HotsauceError('unauthorized', 'Sign in first')
    try {
      await deps.spaces.ensurePersonalSpace(principal)
      teamOnly.delete(principal.email)
    } catch (err) {
      if (!(err instanceof HotsauceError && TEAM_ONLY.has(err.code))) throw err
      if (!teamOnly.has(principal.email)) {
        teamOnly.add(principal.email)
        console.warn(`${principal.email} has team access only: ${err.code}: ${err.message}`)
      }
    }
    c.set('principal', principal)
    await next()
  })
}

/**
 * Caps every authenticated request body. Mounted after `authenticate`, so an anonymous request's
 * body is never read; the webhook has its own smaller limit, behind its signature check.
 */
export function limitBody() {
  const tooLarge = () => {
    throw new HotsauceError('bad_request', 'Request body is too large', { status: 413 })
  }
  const limit = bodyLimit({ maxSize: MAX_REQUEST_BYTES, onError: tooLarge })
  // A dictation or a ramble is up to 15 MB of audio; the route checks it again.
  const audio = bodyLimit({ maxSize: MAX_DICTATION_BYTES, onError: tooLarge })
  return createMiddleware<AppEnv>((c, next) => {
    // A form's answer can carry three 10 MB files; its route has its own limit.
    if (isPublic(c.req.path) || c.req.path.startsWith(FORM_FILL_PREFIX)) return next()
    // Send feedback carries up to three 5 MB screenshots; its route has its own 16 MB limit.
    if (c.req.method === 'POST' && c.req.path.replace(/\/$/, '') === FEEDBACK_SUBMIT_PATH) {
      return next()
    }
    // Send direct PDF upload carries up to 50 MB; its route enforces its own limit.
    if (c.req.method === 'POST' && c.req.path.replace(/\/$/, '') === SEND_UPLOAD_PATH) {
      return next()
    }
    const isAudio = c.req.path === DICTATION_UPLOAD || c.req.path === RAMBLE_UPLOAD
    return isAudio ? audio(c, next) : limit(c, next)
  })
}

/** Every `/api/spaces/:space/*` route: team for every member, a personal space for its owner only. */
export function authorizeSpace(deps: Pick<AppDeps, 'spaces'>) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const space = c.req.param('space') ?? ''
    if (!deps.spaces.canAccess(c.get('principal'), space)) {
      throw new HotsauceError('forbidden', `You don't have access to the space "${space}"`)
    }
    await next()
  })
}
