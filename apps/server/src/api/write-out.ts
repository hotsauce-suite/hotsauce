import { Hono } from 'hono'
import { z } from 'zod'
import { MAX_CONTEXT, MAX_POINTS, WRITE_OUT_PLACES } from '../writeout/index.js'
import type { AppDeps, AppEnv } from './env.js'
import { valid } from './validate.js'

const Body = z.strictObject({
  points: z.string().min(1).max(MAX_POINTS),
  place: z.enum(WRITE_OUT_PLACES),
  context: z.string().max(MAX_CONTEXT).optional(),
})

/** Write it out in my voice (docs/PLAN-write-it-out.md R5): points in, a reply out; nothing kept. */
export function writeOutRoutes(deps: Pick<AppDeps, 'writeOut'>) {
  return new Hono<AppEnv>().post('/write-out', valid('json', Body), async (c) =>
    c.json(await deps.writeOut.write(c.get('principal'), c.req.valid('json'))),
  )
}
