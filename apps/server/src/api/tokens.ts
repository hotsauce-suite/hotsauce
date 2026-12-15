import { Hono } from 'hono'
import { z } from 'zod'
import { HotsauceError } from '../errors.js'
import { appleConfigured } from '../meetings/reminders/apple.js'
import { MAX_TOKEN_NAME } from '../tokens/index.js'
import type { AppDeps, AppEnv } from './env.js'
import { valid } from './validate.js'

/**
 * The member's personal access tokens (ARCHITECTURE §8.1). Signed-in sessions only: a token can't
 * list, mint or revoke tokens, so a leaked one can't make more of itself.
 */
export function tokenRoutes(deps: Pick<AppDeps, 'tokens' | 'meetings' | 'config'>) {
  const { tokens } = deps
  return new Hono<AppEnv>()
    .basePath('/tokens')
    .post('/iphone', async (c) => {
      const principal = sessionOnly(c.get('principal'))
      c.header('Cache-Control', 'no-store')
      return c.json(await tokens.create(principal, 'iPhone Workspace', true), 201)
    })
    .delete('/iphone/self', async (c) => {
      const p = c.get('principal')
      if (!p.via?.iphone) throw new HotsauceError('forbidden', 'Requires this iPhone')
      await tokens.revoke(p, p.via.tokenId)
      await deps.meetings.reminderStore.removePhone(p.userId, p.via.tokenId)
      return c.body(null, 204)
    })
    .delete('/iphone/push', async (c) => {
      const p = c.get('principal')
      if (!p.via?.iphone) throw new HotsauceError('forbidden', 'Requires this iPhone')
      await deps.meetings.reminderStore.removePhone(p.userId, p.via.tokenId)
      return c.body(null, 204)
    })
    .post(
      '/iphone/push',
      valid(
        'json',
        z.object({ device: z.string().regex(/^[0-9a-f]{32,512}$/), sandbox: z.boolean() }),
      ),
      async (c) => {
        const p = c.get('principal')
        if (!p.via?.iphone) throw new HotsauceError('forbidden', 'Requires this iPhone')
        if (!appleConfigured(deps.config) || !deps.meetings.pushSender)
          throw new HotsauceError('bad_request', 'Apple notifications are not configured')
        const { device, sandbox } = c.req.valid('json')
        await deps.meetings.reminderStore.removePhone(p.userId, p.via.tokenId)
        await deps.meetings.reminderStore.subscribe(
          p,
          {
            endpoint: `apns://${sandbox ? 'sandbox' : 'production'}/${device}`,
            keys: { auth: p.via.tokenId, p256dh: p.userId },
          },
          'ios',
        )
        return c.body(null, 204)
      },
    )
    .get('/', async (c) => c.json(await tokens.list(sessionOnly(c.get('principal')))))
    .post(
      '/',
      valid('json', z.object({ name: z.string().trim().min(1).max(MAX_TOKEN_NAME) })),
      async (c) => {
        const created = await tokens.create(
          sessionOnly(c.get('principal')),
          c.req.valid('json').name,
        )
        return c.json(created, 201)
      },
    )
    .delete('/:id', async (c) => {
      await tokens.revoke(sessionOnly(c.get('principal')), c.req.param('id'))
      return c.body(null, 204)
    })
}

/**
 * Refuses a request made with an access token. Used where a token could outlive its own
 * revocation: minting tokens, and push subscriptions (a channel the server keeps sending to).
 */
export function sessionOnly(principal: AppEnv['Variables']['principal']) {
  if (principal.via?.kind === 'token') {
    throw new HotsauceError('forbidden', 'This needs a signed-in session, not an access token')
  }
  return principal
}

/** The `Hotsauce-Via` trailer for a save made with an access token over the HTTP API. */
export function viaFor(principal: AppEnv['Variables']['principal']): string | undefined {
  return principal.via?.kind === 'token'
    ? `api (token "${principal.via.tokenName.replace(/["\\]/g, '')}")`
    : undefined
}
