import { type KeyboardEvent, useState } from 'react'
import type { Recipe } from '../../api/recipes'
import { matchRecipes } from './store'

/** What follows a "/" that starts the box, or null when the box doesn't start with one. */
export function slashQuery(value: string): string | null {
  const match = /^\/([^\n/]*)$/.exec(value)
  return match ? (match[1] ?? '') : null
}

/**
 * "/" at the start of a box lists recipes (docs/PLAN-recipes.md R8): arrows move, Enter or Tab
 * picks, Escape closes. Call `onKeyDown` first in the box's own key handler; it returns true when
 * it used the key.
 */
export function useRecipeSlash(
  value: string,
  recipes: Recipe[] | null,
  onPick: (recipe: Recipe) => void,
) {
  const [active, setActive] = useState(0)
  const [closedFor, setClosedFor] = useState<string | null>(null)
  const query = slashQuery(value)
  // Escape closes the list for what's typed; once the box no longer starts with "/", forget it.
  if (closedFor !== null && query === null) setClosedFor(null)
  const items = query === null || closedFor === value ? [] : matchRecipes(recipes ?? [], query)
  const open = items.length > 0
  const current = Math.min(active, Math.max(items.length - 1, 0))

  const pick = (recipe: Recipe) => {
    setActive(0)
    onPick(recipe)
  }

  const onKeyDown = (event: KeyboardEvent): boolean => {
    if (!open || event.nativeEvent.isComposing) return false
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive((current + step + items.length) % items.length)
      return true
    }
    if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
      event.preventDefault()
      const recipe = items[current]
      if (recipe) pick(recipe)
      return true
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      setClosedFor(value)
      return true
    }
    return false
  }

  return { open, items, active: current, onKeyDown, pick, setActive }
}

/** The list a "/" opens, drawn above the box. */
export function RecipeSlashList({
  slash,
  id,
}: {
  slash: ReturnType<typeof useRecipeSlash>
  id: string
}) {
  if (!slash.open) return null
  return (
    <ul
      id={id}
      // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: the picker's list
      role="listbox"
      aria-label="Recipes"
      data-testid="recipe-slash"
      className="absolute right-0 bottom-full left-0 z-10 mb-1 max-h-60 overflow-y-auto rounded-lg border border-ash bg-paper-raised p-1 shadow-float"
    >
      {slash.items.map((r, i) => (
        <li
          key={`${r.source}:${r.id}`}
          id={`${id}-${i}`}
          // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: an option in it
          role="option"
          tabIndex={-1}
          aria-selected={i === slash.active}
          data-testid="recipe-slash-item"
          // Mouse down, not click, so the box keeps its focus.
          onMouseDown={(e) => {
            e.preventDefault()
            slash.pick(r)
          }}
          onMouseEnter={() => slash.setActive(i)}
          className={`cursor-pointer truncate rounded-md px-2 py-1.5 text-sm ${i === slash.active ? 'bg-paper-sunk text-ink' : 'text-ink-soft'}`}
        >
          /{r.name}
        </li>
      ))}
    </ul>
  )
}
