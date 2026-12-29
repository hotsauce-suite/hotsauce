import { Hono } from 'hono'
import { z } from 'zod'
import { type AppDeps, type AppEnv, authorOf } from './env.js'
import { viaFor } from './tokens.js'
import { PathParam, valid } from './validate.js'

const SpaceName = z.string().min(1).max(120)
/** People and clips are in no space, so theirs is empty. */
const Item = z.object({ space: z.string().max(120), path: PathParam })

/** Double-bracket links and mentions (docs/PLAN-double-bracket-links.md). */
export function wikiLinkRoutes(deps: Pick<AppDeps, 'mentions'>) {
  const { mentions } = deps
  return new Hono<AppEnv>()
    .get(
      '/wiki-links/targets',
      valid('query', z.object({ q: z.string().max(200), space: SpaceName.optional() })),
      async (c) => {
        const { q, space } = c.req.valid('query')
        return c.json(await mentions.suggest(c.get('principal'), q, space ?? null))
      },
    )
    .post(
      '/wiki-links/resolve',
      valid(
        'json',
        z.object({
          space: SpaceName,
          links: z
            .array(
              z.object({ target: z.string().max(1000), text: z.string().max(1000).optional() }),
            )
            .max(500),
        }),
      ),
      async (c) => {
        const { space, links } = c.req.valid('json')
        return c.json(await mentions.resolve(c.get('principal'), space, links))
      },
    )
    .get(
      '/wiki-links/page',
      valid(
        'query',
        z.object({
          space: SpaceName,
          target: z.string().min(1).max(1000),
          text: z.string().max(1000).optional(),
          heading: z.string().max(1000).optional(),
          /** For showing the page inside another, rather than a preview. */
          whole: z.literal('1').optional(),
        }),
      ),
      async (c) => {
        const { space, whole, ...link } = c.req.valid('query')
        return c.json({ page: await mentions.page(c.get('principal'), space, link, whole === '1') })
      },
    )
    .get('/graph', async (c) => c.json(await mentions.graph(c.get('principal'))))
    .get('/mentions', valid('query', Item), async (c) =>
      c.json(await mentions.list(c.get('principal'), c.req.valid('query'))),
    )
    .post(
      '/mentions/link',
      valid(
        'json',
        z.object({
          item: Item,
          page: z.object({ space: SpaceName, path: PathParam }),
          at: z.number().int().min(0),
          words: z.string().min(1).max(1000),
        }),
      ),
      async (c) => {
        const p = c.get('principal')
        await mentions.link(p, c.req.valid('json'), authorOf(p), viaFor(p))
        return c.json({ ok: true })
      },
    )
}
