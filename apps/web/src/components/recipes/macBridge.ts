// Recipes in the Mac app's menus (docs/PLAN-recipes.md R13). The page tells the app its recipes
// through the `hotsauceRecipes` handler; the app's Recipes submenus open `/today?recipe=<id>`,
// which runs one (AssistantHost).

import type { Recipe } from '../../api/recipes'

export const MAC_RECIPES_HANDLER = 'hotsauceRecipes'

interface Handler {
  postMessage(message: unknown): unknown
}

export function macRecipesHandler(): Handler | undefined {
  return (window as { webkit?: { messageHandlers?: Record<string, Handler> } }).webkit
    ?.messageHandlers?.[MAC_RECIPES_HANDLER]
}

/** What the app is told: names and ids, nothing else. */
export function macRecipesMessage(recipes: Recipe[]): { recipes: { id: string; name: string }[] } {
  return { recipes: recipes.map((r) => ({ id: r.id, name: r.name })) }
}

/** The address that runs a recipe from outside the page (the Mac's menus). */
export function recipeRunPath(id: string): string {
  return `/today?recipe=${encodeURIComponent(id)}`
}
