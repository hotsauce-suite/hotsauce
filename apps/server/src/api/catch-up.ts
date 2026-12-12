import { Hono } from 'hono'
import { z } from 'zod'
import type { AppDeps, AppEnv } from './env.js'
import { PathParam, valid } from './validate.js'

const Item = z.object({ space: z.string().min(1).max(120), path: PathParam })
const Rev = z.string().regex(/^[0-9a-f]{7,64}$/)

/**
 * Catch me up (docs/PLAN-catch-up.md): what changed in a doc since the member asking last opened
 * it, its gist, recording the visit, and a summary of a long conversation.
 */
export function catchUpRoutes(deps: Pick<AppDeps, 'catchUp'>) {
  const { catchUp } = deps
  return (
    new Hono<AppEnv>()
      .get('/catch-up', valid('query', Item), async (c) =>
        c.json(await catchUp.get(c.get('principal'), c.req.valid('query'))),
      )
      .get('/catch-up/gist', valid('query', Item.extend({ base: Rev, head: Rev })), async (c) =>
        c.json(await catchUp.gist(c.get('principal'), c.req.valid('query'))),
      )
      // The changes behind See changes, following a rename since the visit.
      .get('/catch-up/diff', valid('query', Item.extend({ base: Rev, head: Rev })), async (c) =>
        c.json({ diff: await catchUp.diff(c.get('principal'), c.req.valid('query')) }),
      )
      .get('/catch-up/thread', valid('query', Item), async (c) =>
        c.json(await catchUp.thread(c.get('principal'), c.req.valid('query'))),
      )
      .post('/catch-up/seen', valid('json', Item.extend({ head: Rev })), async (c) =>
        c.json(await catchUp.seen(c.get('principal'), c.req.valid('json'))),
      )
  )
}
