import { Hono } from 'hono'
import { z } from 'zod'
import type { AppDeps, AppEnv } from './env.js'
import { valid } from './validate.js'

const Year = z.coerce.number().int().min(2000).max(2100)
const Zone = z.string().min(1).max(100).default('UTC')

/** Year in review (docs/PLAN-year-in-review.md): the member's own recap and the team's. */
export function recapRoutes(deps: Pick<AppDeps, 'recaps'>) {
  const { recaps } = deps
  return new Hono<AppEnv>()
    .basePath('/recap')
    .get('/', valid('query', z.object({ year: Year.optional(), tz: Zone })), async (c) => {
      const { year, tz } = c.req.valid('query')
      return c.json(await recaps.personal(c.get('principal'), { tz, ...(year ? { year } : {}) }))
    })
    .post(
      '/quote',
      valid(
        'json',
        z.object({ year: Year, tz: Zone, action: z.enum(['shuffle', 'hide', 'show']) }),
      ),
      async (c) => c.json(await recaps.quote(c.get('principal'), c.req.valid('json'))),
    )
    .get('/team', valid('query', z.object({ year: Year.optional(), tz: Zone })), async (c) => {
      const { year, tz } = c.req.valid('query')
      return c.json(await recaps.team(c.get('principal'), { tz, ...(year ? { year } : {}) }))
    })
}
