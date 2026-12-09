import { Hono } from 'hono'
import { z } from 'zod'
import type { AppDeps, AppEnv } from './env.js'
import { sessionOnly } from './tokens.js'
import { valid } from './validate.js'

/**
 * The Mac app's sign-in through the browser (ARCHITECTURE §9.4.1): the browser, already signed
 * in, asks for a one-time ticket and hands it to the app, which signs its own window in with it.
 * Only a signed-in browser session can ask: never an access token, never a Dictate device token
 * (the middleware keeps those to their own routes), so a token can't become a full session.
 */
export function desktopRoutes(deps: AppDeps) {
  return (
    new Hono<AppEnv>()
      .post('/desktop/ticket', async (c) => {
        const principal = sessionOnly(c.get('principal'))
        const ticket = await deps.auth.createSignInTicket?.(principal.userId)
        if (!ticket) throw new Error('No sign-in ticket was made')
        c.header('Cache-Control', 'no-store')
        return c.json({ ticket })
      })
      /**
       * The Mac app's notifications (docs/PLAN-mac-notifications.md): it asks every 30 seconds
       * from its signed-in window, which also tells the server it is running, so the member's
       * Mac browser stops showing the same notifications. `after` is the last cursor it got.
       */
      .get('/desktop/notifications', valid('query', NoticesQuery), (c) => {
        const principal = sessionOnly(c.get('principal'))
        const { after, own } = c.req.valid('query')
        const notices = deps.meetings.macNotices
        notices.seen(principal.userId, own === 'meetings')
        const { cursor, notices: list } = notices.since(principal.userId, after)
        c.header('Cache-Control', 'no-store')
        return c.json({
          cursor,
          notices: list.map(({ id, title, body, url, tag }) => ({ id, title, body, url, tag })),
        })
      })
  )
}

const NoticesQuery = z.object({
  after: z.coerce.number().int().nonnegative().optional(),
  /** `meetings`: the app makes its own meeting reminders (its setting is on). */
  own: z.enum(['meetings']).optional(),
})
