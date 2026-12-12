import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { renderApp } from '../../test/renderApp'
import { MAC_RECIPES_HANDLER, recipeRunPath } from './macBridge'
import { matchRecipes } from './store'

type Win = { webkit?: { messageHandlers?: Record<string, { postMessage(m: unknown): void }> } }

afterEach(() => {
  delete (window as Win).webkit
})

describe('running a recipe by address (PLAN-recipes R12)', () => {
  it('?recipe=<id> opens Ask, runs it, and tidies the address', async () => {
    const { router } = renderApp(recipeRunPath('prep-my-day'))
    const panel = await screen.findByTestId('assistant-panel')
    expect(await within(panel).findByText(/^Prepare me for today/)).toBeInTheDocument()
    await waitFor(() => expect(router.state.location.search).toBe(''))
  })
})

describe('the Mac app is told the recipes (PLAN-recipes R13)', () => {
  it('posts ids and names to the hotsauceRecipes handler', async () => {
    const posted: unknown[] = []
    ;(window as Win).webkit = {
      messageHandlers: { [MAC_RECIPES_HANDLER]: { postMessage: (m) => posted.push(m) } },
    }
    renderApp('/today')
    await waitFor(() => expect(posted).toHaveLength(1))
    expect(posted[0]).toEqual({
      recipes: [
        { id: 'my-open-to-dos', name: 'My open to-dos' },
        { id: 'prep-my-day', name: 'Prep my day' },
        { id: 'whos-waiting-on-me', name: 'Who’s waiting on me?' },
        { id: 'draft-follow-up-email', name: 'Draft a follow-up email' },
        { id: 'what-did-we-decide', name: 'What did we decide about…' },
      ],
    })
  })

  it('builds the address the menus open', () => {
    expect(recipeRunPath('a b')).toBe('/today?recipe=a%20b')
  })
})

describe('matching after a / (PLAN-recipes R8)', () => {
  const list = [
    { id: 'a', name: 'Prep my day', prompt: '', meeting: false, fill: false, source: 'starter' },
    { id: 'b', name: 'Weekly wins', prompt: '', meeting: false, fill: false, source: 'team' },
  ] as const
  it('matches the start of the name or of any word, ignoring case', () => {
    expect(matchRecipes([...list], '').map((r) => r.id)).toEqual(['a', 'b'])
    expect(matchRecipes([...list], 'DAY').map((r) => r.id)).toEqual(['a'])
    expect(matchRecipes([...list], 'wee').map((r) => r.id)).toEqual(['b'])
    expect(matchRecipes([...list], 'ins')).toEqual([])
  })
})
