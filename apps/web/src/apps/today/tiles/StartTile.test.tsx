import {
  defaultTodayLayout,
  offerGettingStarted,
  type TodayLayout,
  updateTile,
} from '@hotsauce/format'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { dictationApi } from '../../../api/dictation'
import { TOUCH_QUERY } from '../../../hooks/useMediaQuery'
import { IPHONE, pretend } from '../../../test/devices'
import { server } from '../../../test/mockServer'
import { renderApp } from '../../../test/renderApp'
import { OrgStartHereSection } from '../StartHereSettings'

// The Getting started tile (docs/PLAN-getting-started.md, T1–T6).

// The Chrome extension step (docs/PLAN-extension-setup.md, R10). jsdom isn't Chrome, so the step
// stays out unless a test says this browser can run the extension.
const chrome = vi.hoisted(() => ({ runs: false, version: null as string | null }))
vi.mock('../../meetings/extensionRelease', async (importActual) => ({
  ...(await importActual<typeof import('../../meetings/extensionRelease')>()),
  canRunExtension: () => chrome.runs,
}))
vi.mock('../../meetings/audio/extension', async (importActual) => ({
  ...(await importActual<typeof import('../../meetings/audio/extension')>()),
  extensionVersion: async () => chrome.version,
}))

const step = (id: string) =>
  screen.getAllByTestId('today-start-step').find((el) => el.dataset.step === id) as
    | HTMLElement
    | undefined

/** Every layout the page saves, in order. */
function watchSaves(): TodayLayout[] {
  const saves: TodayLayout[] = []
  server.events.on('request:start', ({ request }) => {
    if (request.method === 'PUT' && new URL(request.url).pathname === '/api/today/layout')
      void request
        .clone()
        .json()
        .then((body: { layout: TodayLayout }) => saves.push(body.layout))
  })
  return saves
}

const kinds = (layout: TodayLayout) => layout.columns.flat().map((t) => t.kind)

const noCalendar = () =>
  server.use(
    http.get('/api/calendar/upcoming', () =>
      HttpResponse.json(
        { error: { code: 'forbidden', message: 'Google Calendar is not connected.' } },
        { status: 403 },
      ),
    ),
  )

afterEach(() => {
  chrome.runs = false
  chrome.version = null
  server.events.removeAllListeners()
  vi.restoreAllMocks()
})

describe('Getting started on Today', () => {
  it('T1: is the first tile for a new member, with steps ticked from what is really so', async () => {
    renderApp('/today')
    const tile = await screen.findByTestId('today-start')
    expect(screen.getByTestId('today-column-0').firstElementChild?.contains(tile)).toBe(true)
    // The sample calendar is connected; no Mac yet; Docs not opened from here.
    await waitFor(() => expect(step('mac')?.dataset.done).toBe('false'))
    expect(step('calendar')?.dataset.done).toBe('true')
    expect(step('docs')?.dataset.done).toBe('false')
    expect(screen.getByTestId('today-start-count')).toHaveTextContent('1 of 3')
    expect(await within(tile).findByTestId('today-start-mac')).toHaveAttribute(
      'href',
      '/settings/apps#mac-app',
    )
    // A done step offers nothing more to do.
    expect(within(tile).queryByTestId('today-start-calendar')).toBeNull()
  })

  it('T1/T6: with no calendar, the step and the Meetings tile both lead to Connections', async () => {
    noCalendar()
    renderApp('/today')
    await screen.findByTestId('today-start')
    expect(step('calendar')?.dataset.done).toBe('false')
    expect(screen.getByTestId('today-start-calendar')).toHaveAttribute(
      'href',
      '/settings/connections#calendars',
    )
    const connect = screen.getByTestId('today-calendar-connect')
    expect(within(connect).getByRole('link', { name: 'Connect calendar' })).toHaveAttribute(
      'href',
      '/settings/connections#calendars',
    )
    // The server's own sentence, which says how, stays in view under it.
    expect(within(connect).getByTestId('today-calendar-error')).toHaveTextContent(
      'Google Calendar is not connected.',
    )
  })

  it('T1: a calendar that fails to load is neither ticked nor offered, and never finishes the tile', async () => {
    await dictationApi.connect('My Mac')
    const done = updateTile(offerGettingStarted(defaultTodayLayout()), {
      id: 'start',
      kind: 'start',
      openedDocs: true,
    })
    server.use(
      http.get('/api/today/layout', () => HttpResponse.json({ layout: done, saved: true })),
      http.get('/api/calendar/upcoming', () =>
        HttpResponse.json(
          { error: { code: 'upstream', message: 'Your calendar didn’t load right now.' } },
          { status: 502 },
        ),
      ),
    )
    const saves = watchSaves()
    renderApp('/today')
    await screen.findByTestId('today-start')
    await waitFor(() => expect(step('mac')?.dataset.done).toBe('true'))
    expect(step('calendar')?.dataset.done).toBe('false')
    expect(screen.queryByTestId('today-start-calendar')).toBeNull()
    expect(screen.queryByTestId('today-start-finished')).toBeNull()
    await new Promise((r) => setTimeout(r, 50))
    expect(saves).toHaveLength(0)
  })

  it('T1: an older server that does not say `connected` counts its calendar error as not connected', async () => {
    server.use(
      http.get('/api/today', () =>
        HttpResponse.json({
          date: '2026-11-16',
          meetings: { events: [], error: 'Google Calendar is not connected.' },
          tasks: [],
          actionItems: [],
          notes: [],
          docs: [],
          briefcast: null,
        }),
      ),
    )
    renderApp('/today')
    await screen.findByTestId('today-start')
    expect(step('calendar')?.dataset.done).toBe('false')
    expect(screen.getByTestId('today-start-calendar')).toBeInTheDocument()
  })

  it('T1: a connected Mac ticks the Mac step', async () => {
    await dictationApi.connect('My Mac')
    renderApp('/today')
    await screen.findByTestId('today-start')
    await waitFor(() => expect(step('mac')?.dataset.done).toBe('true'))
    expect(screen.getByTestId('today-start-count')).toHaveTextContent('2 of 3')
  })

  it('T1: inside the Mac app the Mac step is already done', async () => {
    ;(window as { webkit?: unknown }).webkit = {
      messageHandlers: { hearthSignIn: { postMessage: () => {} } },
    }
    try {
      renderApp('/today')
      await screen.findByTestId('today-start')
      expect(step('mac')?.dataset.done).toBe('true')
    } finally {
      delete (window as { webkit?: unknown }).webkit
    }
  })

  it('R10: in Chrome on a computer it offers the Chrome extension, ticked once it answers', async () => {
    chrome.runs = true
    renderApp('/today')
    const tile = await screen.findByTestId('today-start')
    await waitFor(() => expect(step('extension')?.dataset.done).toBe('false'))
    // data-done reads "false" while the extension's answer is still out too; the link shows once
    // it has answered "not installed".
    expect(await within(tile).findByTestId('today-start-extension')).toHaveAttribute(
      'href',
      '/meetings/extension',
    )
    cleanup()
    chrome.version = '0.8.0'
    renderApp('/today')
    await screen.findByTestId('today-start')
    await waitFor(() => expect(step('extension')?.dataset.done).toBe('true'))
  })

  it('R10: elsewhere there is no Chrome extension step', async () => {
    renderApp('/today')
    await screen.findByTestId('today-start')
    await waitFor(() => expect(step('mac')).toBeDefined())
    expect(step('extension')).toBeUndefined()
  })

  it('T1: a server with no Mac build has two steps', async () => {
    server.use(http.head('/downloads/Hotsauce.dmg', () => new HttpResponse(null, { status: 404 })))
    renderApp('/today')
    await screen.findByTestId('today-start')
    await waitFor(() => expect(step('mac')).toBeUndefined())
    expect(screen.getByTestId('today-start-count')).toHaveTextContent('1 of 2')
  })

  it('T1: on a phone the second step is the Home Screen', async () => {
    pretend({ ua: IPHONE, touch: 5, queries: [TOUCH_QUERY] })
    renderApp('/today')
    await screen.findByTestId('today-start')
    expect(step('mac')).toBeUndefined()
    expect(step('home')?.dataset.done).toBe('false')
    expect(screen.getByTestId('today-start-home')).toHaveAttribute('href', '/settings/apps')
  })

  it('T2: Open Docs records the step and opens Docs', async () => {
    const saves = watchSaves()
    const { router } = renderApp('/today')
    await userEvent.click(await screen.findByTestId('today-start-docs'))
    await waitFor(() => expect(router.state.location.pathname.startsWith('/docs')).toBe(true))
    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0]?.columns[0][0]).toEqual({ id: 'start', kind: 'start', openedDocs: true })
  })

  it('T2/T4: when Open Docs is the last step, the tile is kept for the next time Today opens', async () => {
    await dictationApi.connect('My Mac')
    const saves = watchSaves()
    const { router } = renderApp('/today')
    await screen.findByTestId('today-start')
    await waitFor(() => expect(step('mac')?.dataset.done).toBe('true'))
    await userEvent.click(screen.getByTestId('today-start-docs'))
    await waitFor(() => expect(router.state.location.pathname.startsWith('/docs')).toBe(true))
    await waitFor(() => expect(saves).toHaveLength(1))
    await new Promise((r) => setTimeout(r, 50))
    // Saved with the step ticked, not saved away: "You're set" is still to be seen.
    expect(saves).toHaveLength(1)
    expect(saves[0]?.columns[0][0]).toEqual({ id: 'start', kind: 'start', openedDocs: true })
  })

  it('T3/T5: Hide removes it at once and saves; the Mac app card takes over', async () => {
    const saves = watchSaves()
    renderApp('/today')
    await screen.findByTestId('today-start')
    expect(screen.queryByTestId('today-mac-app')).toBeNull()
    await userEvent.click(screen.getByTestId('today-start-hide'))
    expect(screen.queryByTestId('today-start')).toBeNull()
    await waitFor(() => expect(saves).toHaveLength(1))
    expect(kinds(saves[0] as TodayLayout)).not.toContain('start')
    expect(await screen.findByTestId('today-mac-app')).toBeInTheDocument()
  })

  it('T4: with every step done it says so, stays for this visit, and is saved away once', async () => {
    await dictationApi.connect('My Mac')
    const offered = offerGettingStarted(defaultTodayLayout())
    const done = updateTile(offered, { id: 'start', kind: 'start', openedDocs: true })
    server.use(
      http.get('/api/today/layout', () => HttpResponse.json({ layout: done, saved: true })),
    )
    const saves = watchSaves()
    renderApp('/today')
    expect(await screen.findByTestId('today-start-finished')).toHaveTextContent('You’re set')
    await waitFor(() => expect(saves).toHaveLength(1))
    expect(kinds(saves[0] as TodayLayout)).not.toContain('start')
    await new Promise((r) => setTimeout(r, 50))
    expect(saves).toHaveLength(1)
    expect(screen.getByTestId('today-start')).toBeInTheDocument()
  })

  it('T4: a later save in the same visit does not put the finished tile back', async () => {
    await dictationApi.connect('My Mac')
    const done = updateTile(offerGettingStarted(defaultTodayLayout()), {
      id: 'start',
      kind: 'start',
      openedDocs: true,
    })
    server.use(
      http.get('/api/today/layout', () => HttpResponse.json({ layout: done, saved: true })),
    )
    const saves = watchSaves()
    renderApp('/today')
    await screen.findByTestId('today-start-finished')
    await waitFor(() => expect(saves).toHaveLength(1))
    // Arrange Today: the tile isn't among what's being arranged, and Done saves without it.
    await userEvent.click(screen.getByTestId('today-edit'))
    expect(screen.getAllByTestId('today-edit-tile').map((el) => el.dataset.tileId)).not.toContain(
      'start',
    )
    await userEvent.click(screen.getByTestId('today-add-tile'))
    await userEvent.click(screen.getByTestId('today-add-starred'))
    await userEvent.click(screen.getByTestId('today-done'))
    await waitFor(() => expect(saves).toHaveLength(2))
    expect(kinds(saves[1] as TodayLayout)).toContain('starred')
    expect(kinds(saves[1] as TodayLayout)).not.toContain('start')
  })

  it('is one of the tiles Add tile offers once hidden', async () => {
    renderApp('/today')
    await userEvent.click(await screen.findByTestId('today-start-hide'))
    await userEvent.click(screen.getByTestId('today-edit'))
    await userEvent.click(screen.getByTestId('today-add-tile'))
    expect(screen.getByTestId('today-add-start')).toHaveTextContent('Getting started')
  })
})

describe('Getting started: the team’s start-here doc (H2, H3)', () => {
  it('H2: with a doc picked, the last step names it and opens it', async () => {
    server.use(
      http.get('/api/today/start-here', () =>
        HttpResponse.json({ doc: { path: 'guides/Start here.md', title: 'Welcome to the team' } }),
      ),
    )
    const saves = watchSaves()
    const { router } = renderApp('/today')
    await screen.findByTestId('today-start')
    await waitFor(() => expect(step('docs')).toHaveTextContent('Start with “Welcome to the team”.'))
    const open = screen.getByTestId('today-start-docs')
    expect(open).toHaveTextContent('Open it')
    await userEvent.click(open)
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/docs/team/guides/Start%20here.md'),
    )
    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0]?.columns[0][0]).toEqual({ id: 'start', kind: 'start', openedDocs: true })
  })

  it('H2: until it is known which doc, the step offers no button', async () => {
    let answer: (() => void) | undefined
    const asked = new Promise<void>((resolve) => {
      answer = resolve
    })
    server.use(
      http.get('/api/today/start-here', async () => {
        await asked
        return HttpResponse.json({ doc: { path: 'guides/Start here.md', title: 'Welcome' } })
      }),
    )
    renderApp('/today')
    await screen.findByTestId('today-start')
    await waitFor(() => expect(step('mac')?.dataset.done).toBe('false'))
    expect(screen.queryByTestId('today-start-docs')).toBeNull()
    expect(step('docs')?.dataset.done).toBe('false')
    answer?.()
    expect(await screen.findByTestId('today-start-docs')).toHaveTextContent('Open it')
  })

  it('H2: with none picked, the step opens Docs', async () => {
    renderApp('/today')
    expect(await screen.findByTestId('today-start-docs')).toHaveTextContent('Open Docs')
  })

  it('H2: when asking fails, the step opens Docs', async () => {
    server.use(http.get('/api/today/start-here', () => new HttpResponse(null, { status: 500 })))
    renderApp('/today')
    expect(await screen.findByTestId('today-start-docs')).toHaveTextContent('Open Docs')
    expect(step('docs')).toHaveTextContent('Shared docs, grouped by space.')
  })

  it('H3: an admin picks the doc on Settings → Workspace by pasting its address, and removes it', async () => {
    render(
      <MemoryRouter>
        <OrgStartHereSection />
      </MemoryRouter>,
    )
    const section = await screen.findByTestId('org-start-here')
    await waitFor(() =>
      expect(screen.getByTestId('org-start-here-now')).toHaveTextContent('No doc picked'),
    )
    const field = within(section).getByTestId('org-start-here-link')
    // Not a doc: the server's sentence shows and nothing is picked.
    await userEvent.click(field)
    await userEvent.paste('https://example.test/tasks')
    await userEvent.click(screen.getByTestId('org-start-here-save'))
    expect(await within(section).findByRole('alert')).toHaveTextContent(
      'That isn’t a doc in the Team space',
    )
    await userEvent.clear(field)
    await userEvent.paste('https://example.test/docs/team/guides/Start%20here.md')
    await userEvent.click(screen.getByTestId('org-start-here-save'))
    await waitFor(() =>
      expect(screen.getByTestId('org-start-here-now')).toHaveTextContent(
        'New teammates start with Start here.',
      ),
    )
    expect(within(section).getByRole('link', { name: 'Start here' })).toHaveAttribute(
      'href',
      '/docs/team/guides/Start%20here.md',
    )
    await userEvent.click(screen.getByTestId('org-start-here-clear'))
    await waitFor(() =>
      expect(screen.getByTestId('org-start-here-now')).toHaveTextContent('No doc picked'),
    )
  })
})

describe('Getting started: replay from Settings (R1, R2)', () => {
  it('R1: the help strip under the Settings menu links to it', async () => {
    renderApp('/settings')
    expect(await screen.findByTestId('settings-getting-started')).toHaveAttribute(
      'href',
      '/today?start=1',
    )
  })

  it('R2: /today?start=1 puts a fresh tile back at the top, saves it, and cleans the address', async () => {
    server.use(
      http.get('/api/today/layout', () =>
        HttpResponse.json({
          layout: { ...defaultTodayLayout(), gettingStarted: 'dismissed' },
          saved: true,
        }),
      ),
    )
    const saves = watchSaves()
    const { router } = renderApp('/today?start=1')
    const tile = await screen.findByTestId('today-start')
    expect(screen.getByTestId('today-column-0').firstElementChild?.contains(tile)).toBe(true)
    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0]?.columns[0][0]).toEqual({ id: 'start', kind: 'start' })
    await waitFor(() => expect(router.state.location.search).toBe(''))
  })

  it('R2: a change made while the replay is still saving isn’t undone when that save answers', async () => {
    let release: (() => void) | undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let puts = 0
    server.use(
      http.get('/api/today/layout', () =>
        HttpResponse.json({
          layout: { ...defaultTodayLayout(), gettingStarted: 'dismissed' },
          saved: true,
        }),
      ),
      http.put('/api/today/layout', async ({ request }) => {
        const { layout } = (await request.json()) as { layout: TodayLayout }
        // The replay's save is slow to answer.
        if (++puts === 1) await held
        return HttpResponse.json({ layout, saved: true })
      }),
    )
    const saves = watchSaves()
    renderApp('/today?start=1')
    await userEvent.click(await screen.findByTestId('today-start-hide'))
    expect(screen.queryByTestId('today-start')).toBeNull()
    release?.()
    // Both saves go out, in order, and the tile stays hidden.
    await waitFor(() => expect(saves).toHaveLength(2))
    expect(kinds(saves[0] as TodayLayout)).toContain('start')
    expect(kinds(saves[1] as TodayLayout)).not.toContain('start')
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByTestId('today-start')).toBeNull()
  })

  it('R2: with the tile already showing, replay changes nothing', async () => {
    const saves = watchSaves()
    const { router } = renderApp('/today?start=1')
    await screen.findByTestId('today-start')
    await waitFor(() => expect(router.state.location.search).toBe(''))
    expect(saves).toHaveLength(0)
  })
})

describe('the music offer on Getting started (docs/PLAN-background-music.md M5)', () => {
  it('M5: Turn on starts the music and the line goes; the step count is unchanged', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    renderApp('/today')
    const tile = await screen.findByTestId('today-start')
    const offer = await within(tile).findByTestId('today-start-music')
    expect(offer).toHaveTextContent('Play calm music while you work?')
    await waitFor(() => expect(screen.getByTestId('today-start-count')).toHaveTextContent('1 of 3'))
    await userEvent.click(within(offer).getByTestId('today-start-music-on'))
    await waitFor(() => expect(within(tile).queryByTestId('today-start-music')).toBeNull())
    expect(JSON.parse(localStorage.getItem('hotsauce:music') ?? '{}')).toMatchObject({
      on: true,
      asked: true,
    })
    expect(screen.getByTestId('today-start-count')).toHaveTextContent('1 of 3')
  })

  it('M5: No thanks removes the line, plays nothing, and it stays gone', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    renderApp('/today')
    const offer = await screen.findByTestId('today-start-music')
    await userEvent.click(within(offer).getByTestId('today-start-music-no'))
    await waitFor(() => expect(screen.queryByTestId('today-start-music')).toBeNull())
    expect(play).not.toHaveBeenCalled()
    cleanup()
    renderApp('/today')
    await screen.findByTestId('today-start')
    expect(screen.queryByTestId('today-start-music')).toBeNull()
  })
})
