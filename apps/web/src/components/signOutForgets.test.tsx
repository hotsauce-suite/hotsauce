import { cleanup, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import { afterEach, describe, expect, it } from 'vitest'
import { useMeetingFolders } from '../apps/meetings/folders/store'
import { server } from '../test/mockServer'
import { renderApp } from '../test/renderApp'
import { MAC_RECIPES_HANDLER } from './recipes/macBridge'
import { useRecipes } from './recipes/store'

// Signing out forgets what this member's lists left in memory, so whoever signs in next on the
// same page never sees them, even when their own lists fail to load.

type Win = { webkit?: { messageHandlers?: Record<string, { postMessage(m: unknown): void }> } }

afterEach(() => {
  delete (window as Win).webkit
})

async function signOut() {
  renderApp('/settings')
  await userEvent.click(await screen.findByTestId('settings-sign-out'))
  cleanup()
}

const down = () => HttpResponse.json({ error: 'down' }, { status: 500 })

describe('signing out', () => {
  it('forgets the recipes and meeting folders', async () => {
    server.use(
      http.get('/api/meetings/folders', () =>
        HttpResponse.json([{ space: 'ada', name: 'Acme', count: 2 }]),
      ),
    )
    const recipes = renderHook(() => useRecipes())
    const folders = renderHook(() => useMeetingFolders())
    await waitFor(() => expect(recipes.result.current?.length).toBeGreaterThan(0))
    await waitFor(() => expect(folders.result.current.folders.length).toBeGreaterThan(0))
    recipes.unmount()
    folders.unmount()

    await signOut()

    // The next member's lists don't load: nothing from before shows.
    server.use(
      http.get('/api/recipes', down),
      http.get('/api/meetings/folders', down),
      http.get('/api/meetings/suggestions', down),
    )
    const next = renderHook(() => useRecipes())
    const nextFolders = renderHook(() => useMeetingFolders())
    expect(next.result.current ?? []).toHaveLength(0)
    expect(nextFolders.result.current.folders).toHaveLength(0)
    expect(nextFolders.result.current.suggestions).toHaveLength(0)
    await new Promise((r) => setTimeout(r, 300))
    expect(next.result.current ?? []).toHaveLength(0)
    expect(nextFolders.result.current.folders).toHaveLength(0)
  })

  it('empties the Mac app’s Recipes menus', async () => {
    const posted: unknown[] = []
    ;(window as Win).webkit = {
      messageHandlers: { [MAC_RECIPES_HANDLER]: { postMessage: (m) => posted.push(m) } },
    }
    await signOut()
    expect(posted.at(-1)).toEqual({ recipes: [] })
  })

  it('drops a load that was still on its way when they signed out', async () => {
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    server.use(
      http.get('/api/recipes', async () => {
        await held
        return HttpResponse.json({
          recipes: [
            { id: 'old', name: 'Old', prompt: '', meeting: false, fill: false, source: 'mine' },
          ],
        })
      }),
      http.get('/api/meetings/folders', async () => {
        await held
        return HttpResponse.json([{ space: 'ada', name: 'Acme', count: 2 }])
      }),
    )
    const recipes = renderHook(() => useRecipes())
    const folders = renderHook(() => useMeetingFolders())
    recipes.unmount()
    folders.unmount()
    await signOut()
    release()
    await new Promise((r) => setTimeout(r, 300))
    const next = renderHook(() => useRecipes())
    const nextFolders = renderHook(() => useMeetingFolders())
    // The next member's own loads go to the same held handlers, now answering "Old": wait for
    // nothing and look at the first paint, which must be empty.
    expect(next.result.current ?? []).toHaveLength(0)
    expect(nextFolders.result.current.folders).toHaveLength(0)
  })
})
