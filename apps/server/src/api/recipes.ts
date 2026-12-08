import { Hono } from 'hono'
import { Recipes } from '../recipes/index.js'
import type { AppDeps, AppEnv } from './env.js'

/** `/api/recipes`: saved questions for Ask (docs/PLAN-recipes.md R6). */
export function recipeRoutes(deps: Pick<AppDeps, 'git' | 'spaces' | 'syncer'>) {
  const recipes = new Recipes({ git: deps.git, spaces: deps.spaces, syncer: deps.syncer })
  const body = async (c: { req: { json: () => Promise<unknown> } }) =>
    (await c.req.json().catch(() => null)) as Record<string, unknown> | null
  return new Hono<AppEnv>()
    .get('/recipes', async (c) => c.json({ recipes: await recipes.list(c.get('principal')) }))
    .post('/recipes', async (c) => {
      const input = await body(c)
      const recipe = await recipes.create(c.get('principal'), input, input?.where)
      return c.json(recipe, 201)
    })
    .put('/recipes/:source/:id', async (c) =>
      c.json(
        await recipes.update(
          c.get('principal'),
          c.req.param('source'),
          c.req.param('id'),
          await body(c),
        ),
      ),
    )
    .delete('/recipes/:source/:id', async (c) => {
      await recipes.remove(c.get('principal'), c.req.param('source'), c.req.param('id'))
      return c.body(null, 204)
    })
}
