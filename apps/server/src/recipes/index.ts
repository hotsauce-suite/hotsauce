// Recipes (docs/PLAN-recipes.md): saved questions for Ask, as files in the team space and each
// member's personal space, over a built-in starter set. Git is the truth; nothing is indexed.

import {
  isRecipeId,
  parseRecipe,
  RECIPE_NAME_MAX,
  RECIPE_PROMPT_MAX,
  RECIPES_DIR,
  type RecipeFile,
  recipeIdOf,
  recipeNeedsInput,
  recipePath,
  recipeSlug,
  STARTER_RECIPES,
  serializeRecipe,
} from '@hotsauce/format'
import type { Principal } from '../auth/index.js'
import { HotsauceError } from '../errors.js'
import { formatCommitMessage, type GitStore } from '../git/index.js'
import type { SpaceService } from '../spaces/index.js'
import type { Syncer } from '../sync/index.js'

export type RecipeSource = 'starter' | 'team' | 'personal'

export interface RecipeView {
  id: string
  name: string
  prompt: string
  meeting: boolean
  /** The question ends in "…": it fills Ask's box instead of running at once. */
  fill: boolean
  source: RecipeSource
}

export interface RecipeInput {
  name: string
  prompt: string
  meeting: boolean
}

export interface RecipesDeps {
  git: Pick<GitStore, 'listTree' | 'readFile' | 'readBlobsBatch' | 'commit'>
  spaces: Pick<SpaceService, 'visibleSpaces'>
  syncer: Pick<Syncer, 'afterHeadChanged'>
  log?: (message: string) => void
}

type Layer = Map<string, RecipeFile>

export class Recipes {
  readonly #deps: RecipesDeps

  constructor(deps: RecipesDeps) {
    this.#deps = deps
  }

  /** Starters, then team, then personal by id (later wins); hidden ones left out. */
  async list(principal: Principal): Promise<RecipeView[]> {
    const layers = await this.#layers(principal)
    const merged = new Map<string, RecipeView>()
    for (const [source, layer] of layers) {
      for (const r of layer.values()) {
        if (r.hidden) merged.delete(r.id)
        else merged.set(r.id, view(r, source))
      }
    }
    const order = new Map(STARTER_RECIPES.map((r, i) => [r.id, i]))
    return [...merged.values()].sort((a, b) => {
      const sa = order.get(a.id) ?? Number.POSITIVE_INFINITY
      const sb = order.get(b.id) ?? Number.POSITIVE_INFINITY
      return sa !== sb ? sa - sb : a.name.localeCompare(b.name)
    })
  }

  /** A new recipe in the team space or the member's own, with an id from its name. */
  async create(principal: Principal, input: unknown, where: unknown): Promise<RecipeView> {
    const recipe = checkInput(input)
    if (where !== 'team' && where !== 'personal')
      throw new HotsauceError('bad_request', 'Say where to keep it: "team" or "personal"')
    const layers = await this.#layers(principal)
    const taken = new Set(layers.flatMap(([, layer]) => [...layer.keys()]))
    const base = recipeSlug(recipe.name)
    let id = base
    for (let n = 2; taken.has(id); n++) id = `${base.slice(0, 60)}-${n}`
    await this.#write(principal, where, id, { ...recipe, hidden: false }, 'add')
    return view({ id, ...recipe, hidden: false }, where)
  }

  /**
   * Changes a recipe in place. A starter's change is kept in the member's personal space under
   * the same id, so it replaces the starter for them only.
   */
  async update(
    principal: Principal,
    source: string,
    id: string,
    input: unknown,
  ): Promise<RecipeView> {
    const recipe = checkInput(input)
    const current = await this.#find(principal, source, id)
    const where = current.source === 'starter' ? 'personal' : current.source
    await this.#write(principal, where, id, { ...recipe, hidden: false }, 'edit')
    return view({ id, ...recipe, hidden: false }, where)
  }

  /**
   * Deletes a team or personal recipe's file. A starter is hidden instead (for this member, or
   * for the team when the team had changed it), so it doesn't come back from underneath.
   */
  async remove(principal: Principal, source: string, id: string): Promise<void> {
    const current = await this.#find(principal, source, id)
    const where = current.source === 'starter' ? 'personal' : current.source
    const hide = STARTER_RECIPES.some((r) => r.id === id)
    await this.#write(
      principal,
      where,
      id,
      hide ? { name: current.name, prompt: '', meeting: false, hidden: true } : null,
      'remove',
      current.name,
    )
  }

  async #find(principal: Principal, source: string, id: string): Promise<RecipeView> {
    if (!isRecipeId(id)) throw new HotsauceError('not_found', 'No such recipe')
    const found = (await this.list(principal)).find((r) => r.id === id && r.source === source)
    if (!found) throw new HotsauceError('not_found', 'No such recipe')
    return found
  }

  async #layers(principal: Principal): Promise<Array<[RecipeSource, Layer]>> {
    const spaces = await this.#deps.spaces.visibleSpaces(principal)
    const starters: Layer = new Map(STARTER_RECIPES.map((r) => [r.id, r]))
    const out: Array<[RecipeSource, Layer]> = [['starter', starters]]
    for (const kind of ['team', 'personal'] as const) {
      const layer: Layer = new Map()
      for (const space of spaces.filter((s) => s.kind === kind)) {
        for (const r of await this.#readSpace(space.name)) layer.set(r.id, r)
      }
      out.push([kind, layer])
    }
    return out
  }

  async #readSpace(space: string): Promise<RecipeFile[]> {
    const entries = await this.#deps.git.listTree(space, RECIPES_DIR).catch(() => [])
    const files = entries.filter((e) => e.type === 'file' && recipeIdOf(e.path))
    // One `cat-file --batch` for every file; if it fails (output too big), each is read alone.
    const blobs = await this.#deps.git
      .readBlobsBatch(
        space,
        files.flatMap((e) => (e.oid ? [e.oid] : [])),
      )
      .catch(() => new Map<string, string>())
    const recipes: RecipeFile[] = []
    for (const entry of files) {
      const id = recipeIdOf(entry.path)
      if (!id) continue
      try {
        const batched = entry.oid ? blobs.get(entry.oid) : undefined
        const content = batched ?? (await this.#deps.git.readFile(space, entry.path)).content
        const recipe = parseRecipe(content, id)
        if (recipe) recipes.push(recipe)
      } catch (err) {
        ;(this.#deps.log ?? console.warn)(`skipping recipe ${space}/${entry.path}: ${err}`)
      }
    }
    return recipes
  }

  async #write(
    principal: Principal,
    where: 'team' | 'personal',
    id: string,
    recipe: Omit<RecipeFile, 'id'> | null,
    verb: 'add' | 'edit' | 'remove',
    title = recipe?.name ?? id,
  ): Promise<void> {
    const spaces = await this.#deps.spaces.visibleSpaces(principal)
    const space = spaces.find((s) => s.kind === where)?.name
    if (!space)
      throw new HotsauceError(
        'bad_request',
        where === 'team' ? 'There is no team space' : 'You have no personal space',
      )
    await this.#deps.git.commit(space, {
      changes: [{ path: recipePath(id), content: recipe ? serializeRecipe(recipe) : null }],
      author: { name: principal.name, email: principal.email },
      message: formatCommitMessage({ app: 'recipes', verb, title }),
    })
    await this.#deps.syncer.afterHeadChanged(space)
  }
}

function view(r: RecipeFile, source: RecipeSource): RecipeView {
  return {
    id: r.id,
    name: r.name,
    prompt: r.prompt,
    meeting: r.meeting,
    fill: recipeNeedsInput(r.prompt),
    source,
  }
}

function checkInput(input: unknown): RecipeInput {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const name = typeof o.name === 'string' ? o.name.replace(/\s+/g, ' ').trim() : ''
  const prompt = typeof o.prompt === 'string' ? o.prompt.trim() : ''
  if (name === '') throw new HotsauceError('bad_request', 'Give the recipe a name')
  if (name.length > RECIPE_NAME_MAX)
    throw new HotsauceError(
      'bad_request',
      `Keep the name to ${RECIPE_NAME_MAX} characters or fewer`,
    )
  if (prompt === '') throw new HotsauceError('bad_request', 'Write what the recipe asks')
  if (prompt.length > RECIPE_PROMPT_MAX)
    throw new HotsauceError(
      'bad_request',
      `Keep the question to ${RECIPE_PROMPT_MAX} characters or fewer`,
    )
  return { name, prompt, meeting: o.meeting === true }
}
