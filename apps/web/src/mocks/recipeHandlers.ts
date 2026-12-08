// `/api/recipes` for the demo and tests (docs/PLAN-recipes.md R14): the starter recipes plus any
// made while the page is open, team ones shared and personal ones per member, checked as the
// server does.

import { recipeNeedsInput, recipeSlug, STARTER_RECIPES } from '@hotsauce/format'
import { type AnyHandler, HttpResponse, http } from 'msw'
import type { Recipe, RecipeSource } from '../api/recipes'

type Stored = Omit<Recipe, 'fill'> & { owner: string; hidden?: boolean }

export function recipeHandlers(): AnyHandler[] {
  const stored: Stored[] = []
  const who = (request: Request) => request.headers.get('x-hearth-dev-user') ?? 'me'
  const bad = (message: string) =>
    HttpResponse.json({ error: { code: 'bad_request', message } }, { status: 400 })
  const missing = () =>
    HttpResponse.json({ error: { code: 'not_found', message: 'No such recipe' } }, { status: 404 })

  const list = (me: string): Recipe[] => {
    const merged = new Map<string, Recipe>()
    const layers: Array<[RecipeSource, Stored[]]> = [
      ['starter', STARTER_RECIPES.map((r) => ({ ...r, source: 'starter', owner: '' }))],
      ['team', stored.filter((r) => r.source === 'team')],
      ['personal', stored.filter((r) => r.source === 'personal' && r.owner === me)],
    ]
    for (const [, layer] of layers) {
      for (const r of layer) {
        if (r.hidden) merged.delete(r.id)
        else
          merged.set(r.id, {
            id: r.id,
            name: r.name,
            prompt: r.prompt,
            meeting: r.meeting,
            source: r.source,
            fill: recipeNeedsInput(r.prompt),
          })
      }
    }
    const order = new Map(STARTER_RECIPES.map((r, i) => [r.id, i]))
    const rank = (r: Recipe) => order.get(r.id) ?? Number.POSITIVE_INFINITY
    return [...merged.values()].sort((a, b) =>
      rank(a) !== rank(b) ? rank(a) - rank(b) : a.name.localeCompare(b.name),
    )
  }

  const check = (body: Record<string, unknown> | null) => {
    const name = typeof body?.name === 'string' ? body.name.trim() : ''
    const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : ''
    if (name === '' || name.length > 60) return null
    if (prompt === '') return null
    return { name, prompt, meeting: body?.meeting === true }
  }

  const put = (entry: Stored) => {
    const at = stored.findIndex(
      (r) =>
        r.id === entry.id &&
        r.source === entry.source &&
        (entry.source === 'team' || r.owner === entry.owner),
    )
    if (at === -1) stored.push(entry)
    else stored[at] = entry
  }

  return [
    http.get('/api/recipes', ({ request }) => HttpResponse.json({ recipes: list(who(request)) })),
    http.post('/api/recipes', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown> | null
      const input = check(body)
      if (!input) return bad('Give the recipe a name and a question')
      const where = body?.where
      if (where !== 'team' && where !== 'personal') return bad('Say where to keep it')
      const me = who(request)
      const taken = new Set([...STARTER_RECIPES.map((r) => r.id), ...stored.map((r) => r.id)])
      const base = recipeSlug(input.name)
      let id = base
      for (let n = 2; taken.has(id); n++) id = `${base}-${n}`
      put({ id, ...input, source: where, owner: me })
      return HttpResponse.json(
        { id, ...input, source: where, fill: recipeNeedsInput(input.prompt) },
        { status: 201 },
      )
    }),
    http.put('/api/recipes/:source/:id', async ({ request, params }) => {
      const me = who(request)
      const current = list(me).find((r) => r.id === params.id && r.source === params.source)
      if (!current) return missing()
      const input = check((await request.json()) as Record<string, unknown> | null)
      if (!input) return bad('Give the recipe a name and a question')
      const source = current.source === 'starter' ? 'personal' : current.source
      put({ id: current.id, ...input, source, owner: me })
      return HttpResponse.json({
        id: current.id,
        ...input,
        source,
        fill: recipeNeedsInput(input.prompt),
      })
    }),
    http.delete('/api/recipes/:source/:id', ({ request, params }) => {
      const me = who(request)
      const current = list(me).find((r) => r.id === params.id && r.source === params.source)
      if (!current) return missing()
      if (STARTER_RECIPES.some((r) => r.id === current.id)) {
        const source = current.source === 'starter' ? 'personal' : current.source
        put({ ...current, source, owner: me, hidden: true })
      } else {
        const at = stored.findIndex(
          (r) =>
            r.id === current.id &&
            r.source === current.source &&
            (r.source === 'team' || r.owner === me),
        )
        if (at !== -1) stored.splice(at, 1)
      }
      return new HttpResponse(null, { status: 204 })
    }),
  ]
}
