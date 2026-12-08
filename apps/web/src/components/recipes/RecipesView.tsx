import { type FormEvent, useState } from 'react'
import { type Recipe, recipesApi } from '../../api/recipes'
import { Icon } from '../Icon'
import { reloadRecipes, useRecipes } from './store'

const SOURCE: Record<Recipe['source'], string> = {
  starter: 'Starter',
  team: 'Whole team',
  personal: 'Just me',
}

/** Ask's Recipes view (docs/PLAN-recipes.md R9): every recipe, to run, change or remove. */
export function RecipesView({
  onRun,
  onEdit,
}: {
  onRun: (recipe: Recipe) => void
  onEdit: (recipe: Recipe | null) => void
}) {
  const recipes = useRecipes()
  const [notice, setNotice] = useState<string | null>(null)
  // A team recipe goes for everyone: its Remove asks once more, in place.
  const [confirming, setConfirming] = useState<string | null>(null)

  const remove = async (recipe: Recipe) => {
    if (recipe.source === 'team' && confirming !== recipe.id) {
      setConfirming(recipe.id)
      return
    }
    setConfirming(null)
    setNotice(null)
    try {
      await recipesApi.remove(recipe)
      await reloadRecipes()
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Couldn’t remove that')
    }
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-3" data-testid="recipes-view">
      <div className="flex items-center justify-between px-1 pb-2">
        <h3 className="text-sm font-semibold text-ink-soft">Recipes</h3>
        <button
          type="button"
          data-testid="recipe-new"
          onClick={() => onEdit(null)}
          className="inline-flex items-center gap-1 rounded-lg border border-ash px-2 py-1 text-xs text-ink hover:bg-paper-sunk"
        >
          <Icon name="plus" className="size-3" />
          New recipe
        </button>
      </div>
      <p className="px-1 pb-3 text-xs text-ink-faint">
        Saved questions, one click away in Ask and on meeting notes. Type / in the box to pick one.
        Team recipes are for everyone; starters are yours to change or remove.
      </p>
      {notice ? (
        <p role="alert" className="px-1 pb-2 text-xs text-ink-soft">
          {notice}
        </p>
      ) : null}
      {recipes === null ? (
        <p className="px-1 text-sm text-ink-faint">Loading…</p>
      ) : recipes.length === 0 ? (
        <p className="px-1 text-sm text-ink-faint">No recipes yet. Make one with New recipe.</p>
      ) : (
        <ul className="space-y-1">
          {recipes.map((r) => (
            <li
              key={`${r.source}:${r.id}`}
              data-testid="recipe-row"
              className="group rounded-lg px-2 py-1.5 hover:bg-paper-sunk"
            >
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onRun(r)}
                  className="min-w-0 flex-1 truncate text-left text-sm text-ink"
                  title={`Run “${r.name}”`}
                >
                  {r.name}
                </button>
                <span className="shrink-0 text-xs text-ink-faint">
                  {SOURCE[r.source]}
                  {r.meeting ? ' · meeting notes' : ''}
                </span>
                <button
                  type="button"
                  aria-label={`Edit “${r.name}”`}
                  onClick={() => onEdit(r)}
                  className="flex size-7 items-center justify-center rounded-lg text-ink-faint hover:bg-paper hover:text-ink"
                >
                  <Icon name="pencil" className="size-3.5" />
                </button>
                {confirming === r.id && r.source === 'team' ? (
                  <button
                    type="button"
                    data-testid="recipe-remove-confirm"
                    onClick={() => void remove(r)}
                    onBlur={() => setConfirming(null)}
                    className="shrink-0 rounded-lg border border-ash px-2 py-1 text-xs text-ink hover:bg-paper"
                  >
                    Remove for everyone
                  </button>
                ) : (
                  <button
                    type="button"
                    aria-label={`Remove “${r.name}”`}
                    onClick={() => void remove(r)}
                    className="flex size-7 items-center justify-center rounded-lg text-ink-faint hover:bg-paper hover:text-ink"
                  >
                    <Icon name="trash" className="size-3.5" />
                  </button>
                )}
              </div>
              <p className="truncate text-xs text-ink-faint">{r.prompt}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** Making or changing one recipe. A new one may start from a question already asked. */
export function RecipeEditor({
  recipe,
  prompt = '',
  onDone,
}: {
  recipe: Recipe | null
  prompt?: string
  onDone: (saved: Recipe | null) => void
}) {
  const [name, setName] = useState(recipe?.name ?? '')
  const [text, setText] = useState(recipe?.prompt ?? prompt)
  const [meeting, setMeeting] = useState(recipe?.meeting ?? false)
  const [where, setWhere] = useState<'team' | 'personal'>('personal')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setNotice(null)
    try {
      const input = { name, prompt: text, meeting }
      const saved = recipe
        ? await recipesApi.update(recipe, input)
        : await recipesApi.create({ ...input, where })
      await reloadRecipes()
      onDone(saved)
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Couldn’t save that')
      setBusy(false)
    }
  }

  const field =
    'w-full rounded-lg border border-ash bg-paper px-3 py-2 text-sm text-ink focus:border-ink-faint focus:outline-none'
  return (
    <form
      onSubmit={(e) => void save(e)}
      className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4"
      data-testid="recipe-editor"
    >
      <h3 className="text-sm font-semibold text-ink-soft">
        {recipe ? 'Edit recipe' : 'New recipe'}
      </h3>
      <label className="block space-y-1">
        <span className="text-xs text-ink-soft">Name</span>
        <input
          data-testid="recipe-name"
          value={name}
          maxLength={60}
          // biome-ignore lint/a11y/noAutofocus: the editor opens to be typed in.
          autoFocus
          placeholder="Weekly wins"
          onChange={(e) => setName(e.target.value)}
          className={field}
        />
      </label>
      <label className="block space-y-1">
        <span className="text-xs text-ink-soft">What it asks</span>
        <textarea
          data-testid="recipe-prompt"
          value={text}
          rows={5}
          onChange={(e) => setText(e.target.value)}
          className={`${field} resize-y`}
        />
        <span className="block text-xs text-ink-faint">
          End it with … to fill the box and finish the question yourself each time.
        </span>
      </label>
      <label className="flex items-center gap-2 text-sm text-ink">
        <input
          type="checkbox"
          data-testid="recipe-meeting"
          checked={meeting}
          onChange={(e) => setMeeting(e.target.checked)}
        />
        Show on meeting notes
      </label>
      {recipe ? (
        recipe.source === 'starter' ? (
          <p className="text-xs text-ink-faint">Your change is for you only.</p>
        ) : null
      ) : (
        <fieldset className="space-y-1">
          <legend className="text-xs text-ink-soft">Who gets it</legend>
          {(
            [
              ['personal', 'Just me'],
              ['team', 'Whole team'],
            ] as const
          ).map(([value, label]) => (
            <label key={value} className="mr-4 inline-flex items-center gap-1.5 text-sm text-ink">
              <input
                type="radio"
                name="recipe-where"
                value={value}
                checked={where === value}
                onChange={() => setWhere(value)}
              />
              {label}
            </label>
          ))}
        </fieldset>
      )}
      {notice ? (
        <p role="alert" className="text-xs text-ink-soft">
          {notice}
        </p>
      ) : null}
      <div className="flex gap-2">
        <button
          type="submit"
          data-testid="recipe-save"
          disabled={busy || name.trim() === '' || text.trim() === ''}
          className="h-9 rounded-lg bg-ink px-3 text-sm font-medium text-paper disabled:opacity-40"
        >
          Save recipe
        </button>
        <button
          type="button"
          onClick={() => onDone(null)}
          className="h-9 rounded-lg border border-ash px-3 text-sm text-ink hover:bg-paper-sunk"
        >
          Cancel
        </button>
      </div>
    </form>
  )
}
