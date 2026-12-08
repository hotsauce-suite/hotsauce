import type { Recipe } from '../../api/recipes'
import { Icon } from '../Icon'

/** Recipes as a row of chips (docs/PLAN-recipes.md): one click runs one. */
export function RecipeChips({
  recipes,
  onPick,
  label = 'Recipes',
  className = '',
  scroll = false,
}: {
  recipes: Recipe[]
  onPick: (recipe: Recipe) => void
  label?: string
  className?: string
  /** One row that scrolls sideways on a phone, for bars at the foot of a page. */
  scroll?: boolean
}) {
  if (recipes.length === 0) return null
  return (
    <ul
      aria-label={label}
      data-testid="recipe-chips"
      className={`flex gap-1.5 ${scroll ? '[scrollbar-width:none] -mx-1 overflow-x-auto px-1 max-md:flex-nowrap md:flex-wrap' : 'flex-wrap'} ${className}`}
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
