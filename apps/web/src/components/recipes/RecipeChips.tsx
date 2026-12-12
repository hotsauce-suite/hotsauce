import type { Recipe } from '../../api/recipes'
import { Icon } from '../Icon'

/** Recipes as a row of chips (docs/PLAN-recipes.md): one click runs one. */
export function RecipeChips({
  recipes,
  onPick,
  label = 'Recipes',
  className = '',
}: {
  recipes: Recipe[]
  onPick: (recipe: Recipe) => void
  label?: string
  className?: string
}) {
  if (recipes.length === 0) return null
  return (
    <ul
      aria-label={label}
      data-testid="recipe-chips"
      className={`flex flex-wrap gap-1.5 ${className}`}
    >
      {recipes.map((r) => (
        <li key={`${r.source}:${r.id}`} className="shrink-0">
          <button
            type="button"
            data-testid="recipe-chip"
            title={r.prompt}
            onClick={() => onPick(r)}
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-ash bg-paper-raised px-2.5 py-1 text-xs text-ink-soft hover:border-ink-faint hover:text-ink"
          >
            <Icon name="sparkle" className="size-3 shrink-0 text-ember" />
            {r.name}
          </button>
        </li>
      ))}
    </ul>
  )
}
