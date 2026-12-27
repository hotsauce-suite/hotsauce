import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import { useState } from 'react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import type { Health } from '../api/types'
import { noteChatRoomsRead, resetChatRoomsRead } from '../lib/chatReading'
import { SessionProvider, useSession } from '../state/session'
import { server } from '../test/mockServer'
import { renderWithSession } from '../test/renderWithSession'
import CommandK from './CommandK'

function renderPalette() {
  const onOpenChange = vi.fn()
  const view = renderWithSession(<CommandK open onOpenChange={onOpenChange} />)
  return { ...view, onOpenChange }
}

const resultPaths = () => screen.getAllByTestId('search-result').map((el) => el.dataset.path)

describe('CommandK', () => {
  it('lists title matches before full-text matches', async () => {
    renderPalette()
    await userEvent.type(screen.getByTestId('cmdk-input'), 'plan')
    await waitFor(() => expect(screen.getByText('In the text')).toBeInTheDocument())

    const titles = screen.getByRole('group', { name: 'Titles' })
    const text = screen.getByRole('group', { name: 'In the text' })
    expect(
      within(titles)
        .getAllByTestId('search-result')
        .map((el) => el.dataset.path),
    ).toEqual(['docs/plans/q4-plan.md', 'docs/plans/hiring.md'])
    expect(within(text).getAllByTestId('search-result').length).toBeGreaterThan(0)
    // Document order: every title result comes before every text result.
    const paths = resultPaths()
    expect(paths.slice(0, 2)).toEqual(['docs/plans/q4-plan.md', 'docs/plans/hiring.md'])
    expect(paths).toContain('docs/welcome.md')
  })

  it('shows a snippet for full-text results', async () => {
    renderPalette()
    await userEvent.type(screen.getByTestId('cmdk-input'), 'standup')
    const text = await screen.findByRole('group', { name: 'In the text' })
    const result = within(text).getByTestId('search-result')
    expect(result).toHaveTextContent('Standup is at 9:30')
    // The snippet's \u0002…\u0003 hit markers render as <mark>, not as raw characters.
    expect(within(result).getByText('Standup', { selector: 'mark' })).toBeInTheDocument()
    expect(result.textContent).not.toContain('\u0002')
    expect(result.textContent).not.toContain('\u0003')
  })

  it('Enter opens the selected result and closes the palette', async () => {
    const { router, onOpenChange } = renderPalette()
    await userEvent.type(screen.getByTestId('cmdk-input'), 'hiring')
    await waitFor(() => expect(resultPaths()[0]).toBe('docs/plans/hiring.md'))
    await userEvent.keyboard('{Enter}')
    expect(router.state.location.pathname).toBe('/docs/team/docs/plans/hiring.md')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('shows chat matches in their own group and opens one in the chat', async () => {
    server.use(
      http.get('*/api/chat/search', () =>
        HttpResponse.json([
          {
            room: 'General',
            id: '42',
            author: 'Rajiv Patel',
            createdAt: '2026-11-12T15:04:00.000Z',
            snippet: 'The \u0002freezer\u0003 alarm went off',
            url: 'https://chat.example.test/rooms/general/@42',
          },
        ]),
      ),
    )
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const { onOpenChange } = renderPalette()
    await userEvent.type(screen.getByTestId('cmdk-input'), 'freezer')
    const group = await screen.findByRole('group', { name: 'In chat' })
    const hit = within(group).getByTestId('chat-result')
    expect(hit).toHaveTextContent('Rajiv Patel')
    expect(hit).toHaveTextContent('General')
    expect(within(hit).getByText('freezer', { selector: 'mark' })).toBeInTheDocument()
    await userEvent.click(hit)
    expect(open).toHaveBeenCalledWith(
      'https://chat.example.test/rooms/general/@42',
      '_blank',
      'noopener,noreferrer',
    )
    expect(onOpenChange).toHaveBeenCalledWith(false)
    open.mockRestore()
  })

  it('says so when nothing matches', async () => {
    renderPalette()
    await userEvent.type(screen.getByTestId('cmdk-input'), 'zebracorn')
    expect(await screen.findByText('Nothing matches “zebracorn”.')).toBeInTheDocument()
  })

  it('opens a meeting note, or the note of a matching transcript, on its meeting page', async () => {
    const note = 'meetings/2026/11/2026-11-08-acme-kickoff.md'
    server.use(
      http.get('/api/search', () =>
        HttpResponse.json([
          {
            space: 'ada',
            path: note.replace(/\.md$/, '.transcript.md'),
            title: 'Acme kickoff: transcript',
            snippet: 'we agreed on \u0002pricing\u0003',
            score: 2,
          },
          { space: 'ada', path: note, title: 'Acme kickoff', snippet: '', score: 1 },
        ]),
      ),
    )
    const { router } = renderPalette()
    await userEvent.type(screen.getByTestId('cmdk-input'), 'pricing')
    const text = await screen.findByRole('group', { name: 'In the text' })
    const [transcript] = within(text).getAllByTestId('search-result')
    expect(transcript).toHaveTextContent('Transcript ·')
    await userEvent.keyboard('{Enter}')
    expect(router.state.location.pathname).toBe(`/meetings/ada/${note}`)
  })
})

describe('CommandK requests', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  /** Shows once the session has its spaces, so a search is never sent for none. */
  function Ready() {
    const session = useSession()
    return session.spaces.length > 0 ? <span data-testid="session-ready" /> : null
  }

  /** The palette as the app shell holds it: Esc or a click outside closes it, keeping the words. */
  let setOpen: (open: boolean) => void = () => {}
  function Palette() {
    const [open, set] = useState(true)
    setOpen = set
    return <CommandK open={open} onOpenChange={set} />
  }

  async function renderWithChat(chatSearch: boolean | undefined) {
    const health: Health = {
      ok: true,
      authMode: 'dev',
      features: {
        ai: true,
        transcription: true,
        ...(chatSearch === undefined ? {} : { chatSearch }),
      },
    }
    const search = vi.spyOn(api, 'search').mockResolvedValue([])
    const chat = vi.spyOn(api, 'chatSearch').mockResolvedValue([])
    const router = createMemoryRouter(
      [
        {
          id: 'root',
          path: '/',
          loader: () => health,
          element: (
            <SessionProvider>
              <Ready />
              <Palette />
            </SessionProvider>
          ),
        },
      ],
      { initialEntries: ['/'] },
    )
    render(<RouterProvider router={router} />)
    await screen.findByTestId('session-ready')
    vi.useFakeTimers()
    const input = screen.getByTestId('cmdk-input') as HTMLInputElement
    /** Types one key every 120 ms, a quick typist's pace. */
    const type = async (text: string) => {
      for (const ch of text) {
        fireEvent.change(input, { target: { value: input.value + ch } })
        await act(async () => {
          vi.advanceTimersByTime(120)
        })
      }
    }
    const pause = async () => {
      await act(async () => {
        vi.advanceTimersByTime(1_000)
      })
    }
    return { input, type, pause, search, chat }
  }

  it('searches once per pause, not once per key, and skips chat when no room is read', async () => {
    const { type, pause, search, chat } = await renderWithChat(false)
    await type('hello doc')
    await pause()
    expect(search).toHaveBeenCalledTimes(1)
    expect(search).toHaveBeenCalledWith('hello doc', expect.any(Array))
    expect(chat).not.toHaveBeenCalled()
  })

  it('searches chat once too when a room is read', async () => {
    const { type, pause, search, chat } = await renderWithChat(true)
    await type('hello doc')
    await pause()
    expect(search).toHaveBeenCalledTimes(1)
    expect(chat).toHaveBeenCalledTimes(1)
    expect(chat).toHaveBeenCalledWith('hello doc')
  })

  it('searches chat once a room is switched on in Settings, without a reload', async () => {
    const { type, pause, chat } = await renderWithChat(false)
    noteChatRoomsRead(true)
    await type('hello')
    await pause()
    expect(chat).toHaveBeenCalledTimes(1)
    resetChatRoomsRead()
  })

  it('stops searching chat once the last read room is switched off in Settings', async () => {
    const { type, pause, chat } = await renderWithChat(true)
    noteChatRoomsRead(false)
    await type('hello')
    await pause()
    expect(chat).not.toHaveBeenCalled()
    resetChatRoomsRead()
  })

  it('still searches chat when the server does not say (an older server)', async () => {
    const { type, pause, chat } = await renderWithChat(undefined)
    await type('hello')
    await pause()
    expect(chat).toHaveBeenCalledTimes(1)
  })

  it('sends nothing when only spaces around the words change', async () => {
    const { input, type, pause, search, chat } = await renderWithChat(true)
    await type('hello')
    await pause()
    expect(search).toHaveBeenCalledTimes(1)
    await type(' ')
    await pause()
    fireEvent.change(input, { target: { value: '  hello  ' } })
    await pause()
    expect(search).toHaveBeenCalledTimes(1)
    expect(chat).toHaveBeenCalledTimes(1)
  })

  it('sends nothing when the words come back to the last ones searched', async () => {
    const { input, type, pause, search } = await renderWithChat(false)
    await type('hello')
    await pause()
    // Backspace and retype within the pause: the answer on screen is still for "hello".
    fireEvent.change(input, { target: { value: 'hell' } })
    await type('o')
    await pause()
    expect(search).toHaveBeenCalledTimes(1)
    await type('!')
    await pause()
    expect(search).toHaveBeenCalledTimes(2)
  })

  it('closing while a search is out still shows an answer when opened again', async () => {
    const { type, pause, search } = await renderWithChat(false)
    const hits = [
      { space: 'team', path: 'docs/hello.md', title: 'Notes', snippet: 'hello doc', score: 1 },
    ]
    search.mockResolvedValue(hits)
    let answer: (found: typeof hits) => void = () => {}
    search.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    await type('hello doc')
    await pause()
    expect(search).toHaveBeenCalledTimes(1)
    // Esc before the answer: the words stay in the box.
    act(() => setOpen(false))
    await act(async () => answer(hits))
    act(() => setOpen(true))
    await pause()
    vi.useRealTimers()
    expect(await screen.findByRole('group', { name: 'In the text' })).toBeInTheDocument()
    expect(search).toHaveBeenCalledTimes(2)
  })
})
