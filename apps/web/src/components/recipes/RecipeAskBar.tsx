import { type FormEvent, type KeyboardEvent, useState } from 'react'
import { openAssistant } from '../assistant/state'
import { Icon } from '../Icon'
import { RecipeChips } from './RecipeChips'
import { RecipeSlashList, useRecipeSlash } from './slash'
import { runRecipe, useRecipes } from './store'

/**
 * A bar pinned to the foot of a page (Meetings home, docs/PLAN-recipes.md R11): the recipes as
 * chips and a box whose question goes to Ask (⌘J). "/" in the box lists the recipes.
 */
export function RecipeAskBar({ placeholder }: { placeholder: string }) {
  const recipes = useRecipes()
  const [draft, setDraft] = useState('')
  const slash = useRecipeSlash(draft, recipes, (recipe) => {
    setDraft('')
    runRecipe(recipe)
  })

  const ask = (event?: FormEvent) => {
    event?.preventDefault()
    const question = draft.trim()
    if (!question) return
    setDraft('')
    openAssistant(question)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (slash.onKeyDown(event)) return
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      ask()
    }
  }

  return (
    <div
      data-testid="recipe-ask-bar"
      className="shrink-0 border-t border-ash/70 bg-paper/85 py-2.5 backdrop-blur-sm"
    >
      <div className="mx-auto w-full max-w-[var(--measure)] px-3 md:px-6">
        {/* A phone has no room for a row of chips at the foot (they'd run off the side, R11):
            "/" in the box lists the recipes there. */}
        <RecipeChips recipes={recipes ?? []} onPick={runRecipe} className="mb-2 max-md:hidden" />
        <form
          onSubmit={ask}
          data-snow-ledge
          data-frost
          className="relative flex items-end gap-2 rounded-xl border border-ash bg-paper-raised px-3 py-2 shadow-[0_1px_2px_rgb(70_34_12/0.08)] focus-within:border-ember"
        >
          <RecipeSlashList slash={slash} id="ask-bar-recipe-slash" />
          <Icon name="sparkle" className="mb-2 size-4 shrink-0 text-ember" />
          <textarea
            data-testid="recipe-ask-input"
            aria-label={placeholder}
            aria-controls={slash.open ? 'ask-bar-recipe-slash' : undefined}
            aria-activedescendant={slash.open ? `ask-bar-recipe-slash-${slash.active}` : undefined}
            rows={1}
            value={draft}
            placeholder={placeholder}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
            className="max-h-32 min-h-8 flex-1 resize-none border-0 bg-transparent py-1.5 text-[0.95rem] text-ink placeholder:text-ink-faint focus-visible:shadow-none"
          />
          <button
            type="submit"
            data-testid="recipe-ask-send"
            disabled={!draft.trim()}
            className="h-8 shrink-0 rounded-lg bg-ember px-3 text-sm font-medium text-paper-raised hover:bg-ember-strong disabled:opacity-40"
          >
            Ask
          </button>
        </form>
      </div>
    </div>
  )
}
