import { isMarkKey } from '@hotsauce/format'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppDeps, AppEnv } from './env.js'
import { valid } from './validate.js'

const Day = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })
const Zone = z.string().min(1).max(80)
const ListQuery = Day.extend({ zone: Zone.optional() })
const Key = z.object({ key: z.string().max(200).refine(isMarkKey) })
const Mark = z.discriminatedUnion('action', [
  z.object({ action: z.enum(['seen', 'done', 'undone']), zone: Zone, date: Day.shape.date }),
  z.object({
    action: z.literal('later'),
    when: z.enum(['tomorrow', 'monday']),
    zone: Zone,
    date: Day.shape.date,
  }),
])

/**
 * Needs you (docs/PLAN-needs-you.md): what waits on the member asking, for the top of Today and the
 * Mac app's Dock. `date` is the member's calendar date, from their device.
 */
export function needsYouRoutes(deps: Pick<AppDeps, 'needsYou'>) {
  const { needsYou } = deps
  return (
    new Hono<AppEnv>()
      .get('/needs-you', valid('query', ListQuery), async (c) =>
        c.json(await needsYou.list(c.get('principal'), c.req.valid('query'))),
      )
      .post('/needs-you/updates/clear', valid('json', Day), async (c) =>
        c.json(await needsYou.clearUpdates(c.get('principal'), c.req.valid('json').date)),
      )
      // A wait ready to nudge (docs/PLAN-waiting.md R5): adds the polite reminder comment.
      .post(
        '/needs-you/:key/nudge',
        valid('param', Key),
        valid('json', Day.extend({ zone: Zone })),
        async (c) =>
          c.json(
            await needsYou.nudge(c.get('principal'), c.req.valid('param').key, c.req.valid('json')),
          ),
      )
      .post('/needs-you/:key', valid('param', Key), valid('json', Mark), async (c) => {
        const body = c.req.valid('json')
        const req =
          body.action === 'later'
            ? { action: 'later' as const, when: body.when, zone: body.zone }
            : { action: body.action }
        return c.json(
          await needsYou.mark(c.get('principal'), c.req.valid('param').key, req, {
            zone: body.zone,
            date: body.date,
          }),
        )
      })
  )
}
