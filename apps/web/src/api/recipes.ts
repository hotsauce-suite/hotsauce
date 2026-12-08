// Client for `/api/recipes` (docs/PLAN-recipes.md): saved questions for Ask.

import { request } from './client'

export type RecipeSource = 'starter' | 'team' | 'personal'

export interface Recipe {
  id: string
  name: string
  prompt: string
  meeting: boolean
  /** The question ends in "…": it fills Ask's box and waits for the member to finish it. */
  fill: boolean
  source: RecipeSource
}

export interface RecipeInput {
  name: string
  prompt: string
  meeting: boolean
}

const one = (r: Pick<Recipe, 'source' | 'id'>) =>
  `/api/recipes/${encodeURIComponent(r.source)}/${encodeURIComponent(r.id)}`

export const recipesApi = {
  list: () => request<{ recipes: Recipe[] }>('/api/recipes'),
  create: (input: RecipeInput & { where: 'team' | 'personal' }) =>
    request<Recipe>('/api/recipes', { method: 'POST', json: input }),
  update: (recipe: Pick<Recipe, 'source' | 'id'>, input: RecipeInput) =>
    request<Recipe>(one(recipe), { method: 'PUT', json: input }),
  remove: (recipe: Pick<Recipe, 'source' | 'id'>) =>
    request<void>(one(recipe), { method: 'DELETE' }),
}
