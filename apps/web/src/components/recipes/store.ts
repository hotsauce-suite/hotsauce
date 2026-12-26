import { recipeDraft } from '@hotsauce/format'
import { useEffect, useSyncExternalStore } from 'react'
import { type Recipe, recipesApi } from '../../api/recipes'
import { openAssistant } from '../assistant/state'

// The member's recipes (docs/PLAN-recipes.md), loaded once and shared by every place that shows
// them: Ask, the meeting note's ask bar, Meetings home and the Mac app's menus.

let recipes: Recipe[] | null = null
let loading: Promise<void> | null = null
let latest = 0
const listeners = new Set<() => void>()

function emit(): void {
  for (const l of listeners) l()
}

/** Loads (or reloads) the list; failures leave the last list in place. */
export function reloadRecipes(): Promise<void> {
  // Only the newest load lands, and none asked for before a sign-out.
  const mine = ++latest
  loading = recipesApi.list().then(
    (r) => {
      if (mine !== latest) return
      recipes = r.recipes
      emit()
    },
    () => {
      if (mine !== latest) return
      recipes ??= []
      emit()
    },
  )
  return loading
}

/** Forgets the list (at sign-out, and for tests). */
export function resetRecipes(): void {
  latest++
  recipes = null
  loading = null
  emit()
}

/** The recipes, or null until they've loaded. Loads them on first use. */
export function useRecipes(): Recipe[] | null {
  const list = useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => recipes,
  )
  useEffect(() => {
    if (!loading) void reloadRecipes()
  }, [])
  return list
}

/** The recipe with this id once loaded (null when there's none). */
export async function findRecipe(id: string): Promise<Recipe | null> {
  if (!loading) void reloadRecipes()
  await loading
  return recipes?.find((r) => r.id === id) ?? null
}

/**
 * Runs a recipe in Ask, with whatever page is open attached. One that ends in "…" fills the
 * box for the member to finish instead.
 */
export function runRecipe(recipe: Pick<Recipe, 'prompt' | 'fill'>): void {
  if (recipe.fill) openAssistant(undefined, recipeDraft(recipe.prompt))
  else openAssistant(recipe.prompt)
}

/** The recipes whose name starts with (or has a word starting with) what follows the "/". */
export function matchRecipes(list: Recipe[], query: string): Recipe[] {
  const q = query.trim().toLowerCase()
  if (q === '') return list
  return list.filter((r) => {
    const name = r.name.toLowerCase()
    return name.startsWith(q) || name.split(/[^a-z0-9]+/).some((w) => w.startsWith(q))
  })
}
