import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api as client } from '../../api/client'
import { meetingsApi } from '../../api/meetings'
import type { MeetingSummary } from '../../api/types'
import { mockApi, server } from '../../test/mockServer'
import { renderApp } from '../../test/renderApp'
import { AudioRing } from './audio/ring-buffer'
import { beginLive, currentLive, notesDraftKey } from './live/controller'

afterEach(async () => {
  await currentLive()?.dispose()
})

describe('Meetings home', () => {
  it('places saved meetings chronologically above Coming up, and Recent meetings below', async () => {
    renderApp('/meetings')
    expect(await screen.findByTestId('meetings-home')).toBeInTheDocument()

    const events = await screen.findAllByTestId('calendar-event')
    expect(events.map((e) => e.dataset.eventId)).toEqual(['evt-acme-sync', 'evt-weekly-planning'])
    const acme = events[0] as HTMLElement
    expect(within(acme).getByText('In 1 min')).toBeInTheDocument()
    expect(within(acme).getByTestId('take-notes')).toHaveAttribute(
      'href',
      '/meetings/start?event=evt-acme-sync',
    )
    expect(screen.getByTestId('new-meeting')).toHaveAttribute('href', '/meetings/start')
    // Reminders are switched on in Settings now, with task reminders (PLAN-install-and-settings N4).
    expect(screen.getByTestId('meeting-reminders-link')).toHaveAttribute(
      'href',
      '/settings#notifications',
    )

    const list = screen.getByTestId('meeting-list')
    await waitFor(() => expect(within(list).getAllByTestId('meeting-item')).toHaveLength(3))
    const titles = within(list)
      .getAllByTestId('meeting-item')
      .map((el) => el.querySelector('.font-medium')?.textContent)
    // Chronological (oldest -> newest) so the most recent note sits right above Coming up.
    expect(titles).toEqual(['Pilot debrief', 'Acme kickoff', 'Priya 1:1'])
    expect(within(list).getByText('Yesterday')).toBeInTheDocument()
    const latest = within(list).getAllByTestId('meeting-item')[2] as HTMLElement
    expect(latest.dataset.path).toMatch(/^meetings\/\d{4}\/\d{2}\/\d{4}-\d{2}-\d{2}-priya-1-1\.md$/)
    expect(latest).toHaveAttribute('href', `/meetings/ada/${latest.dataset.path}`)

    // Past saved notes sit before Coming up; calendar coverage sits after Coming up.
    expect(list.compareDocumentPosition(acme) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
    const coverage = await screen.findByTestId('coverage')
    expect(acme.compareDocumentPosition(coverage) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
  })

  it('filters the list by company through the API', async () => {
    renderApp('/meetings')
    const list = await screen.findByTestId('meeting-list')
    await waitFor(() => expect(within(list).getAllByTestId('meeting-item')).toHaveLength(3))
    await userEvent.selectOptions(screen.getByLabelText('Company'), 'acme.com')
    await waitFor(() => expect(within(list).getAllByTestId('meeting-item')).toHaveLength(1))
    expect(within(list).getByText('Acme kickoff')).toBeInTheDocument()
  })

  it('a search looks past the filters, and the filter is back when the search is cleared', {
    timeout: 15_000,
  }, async () => {
    renderApp('/meetings')
    const list = await screen.findByTestId('meeting-list')
    await waitFor(() => expect(within(list).getAllByTestId('meeting-item')).toHaveLength(3))
    await userEvent.selectOptions(screen.getByLabelText('Company'), 'acme.com')
    await waitFor(() => expect(within(list).getAllByTestId('meeting-item')).toHaveLength(1))

    // Priya 1:1 is outside the Company filter; the filters are out of sight while searching.
    await userEvent.type(screen.getByTestId('meetings-search'), 'priya')
    await waitFor(() => {
      const found = within(screen.getByTestId('meeting-list')).getAllByTestId('meeting-item')
      // By name and by who was there, so more than one; the one the filter hid is among them.
      expect(found.map((el) => el.querySelector('.font-medium')?.textContent)).toContain(
        'Priya 1:1',
      )
    })
    expect(screen.queryByLabelText('Company')).toBeNull()

    await userEvent.clear(screen.getByTestId('meetings-search'))
    expect(await screen.findByLabelText('Company')).toHaveValue('acme.com')
    await waitFor(() => {
      const kept = within(screen.getByTestId('meeting-list')).getAllByTestId('meeting-item')
      expect(kept).toHaveLength(1)
      expect(kept[0]).toHaveTextContent('Acme kickoff')
    })
  })
})

function makeManyMeetings(count: number): MeetingSummary[] {
  const base = Date.UTC(2026, 11, 16, 16, 0, 0)
  // Server returns newest first: Meeting 25 down to Meeting 1.
  return Array.from({ length: count }, (_, idx) => {
    const num = count - idx
    const date = new Date(base - idx * 3_600_000).toISOString()
    return {
      space: 'ada',
      path: `meetings/2026/12/meeting-${num}.md`,
      title: `Meeting ${num}`,
      date,
      duration_min: 30,
      attendees: ['Dana Lee <dana@acme.com>'],
      companies: num === 1 ? ['oldco.com'] : ['acme.com'],
      template: null,
      hasTranscript: false,
      folder: null,
    }
  })
}

describe('scroll-up past meetings timeline', () => {
  it('loads 20 most recent saved notes chronologically, then loads older chunks on click without jumping', async () => {
    const many = makeManyMeetings(25)
    server.use(http.get('/api/meetings', () => HttpResponse.json(many)))

    renderApp('/meetings')
    const list = await screen.findByTestId('meeting-list')
    await waitFor(() => expect(within(list).getAllByTestId('meeting-item')).toHaveLength(20))

    const initialTitles = within(list)
      .getAllByTestId('meeting-item')
      .map((el) => el.querySelector('.font-medium')?.textContent)
    // Chronological: oldest of the 20 chunk (Meeting 6) at top, newest (Meeting 25) closest to Coming up.
    expect(initialTitles[0]).toBe('Meeting 6')
    expect(initialTitles[19]).toBe('Meeting 25')

    const loadOlder = screen.getByTestId('load-older-meetings')
    expect(loadOlder).toHaveTextContent('Load older meetings (5 more)')

    // ScrollHeight scales directly with rendered meeting rows (20 * 80 = 1600 -> 25 * 80 = 2000).
    const scroller = screen.getByTestId('meetings-scroll')
    Object.defineProperty(scroller, 'scrollHeight', {
      configurable: true,
      get: () => within(list).queryAllByTestId('meeting-item').length * 80,
    })
    scroller.scrollTop = 100
    await userEvent.click(loadOlder)

    await waitFor(() => expect(within(list).getAllByTestId('meeting-item')).toHaveLength(25))
    expect(screen.queryByTestId('load-older-meetings')).toBeNull()
    const allTitles = within(list)
      .getAllByTestId('meeting-item')
      .map((el) => el.querySelector('.font-medium')?.textContent)
    expect(allTitles[0]).toBe('Meeting 1')
    expect(allTitles[24]).toBe('Meeting 25')
    // Scroll compensation: prevScrollTop (100) + delta (400) = 500.
    expect(scroller.scrollTop).toBe(500)
  })

  it('searches across all history beyond the initial 20-item chunk, newest first', async () => {
    const many = makeManyMeetings(25)
    server.use(http.get('/api/meetings', () => HttpResponse.json(many)))

    renderApp('/meetings')
    const list = await screen.findByTestId('meeting-list')
    await waitFor(() => expect(within(list).getAllByTestId('meeting-item')).toHaveLength(20))

    // Meeting 1 is outside the initial 20-item window, but search finds it right away.
    await userEvent.type(screen.getByTestId('meetings-search'), 'Meeting 1')
    await waitFor(() => {
      const titles = within(screen.getByTestId('meeting-list'))
        .getAllByTestId('meeting-item')
        .map((el) => el.querySelector('.font-medium')?.textContent)
      expect(titles).toContain('Meeting 1')
      // Newest first when searching: Meeting 19 comes before Meeting 1.
      expect(titles.indexOf('Meeting 19')).toBeLessThan(titles.indexOf('Meeting 1'))
    })
  })

  it('anchors to Today on initial load and shows Today jump button when scrolled up', async () => {
    let releaseMeetings!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseMeetings = resolve
    })
    const many = makeManyMeetings(3)
    server.use(
      http.get('/api/meetings', async () => {
        await gate
        return HttpResponse.json(many)
      }),
    )

    renderApp('/meetings')
    const scroller = await screen.findByTestId('meetings-scroll')
    const anchor = await screen.findByTestId('meetings-today-anchor')

    vi.spyOn(scroller, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(0, 100, 768, 600),
    )
    vi.spyOn(anchor, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(0, 900 - scroller.scrollTop, 768, 300),
    )

    releaseMeetings()
    await waitFor(() => expect(screen.getAllByTestId('meeting-item')).toHaveLength(3))
    // Anchor aligns near top of scroll container (900 - 100 - 16 = 784).
    await waitFor(() => expect(scroller.scrollTop).toBe(784))
    expect(screen.queryByTestId('jump-to-today')).toBeNull()

    // User scrolls up to top of past meetings -> anchor is now at y=900 (below viewport bottom 700).
    scroller.scrollTop = 0
    fireEvent.scroll(scroller)
    const jump = await screen.findByTestId('jump-to-today')
    expect(jump).toHaveTextContent('Today')

    // Clicking Today scrolls right back to the anchor and hides the jump button.
    await userEvent.click(jump)
    expect(scroller.scrollTop).toBe(784)
    fireEvent.scroll(scroller)
    await waitFor(() => expect(screen.queryByTestId('jump-to-today')).toBeNull())
  })

  it('does not yank scroll position if the user scrolls manually before meetings finish loading', async () => {
    let releaseMeetings!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseMeetings = resolve
    })
    const many = makeManyMeetings(3)
    server.use(
      http.get('/api/meetings', async () => {
        await gate
        return HttpResponse.json(many)
      }),
    )

    renderApp('/meetings')
    const scroller = await screen.findByTestId('meetings-scroll')
    const anchor = await screen.findByTestId('meetings-today-anchor')
    vi.spyOn(scroller, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(0, 100, 768, 600),
    )
    vi.spyOn(anchor, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(0, 900 - scroller.scrollTop, 768, 300),
    )

    // User interacts/scrolls manually while loading is still in flight.
    scroller.scrollTop = 42
    fireEvent.wheel(scroller)
    fireEvent.scroll(scroller)

    releaseMeetings()
    await waitFor(() => expect(screen.getAllByTestId('meeting-item')).toHaveLength(3))
    // Manual scroll position is respected rather than yanked to 784.
    expect(scroller.scrollTop).toBe(42)
  })

  it('stays at the top when there are no saved meetings so the empty state is visible', async () => {
    server.use(http.get('/api/meetings', () => HttpResponse.json([])))
    renderApp('/meetings')
    const scroller = await screen.findByTestId('meetings-scroll')
    expect(await screen.findByTestId('meetings-empty')).toBeInTheDocument()
    expect(scroller.scrollTop).toBe(0)
    expect(screen.queryByTestId('jump-to-today')).toBeNull()
  })

  it('stays at the top when meetings fail to load so the error banner is visible above Coming up', async () => {
    server.use(http.get('/api/meetings', () => HttpResponse.error()))
    renderApp('/meetings')
    const scroller = await screen.findByTestId('meetings-scroll')
    const errorBanner = await screen.findByText(/Couldn’t load/)
    expect(errorBanner).toBeInTheDocument()
    expect(scroller.scrollTop).toBe(0)
    // Error banner stays above Coming up (never hidden below a busy calendar).
    const comingUp = await screen.findByRole('heading', { name: 'Coming up' })
    expect(errorBanner.compareDocumentPosition(comingUp) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
    const section = errorBanner.closest('section')
    expect(section?.className).not.toContain('order-2')
  })

  it('re-anchors to Today after searching and clearing even when browser scroll events fire async', async () => {
    let releaseMeetings!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseMeetings = resolve
    })
    const many = makeManyMeetings(3)
    server.use(
      http.get('/api/meetings', async () => {
        await gate
        return HttpResponse.json(many)
      }),
    )

    const rectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this.dataset?.testid === 'meetings-scroll') return new DOMRect(0, 100, 768, 600)
        if (this.dataset?.testid === 'meetings-today-anchor') {
          const scroller = document.querySelector('[data-testid="meetings-scroll"]')
          return new DOMRect(0, 900 - (scroller?.scrollTop ?? 0), 768, 300)
        }
        return new DOMRect()
      })
    try {
      renderApp('/meetings')
      const scroller = await screen.findByTestId('meetings-scroll')

      releaseMeetings()
      await waitFor(() => expect(scroller.scrollTop).toBe(784))
      // Simulate real-browser async scroll event firing AFTER microtasks complete.
      await new Promise((r) => setTimeout(r, 0))
      fireEvent.scroll(scroller)

      // Enter search -> resets scrollTop to 0 and fires async scroll event.
      const search = screen.getByTestId('meetings-search')
      await userEvent.type(search, 'Meeting 3')
      await waitFor(() => expect(scroller.scrollTop).toBe(0))
      await new Promise((r) => setTimeout(r, 0))
      fireEvent.scroll(scroller)

      // Clear search -> must re-anchor back to Today (784), not stay stranded at 0.
      await userEvent.clear(search)
      await waitFor(() => expect(scroller.scrollTop).toBe(784))
    } finally {
      rectSpy.mockRestore()
    }
  })

  it('waits for unfiltered meetings to load before re-anchoring after clearing a filter', async () => {
    const many = makeManyMeetings(25)
    let holdUnfiltered = false
    const release: { fn?: () => void } = {}
    server.use(
      http.get('/api/meetings', async ({ request }) => {
        const company = new URL(request.url).searchParams.get('company')
        if (company) {
          return HttpResponse.json(many.filter((m) => m.companies.includes(company)))
        }
        if (holdUnfiltered) {
          await new Promise<void>((resolve) => {
            release.fn = resolve
          })
        }
        return HttpResponse.json(many)
      }),
    )

    const rectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this.dataset?.testid === 'meetings-scroll') return new DOMRect(0, 100, 768, 600)
        if (this.dataset?.testid === 'meetings-today-anchor') {
          const scroller = document.querySelector('[data-testid="meetings-scroll"]')
          const count = screen.queryAllByTestId('meeting-item').length
          return new DOMRect(0, 100 + count * 80 - (scroller?.scrollTop ?? 0), 768, 300)
        }
        return new DOMRect()
      })
    try {
      renderApp('/meetings')
      const scroller = await screen.findByTestId('meetings-scroll')

      await waitFor(() => expect(screen.getAllByTestId('meeting-item')).toHaveLength(20))
      // Filter down to 1 meeting ('oldco.com').
      await userEvent.selectOptions(screen.getByLabelText('Company'), 'oldco.com')
      await waitFor(() => expect(screen.getAllByTestId('meeting-item')).toHaveLength(1))
      expect(scroller.scrollTop).toBe(0)

      // Clear filter while the unfiltered fetch is held in flight: must NOT anchor early on stale 1 item.
      holdUnfiltered = true
      await userEvent.selectOptions(screen.getByLabelText('Company'), '')
      await waitFor(() => expect(release.fn).toBeDefined())
      expect(scroller.scrollTop).toBe(0)
      release.fn?.()

      // Once the 20 unfiltered items arrive, scrollTop anchors for all 20 items (100 + 1600 - 100 - 16 = 1584).
      await waitFor(() => expect(screen.getAllByTestId('meeting-item')).toHaveLength(20))
      await waitFor(() => expect(scroller.scrollTop).toBe(1584))
    } finally {
      rectSpy.mockRestore()
    }
  })

  it('renders Today jump button outside ListBar and shows ↑ Today when scrolled below Coming up', async () => {
    let releaseMeetings!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseMeetings = resolve
    })
    const many = makeManyMeetings(3)
    server.use(
      http.get('/api/meetings', async () => {
        await gate
        return HttpResponse.json(many)
      }),
    )

    renderApp('/meetings')
    const scroller = await screen.findByTestId('meetings-scroll')
    const anchor = await screen.findByTestId('meetings-today-anchor')
    vi.spyOn(scroller, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(0, 100, 768, 600),
    )
    vi.spyOn(anchor, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(0, 900 - scroller.scrollTop, 768, 300),
    )

    releaseMeetings()
    await waitFor(() => expect(scroller.scrollTop).toBe(784))

    // Scroll far down past Coming up (anchor bottom = 1200 - 1300 = -100 < containerTop + 40).
    scroller.scrollTop = 1300
    fireEvent.scroll(scroller)
    const jump = await screen.findByTestId('jump-to-today')
    expect(jump).toHaveTextContent('↑Today')
    // Must not sit inside ListBar (prevents mobile header height jump).
    expect(screen.getByTestId('list-bar').contains(jump)).toBe(false)
  })
})

describe('unsaved meetings on Home', () => {
  it('lists the member’s unsaved meetings above the calendar, newest first, with Resume and Stop', async () => {
    const api = mockApi()
    const standup = await meetingsApi.createSession({ title: 'Morning standup' })
    const followUp = await meetingsApi.createSession({ title: 'Acme follow-up' })
    await meetingsApi.pause(followUp.id)
    const done = await meetingsApi.createSession({ title: 'Already saved' })
    await meetingsApi.stop(done.id)
    const halfSaved = await meetingsApi.createSession({ title: 'Save failed' })
    api.meetings.failStop = true
    await expect(meetingsApi.stop(halfSaved.id)).rejects.toThrow()
    api.meetings.failStop = false

    renderApp('/meetings')
    await waitFor(() => expect(screen.getAllByTestId('open-session')).toHaveLength(3))
    const rows = screen.getAllByTestId('open-session')
    expect(rows.map((r) => r.dataset.sessionId)).toEqual([halfSaved.id, followUp.id, standup.id])
    const [stopped, paused, recording] = rows as [HTMLElement, HTMLElement, HTMLElement]
    expect(stopped).toHaveTextContent('Save failed')
    expect(stopped).toHaveTextContent('Stopped')
    expect(paused).toHaveTextContent('Acme follow-up')
    expect(paused).toHaveTextContent('Paused')
    expect(recording).toHaveTextContent('Recording')
    expect(within(recording).getByTestId('open-session-resume')).toHaveAttribute(
      'href',
      `/meetings/live/${standup.id}`,
    )
    // Above the calendar.
    const calendar = (await screen.findAllByTestId('calendar-event'))[0] as HTMLElement
    expect(recording.compareDocumentPosition(calendar) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
  })

  it('Stop saves the meeting with this device’s notes and opens the note', async () => {
    const session = await meetingsApi.createSession({ title: 'Left running' })
    localStorage.setItem(notesDraftKey(session.id), 'typed before the tab closed')
    const { router } = renderApp('/meetings')
    const row = await screen.findByTestId('open-session')
    await userEvent.click(within(row).getByTestId('open-session-stop'))
    await waitFor(() =>
      expect(router.state.location.pathname).toMatch(/^\/meetings\/ada\/meetings\/.+\.md$/),
    )
    const api = mockApi()
    expect(api.meetings.sessions.get(session.id)?.state).toBe('saved')
    expect(api.repo.space('ada').files.get(`.hearth/meetings/raw/${session.id}.md`)).toBe(
      'typed before the tab closed',
    )
  })

  it('shows nothing, and no error, when the server can’t list sessions', async () => {
    await meetingsApi.createSession({ title: 'Invisible' })
    server.use(
      http.get('/api/meetings/sessions', () =>
        HttpResponse.json(
          { error: { code: 'not_found', message: 'No such API route' } },
          { status: 404 },
        ),
      ),
    )
    renderApp('/meetings')
    await screen.findAllByTestId('calendar-event')
    await waitFor(() => expect(screen.getAllByTestId('meeting-item')).toHaveLength(3))
    expect(screen.queryByTestId('open-session')).toBeNull()
    expect(screen.queryByText(/No such API route/)).toBeNull()
  })
})

describe('the app switch', () => {
  it('moves between Docs and Meetings in one click and returns to where each was', async () => {
    const { router } = renderApp('/docs/team/docs/welcome.md')
    expect(await screen.findByTestId('editor')).toBeInTheDocument()
    expect(screen.getByTestId('app-switch-docs')).toHaveAttribute('aria-current', 'page')

    await userEvent.click(screen.getByTestId('app-switch-meetings'))
    await waitFor(() => expect(router.state.location.pathname).toBe('/meetings'))
    expect(await screen.findByTestId('meetings-home')).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: 'Meetings' })).toBeInTheDocument()

    await userEvent.click(screen.getByTestId('app-switch-docs'))
    await waitFor(() => expect(router.state.location.pathname).toBe('/docs/team/docs/welcome.md'))
    // The same sidebar frame throughout: one aside, its body swapped.
    expect(screen.getAllByTestId('sidebar')).toHaveLength(1)
  })

  it('shows one recording indicator on other pages while a meeting is live', async () => {
    const session = await meetingsApi.createSession({ title: 'Acme sync' })
    beginLive(session, { ring: new AudioRing({ factory: null }) })
    const { router } = renderApp('/docs')
    const strip = await screen.findByTestId('recording-indicator')
    expect(strip).toHaveAttribute('href', `/meetings/live/${session.id}`)
    expect(strip).toHaveTextContent('Acme sync')
    await waitFor(() => expect(document.title).toBe('● Recording · Acme sync'))

    await userEvent.click(strip)
    await waitFor(() => expect(router.state.location.pathname).toBe(`/meetings/live/${session.id}`))
    // On the live page the indicator sits in its header instead.
    await screen.findByTestId('live-notepad')
    expect(screen.getAllByTestId('recording-indicator')).toHaveLength(1)
  })
})

describe('open action items on Home', () => {
  const items = [
    {
      space: 'ada',
      path: 'meetings/2026/11/2026-11-08-acme-kickoff.md',
      title: 'Acme kickoff',
      date: '2026-11-08T10:00:00Z',
      items: [
        { line: 12, text: 'Ada: send the pilot scope' },
        { line: 13, text: 'Dana: share the data sheet' },
      ],
    },
  ]

  it('lists each open item with a link to its line, and ticks one off', async () => {
    const ticked: unknown[] = []
    server.use(
      http.get('/api/meetings/action-items', () => HttpResponse.json(items)),
      http.post('/api/meetings/action-items/done', async ({ request }) => {
        ticked.push(await request.json())
        return HttpResponse.json({ ok: true })
      }),
    )
    renderApp('/meetings')
    const section = await screen.findByTestId('action-items')
    const rows = within(section).getAllByTestId('action-item')
    expect(rows.map((r) => r.querySelector('span span')?.textContent)).toEqual([
      'Ada: send the pilot scope',
      'Dana: share the data sheet',
    ])
    expect(
      within(rows[0] as HTMLElement).getByRole('link', { name: 'Acme kickoff' }),
    ).toHaveAttribute('href', `/meetings/ada/${items[0]?.path}#L12`)

    await userEvent.click(screen.getByLabelText('Mark done: Ada: send the pilot scope'))
    await waitFor(() => expect(within(section).getAllByTestId('action-item')).toHaveLength(1))
    expect(ticked).toEqual([
      { space: 'ada', path: items[0]?.path, line: 12, text: 'Ada: send the pilot scope' },
    ])
  })

  it('puts the item back and says why when the tick fails', async () => {
    server.use(
      http.get('/api/meetings/action-items', () => HttpResponse.json(items)),
      http.post('/api/meetings/action-items/done', () =>
        HttpResponse.json(
          {
            error: {
              code: 'conflict',
              message: 'That action item changed; reload to see the latest',
            },
          },
          { status: 409 },
        ),
      ),
    )
    renderApp('/meetings')
    await screen.findByTestId('action-items')
    await userEvent.click(screen.getByLabelText('Mark done: Dana: share the data sheet'))
    expect(await screen.findByRole('alert')).toHaveTextContent('That action item changed')
    expect(screen.getAllByTestId('action-item')).toHaveLength(2)
  })

  it('stays hidden when there are none', async () => {
    renderApp('/meetings')
    await screen.findByTestId('meeting-list')
    expect(screen.queryByTestId('action-items')).not.toBeInTheDocument()
  })
})

describe('calendar errors on Home', () => {
  it('says why the calendar was refused, and that a meeting can still start', async () => {
    server.use(
      http.get('/api/calendar/upcoming', () =>
        HttpResponse.json(
          {
            error: {
              code: 'forbidden',
              message:
                'Google Calendar refused access. Sign in with Google again and allow calendar access.',
            },
          },
          { status: 403 },
        ),
      ),
    )
    renderApp('/meetings')
    expect(await screen.findByTestId('calendar-failed')).toHaveTextContent(
      'Google Calendar refused access. Sign in with Google again and allow calendar access. You can still start a meeting yourself.',
    )
  })

  it('falls back to a plain message when the calendar fails otherwise', async () => {
    server.use(http.get('/api/calendar/upcoming', () => HttpResponse.error()))
    renderApp('/meetings')
    expect(await screen.findByTestId('calendar-failed')).toHaveTextContent(
      'Your calendar didn’t load. You can still start a meeting yourself.',
    )
  })
})

describe('calendar sync on Home', () => {
  it('asks the server to sync once on open, then reloads the calendar', async () => {
    const calls: string[] = []
    const onRequest = ({ request }: { request: Request }) => {
      const { pathname } = new URL(request.url)
      if (pathname.startsWith('/api/calendar/')) calls.push(`${request.method} ${pathname}`)
    }
    server.events.on('request:start', onRequest)
    try {
      renderApp('/meetings')
      // Generous waits: on a loaded machine the third request can take over a second.
      await screen.findAllByTestId('calendar-event', {}, { timeout: 5000 })
      await screen.findByTestId('coverage', {}, { timeout: 5000 })
      await waitFor(
        () => expect(calls.filter((c) => c === 'GET /api/calendar/upcoming')).toHaveLength(2),
        { timeout: 5000 },
      )
      expect(calls.filter((c) => c === 'POST /api/calendar/refresh')).toHaveLength(1)
      // The second read of upcoming comes after the refresh.
      expect(calls.lastIndexOf('GET /api/calendar/upcoming')).toBeGreaterThan(
        calls.indexOf('POST /api/calendar/refresh'),
      )
    } finally {
      server.events.removeListener('request:start', onRequest)
    }
  })

  it('lists recent meetings newest first, linking the ones with notes', async () => {
    renderApp('/meetings')
    const coverage = await screen.findByTestId('coverage')
    const rows = within(coverage).getAllByTestId('coverage-item')
    expect(rows.map((r) => [r.dataset.eventId, r.dataset.hasNotes])).toEqual([
      ['evt-acme-kickoff', 'true'],
      ['evt-bolt-intro', 'false'],
    ])
    const [kickoff, bolt] = rows as [HTMLElement, HTMLElement]
    expect(kickoff).toHaveTextContent('Acme kickoff')
    expect(kickoff).toHaveTextContent('Dana Lee')
    const link = within(kickoff).getByTestId('coverage-note-link')
    expect(link).toHaveTextContent('Notes')
    expect(link.getAttribute('href')).toMatch(
      /^\/meetings\/ada\/meetings\/\d{4}\/\d{2}\/\d{4}-\d{2}-\d{2}-acme-kickoff\.md$/,
    )
    expect(bolt).toHaveTextContent('Intro call with Bolt')
    expect(bolt).toHaveTextContent('No notes')
    expect(within(bolt).queryByTestId('coverage-note-link')).toBeNull()
  })

  it('stays quiet while Google answers', async () => {
    renderApp('/meetings')
    await screen.findByTestId('coverage')
    expect(screen.queryByTestId('calendar-status')).toBeNull()
  })

  it('says when the calendar shown is from before a failed sync', async () => {
    const api = mockApi()
    api.meetings.calendarStatus = {
      lastSyncedAt: new Date().toISOString(),
      error: 'Google Calendar returned 503',
    }
    renderApp('/meetings')
    const line = await screen.findByTestId('calendar-status')
    expect(line).toHaveTextContent(/^Calendar last updated \d{1,2}:\d{2}/)
    expect(line).toHaveTextContent('Google didn’t answer: Google Calendar returned 503')
    // The cached events are still there.
    expect(screen.getAllByTestId('calendar-event')).toHaveLength(2)
    expect(screen.queryByTestId('calendar-failed')).toBeNull()
  })

  it('shows only the failure when the calendar itself didn’t load', async () => {
    mockApi().meetings.calendarStatus = { lastSyncedAt: null, error: 'Google is down' }
    server.use(http.get('/api/calendar/upcoming', () => HttpResponse.error()))
    renderApp('/meetings')
    await screen.findByTestId('calendar-failed')
    await screen.findByTestId('coverage')
    expect(screen.queryByTestId('calendar-status')).toBeNull()
  })

  it('hides Recent meetings when the server can’t say', async () => {
    server.use(http.get('/api/calendar/coverage', () => HttpResponse.error()))
    renderApp('/meetings')
    await waitFor(() => expect(screen.getAllByTestId('meeting-item')).toHaveLength(3))
    expect(screen.queryByTestId('coverage')).toBeNull()
  })
})

// docs/PLAN-speed-cost-hunt.md requirement 5: the minute re-read of the calendar waits while the
// page is hidden and catches up once when it's visible again.
describe('calendar minute refresh on Home', () => {
  let visibility: DocumentVisibilityState = 'visible'
  const show = (next: DocumentVisibilityState) => {
    visibility = next
    document.dispatchEvent(new Event('visibilitychange'))
  }

  it('re-reads every minute while visible, nothing while hidden, once on return, none after leaving', async () => {
    visibility = 'visible'
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
    // Only the minute timer and the clock are faked, so requests and rendering run as usual.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    const calls: string[] = []
    const onRequest = ({ request }: { request: Request }) => {
      const { pathname } = new URL(request.url)
      if (pathname === '/api/calendar/upcoming' || pathname === '/api/calendar/status')
        calls.push(`${request.method} ${pathname}`)
    }
    server.events.on('request:start', onRequest)
    const minuteReads = async (expected: number) => {
      // Each minute reads the calendar and the sync status.
      await waitFor(() => expect(calls).toHaveLength(expected * 2), { timeout: 5000 })
      await new Promise((r) => setTimeout(r, 50))
      expect(calls).toHaveLength(expected * 2)
    }
    try {
      renderApp('/meetings')
      await screen.findAllByTestId('calendar-event', {}, { timeout: 5000 })
      // The opening load (read, sync with Google, read again) is as before.
      await waitFor(
        () => expect(calls.filter((c) => c === 'GET /api/calendar/upcoming')).toHaveLength(2),
        { timeout: 5000 },
      )
      calls.length = 0

      vi.advanceTimersByTime(3 * 60_000)
      await minuteReads(3)

      calls.length = 0
      show('hidden')
      vi.advanceTimersByTime(60 * 60_000)
      await minuteReads(0)

      show('visible')
      await minuteReads(1)

      calls.length = 0
      cleanup()
      vi.advanceTimersByTime(5 * 60_000)
      await minuteReads(0)
    } finally {
      server.events.removeListener('request:start', onRequest)
      vi.useRealTimers()
    }
  })
})

describe('the ask bar on Home (PLAN-recipes R11)', () => {
  it('has the recipes as chips, and what is typed goes to Ask', async () => {
    renderApp('/meetings')
    const bar = await screen.findByTestId('recipe-ask-bar')
    expect((await within(bar).findAllByTestId('recipe-chip')).map((c) => c.textContent)).toContain(
      'Prep my day',
    )
    await userEvent.type(
      within(bar).getByTestId('recipe-ask-input'),
      'Who did I meet last week?{Enter}',
    )
    const panel = await screen.findByTestId('assistant-panel')
    expect(await within(panel).findByText('Who did I meet last week?')).toBeInTheDocument()
    expect(within(bar).getByTestId('recipe-ask-input')).toHaveValue('')
  })

  it('a chip runs its recipe in Ask', async () => {
    renderApp('/meetings')
    const bar = await screen.findByTestId('recipe-ask-bar')
    await userEvent.click(await within(bar).findByRole('button', { name: 'My open to-dos' }))
    const panel = await screen.findByTestId('assistant-panel')
    expect(await within(panel).findByText(/^List my open tasks/)).toBeInTheDocument()
  })
})

describe('Upload recording', () => {
  it('requires an explicit Team selection when the personal space is missing', async () => {
    const me = await client.me()
    const spaces = me.spaces.filter((s) => s.kind === 'team')
    server.use(http.get('/api/me', () => HttpResponse.json({ ...me, spaces })))
    renderApp('/meetings')
    await userEvent.click(await screen.findByTestId('upload-recording'))
    const destination = await screen.findByTestId('upload-recording-space')
    fireEvent.change(screen.getByTestId('upload-recording-input'), {
      target: { files: [new File(['audio'], 'Private.wav')] },
    })
    expect(destination).toHaveValue('')
    const submit = screen.getByTestId('upload-recording-submit')
    expect(submit).toBeDisabled()
    await userEvent.selectOptions(destination, 'team')
    expect(destination).toHaveValue('team')
    expect(submit).toBeEnabled()
  })

  it('retries retention on the same upload without creating another meeting', async () => {
    const complete = vi.spyOn(meetingsApi, 'completeUpload').mockResolvedValueOnce({
      space: 'ada',
      path: 'meetings/test.md',
      transcriptPath: 'meetings/test.transcript.md',
      audioFailed: true,
    })
    try {
      renderApp('/meetings')
      await userEvent.click(await screen.findByTestId('upload-recording'))
      await userEvent.click(await screen.findByTestId('upload-recording-keep-audio'))
      fireEvent.change(screen.getByTestId('upload-recording-input'), {
        target: { files: [new File(['audio'], 'Test.wav')] },
      })
      await userEvent.click(screen.getByTestId('upload-recording-submit'))
      await userEvent.click(await screen.findByText('Retry keeping audio'))
      await waitFor(() => expect(complete).toHaveBeenCalledTimes(2))
      expect(complete.mock.calls[1]?.[0]).toBe(complete.mock.calls[0]?.[0])
    } finally {
      complete.mockRestore()
    }
  })

  it('uploads an audio recording from Meetings home and lands on the new meeting note', async () => {
    const api = mockApi()
    const { router } = renderApp('/meetings')
    await screen.findByTestId('meetings-home')

    await userEvent.click(screen.getByTestId('upload-recording'))
    const dialog = await screen.findByTestId('upload-recording-dialog')

    // Rejects unsupported formats before uploading.
    const badFile = new File(['hello'], 'notes.txt', { type: 'text/plain' })
    fireEvent.change(within(dialog).getByTestId('upload-recording-input'), {
      target: { files: [badFile] },
    })
    expect(await within(dialog).findByTestId('upload-recording-error')).toHaveTextContent(
      /Unsupported format/i,
    )

    // Accepts a supported recording, pre-fills the title, and transcribes into a meeting note.
    const wav = new File([new Uint8Array(64)], 'Quarterly_Review.wav', { type: 'audio/wav' })
    fireEvent.change(within(dialog).getByTestId('upload-recording-input'), {
      target: { files: [wav] },
    })
    expect(within(dialog).getByTestId('upload-recording-title')).toHaveValue('Quarterly Review')

    await userEvent.click(within(dialog).getByTestId('upload-recording-submit'))

    await waitFor(() =>
      expect(router.state.location.pathname).toMatch(
        /^\/meetings\/ada\/meetings\/\d{4}\/\d{2}\/\d{4}-\d{2}-\d{2}-quarterly-review\.md$/,
      ),
    )
    expect(router.state.location.state).toEqual({ enhance: true })
    const notePath = router.state.location.pathname.replace(/^\/meetings\/ada\//, '')
    const transcriptPath = notePath.replace(/\.md$/, '.transcript.md')
    expect(api.repo.space('ada').files.get(notePath)).toContain('title: Quarterly Review')
    expect(api.repo.space('ada').files.get(transcriptPath)).toContain('**Speaker 1:**')
  })
})
