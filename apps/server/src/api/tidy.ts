import { TIDY_APPS } from '@hotsauce/format'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppDeps, AppEnv } from './env.js'
import { viaFor } from './tokens.js'
import { valid } from './validate.js'

const App = z.object({ app: z.enum(TIDY_APPS) })
const Ref = z.object({ space: z.string().min(1).max(200), id: z.string().min(1).max(100) })
const Apply = z.object({ items: z.array(Ref).min(1).max(200) })
const Run = z.object({ id: z.string().min(1).max(100) })

/**
 * Tidy suggestions (docs/PLAN-tidy.md R3–R6): what Links, Tasks or Files would put away for the
 * member asking, putting it away on their confirm, bringing a batch back, and "Not now".
 */
export function tidyRoutes(deps: Pick<AppDeps, 'tidy'>) {
  const { tidy } = deps
  return new Hono<AppEnv>()
    .get('/tidy/runs', valid('query', z.object({ app: z.enum(TIDY_APPS).optional() })), async (c) =>
      c.json({ runs: await tidy.recent(c.get('principal'), c.req.valid('query').app) }),
    )
    .post('/tidy/runs/:id/undo', valid('param', Run), async (c) => {
      const principal = c.get('principal')
      return c.json(await tidy.undo(principal, c.req.valid('param').id, viaFor(principal)))
    })
    .get('/tidy/:app', valid('param', App), async (c) =>
      c.json(await tidy.suggest(c.get('principal'), c.req.valid('param').app)),
    )
    .post('/tidy/:app', valid('param', App), valid('json', Apply), async (c) => {
      const principal = c.get('principal')
      return c.json(
        await tidy.apply(
          principal,
          c.req.valid('param').app,
          c.req.valid('json').items,
          viaFor(principal),
        ),
      )
    })
    .post('/tidy/:app/not-now', valid('param', App), async (c) =>
      c.json(await tidy.snooze(c.get('principal'), c.req.valid('param').app)),
    )
}
