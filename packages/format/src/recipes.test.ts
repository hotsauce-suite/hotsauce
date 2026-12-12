import { describe, expect, it } from 'vitest'
import {
  isRecipeId,
  parseRecipe,
  recipeDraft,
  recipeIdOf,
  recipeNeedsInput,
  recipeSlug,
  STARTER_RECIPES,
  serializeRecipe,
} from './recipes.js'

describe('recipe files (PLAN-recipes R1)', () => {
  it('reads name, meeting and the question', () => {
    const text = '---\nname: Weekly wins\nmeeting: true\n---\nWhat went well this week?\n'
    expect(parseRecipe(text, 'weekly-wins')).toEqual({
      id: 'weekly-wins',
      name: 'Weekly wins',
      prompt: 'What went well this week?',
      meeting: true,
      hidden: false,
    })
  })

  it('falls back to the id for a missing name, and needs a question unless hidden', () => {
    expect(parseRecipe('Just the question', 'q')?.name).toBe('q')
    expect(parseRecipe('---\nname: Empty\n---\n\n', 'e')).toBeNull()
    expect(parseRecipe('---\nhidden: true\n---\n', 'prep-my-day')).toMatchObject({
      hidden: true,
      prompt: '',
    })
  })

  it('round-trips through serializeRecipe, starters included', () => {
    const cases = [
      ...STARTER_RECIPES,
      {
        id: 'x',
        name: 'Colon: and "quotes"',
        prompt: 'Line one\n\nLine two',
        meeting: false,
        hidden: false,
      },
      { id: 'gone', name: 'gone', prompt: '', meeting: false, hidden: true },
    ]
    for (const recipe of cases) {
      const { id, ...rest } = recipe
      expect(parseRecipe(serializeRecipe(rest), id)).toEqual(recipe)
    }
  })

  it('knows recipe file paths and ids', () => {
    expect(recipeIdOf('.hearth/recipes/prep-my-day.md')).toBe('prep-my-day')
    expect(recipeIdOf('.hearth/recipes/sub/x.md')).toBeNull()
    expect(recipeIdOf('.hearth/recipes/Bad Name.md')).toBeNull()
    expect(recipeIdOf('docs/prep.md')).toBeNull()
    expect(isRecipeId('a-1')).toBe(true)
    expect(isRecipeId('-a')).toBe(false)
  })
})

describe('blanks and ids (PLAN-recipes R2, R4)', () => {
  it('a question ending in an ellipsis waits for the member', () => {
    expect(recipeNeedsInput('What did we decide about…')).toBe(true)
    expect(recipeNeedsInput('What did we decide about...  ')).toBe(true)
    expect(recipeNeedsInput('List my tasks.')).toBe(false)
    expect(recipeDraft('What did we decide about…')).toBe('What did we decide about ')
  })

  it('makes ids from names', () => {
    expect(recipeSlug('Draft a follow-up email!')).toBe('draft-a-follow-up-email')
    expect(recipeSlug('Café résumé')).toBe('cafe-resume')
    expect(recipeSlug('…')).toBe('recipe')
    expect(isRecipeId(recipeSlug('x'.repeat(200)))).toBe(true)
  })

  it('starters have valid ids', () => {
    for (const r of STARTER_RECIPES) expect(isRecipeId(r.id)).toBe(true)
  })

  it('has a starter for who is waiting, built on list_waiting (docs/PLAN-waiting.md R8)', () => {
    const r = STARTER_RECIPES.find((x) => x.id === 'whos-waiting-on-me')
    expect(r?.name).toBe('Who’s waiting on me?')
    expect(r?.prompt).toContain('list_waiting')
    expect(recipeNeedsInput(r?.prompt ?? '')).toBe(false)
  })
})
