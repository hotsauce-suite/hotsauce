// More tiles for Today (docs/PLAN-today-more-tiles.md R1–R9), through the page as a member uses it.
import type { TodayLayout, TodayTile } from '@hotsauce/format'
import { cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import { beforeEach, describe, expect, it } from 'vitest'
import { briefcastApi } from '../../../api/briefcast'
import { linksApi } from '../../../api/links'
import { notesApi } from '../../../api/notes'
import { todayApi } from '../../../api/today'
import { server } from '../../../test/mockServer'
import { renderApp } from '../../../test/renderApp'
import { highlightOfTheDay } from './QuickTiles'

const layoutWith = (...right: TodayTile[]): TodayLayout => ({
  schema: 1,
  columns: [[{ id: 'tasks', kind: 'tasks' }], right],
})

async function openToday() {
  renderApp('/today')
  await screen.findByTestId('today-tasks')
}

describe('Quick actions (R1, R2, R4)', () => {
  beforeEach(async () => {
    await todayApi.saveLayout(layoutWith({ id: 'quick', kind: 'quick' }))
  })

  it('R2: shows Start meeting, Dictate, New doc and Ask until the member picks', async () => {
    await openToday()
    const tile = await screen.findByTestId('today-quick')
    const buttons = within(tile)
      .getAllByRole('button')
      .map((b) => b.textContent)
    expect(buttons).toEqual(['Start meeting', 'Dictate', 'New doc', 'Ask'])
  })

  it('R4: Start meeting opens the same page as Command-K’s Start a meeting', async () => {
    const { router } = renderApp('/today')
    await screen.findByTestId('today-quick')
    await userEvent.click(screen.getByTestId('today-quick-meeting'))
    await waitFor(() => expect(router.state.location.pathname).toBe('/meetings/start'))
  })

  it('R4: each button runs its Command-K entry', async () => {
    await todayApi.saveLayout(
      layoutWith({ id: 'quick', kind: 'quick', actions: ['dictate', 'clip', 'doc', 'note'] }),
    )
    const want: Record<string, RegExp> = {
      dictate: /^\/dictate\/voice$/,
      clip: /^\/clips\/new$/,
      doc: /^\/docs\/.+untitled/,
      note: /^\/notes$/,
    }
    for (const [action, path] of Object.entries(want)) {
      const { router } = renderApp('/today')
      await userEvent.click(await screen.findByTestId(`today-quick-${action}`))
      await waitFor(() => expect(router.state.location.pathname).toMatch(path))
      cleanup()
    }
  })

  it('R1: with no buttons ticked it says how to pick some', async () => {
    await todayApi.saveLayout(layoutWith({ id: 'quick', kind: 'quick', actions: [] }))
    await openToday()
    expect(await screen.findByTestId('today-quick')).toHaveTextContent('Choose some in Edit Today')
  })

  it('R4: Ask opens the assistant', async () => {
    await openToday()
    await userEvent.click(await screen.findByTestId('today-quick-ask'))
    expect(await screen.findByTestId('assistant-panel')).toBeInTheDocument()
  })

  it('R1: in Edit Today the buttons are ticked on and off, and Done saves the choice', async () => {
    await openToday()
    await userEvent.click(screen.getByTestId('today-edit'))
    await userEvent.click(screen.getByTestId('today-quick-pick-meeting'))
    await userEvent.click(screen.getByTestId('today-quick-pick-note'))
    await userEvent.click(screen.getByTestId('today-done'))
    await waitFor(() => expect(screen.queryByTestId('today-edit-bar')).toBeNull())
    const tile = screen.getByTestId('today-quick')
    expect(within(tile).queryByTestId('today-quick-meeting')).toBeNull()
    expect(within(tile).getByTestId('today-quick-note')).toBeInTheDocument()
    const saved = await todayApi.layout()
    expect(saved.layout.columns[1][0]?.actions).toEqual(['dictate', 'doc', 'note', 'ask'])
  })
})

describe('Reading list (R5)', () => {
  it('lists unfinished saved links, with how far the member has read', async () => {
    await todayApi.saveLayout(layoutWith({ id: 'reading', kind: 'reading' }))
    await openToday()
    const tile = await screen.findByTestId('today-reading')
    const items = await within(tile).findAllByTestId('today-reading-item')
    expect(items.length).toBeGreaterThan(0)
    expect(items[0]?.getAttribute('href')).toMatch(/^\/links\/[^/]+\/[^/]+$/)
    // Read to the end is finished, archived or not.
    const titles = items.map((i) => i.textContent)
    const finished = (await linksApi.list({ view: 'unread' })).links.filter(
      (l) => (l.reading?.furthest ?? 0) >= 95,
    )
    expect(finished.length).toBeGreaterThan(0)
    for (const l of finished) expect(titles).not.toContain(l.title)
  })
})

describe('Pinned note (R6)', () => {
  it('asks which note, then shows it and ticks its checklist on Today', async () => {
    const note = await notesApi.create({
      title: 'Launch',
      body: '- [ ] Book room\n- [ ] Send invites',
    })
    await notesApi.update(note.space, note.id, { pinned: true })
    await todayApi.saveLayout(layoutWith({ id: 'pinned-note', kind: 'pinned-note' }))
    await openToday()
    const choose = await screen.findByTestId('today-pinned-note-choose')
    await userEvent.selectOptions(choose, `${note.space}/${note.id}`)
    const items = await screen.findAllByTestId('today-pinned-note-item')
    expect(items).toHaveLength(2)
    await userEvent.click(items[0] as HTMLElement)
    await waitFor(async () =>
      expect((await notesApi.get(note.space, note.id)).body).toBe(
        '- [x] Book room\n- [ ] Send invites',
      ),
    )
    const saved = await todayApi.layout()
    expect(saved.layout.columns[1][0]?.note).toEqual({ space: note.space, id: note.id })
  })

  it('two quick ticks both save, with no conflict', async () => {
    const note = await notesApi.create({ body: '- [ ] One\n- [ ] Two\n- [ ] Three' })
    await todayApi.saveLayout(
      layoutWith({
        id: 'pinned-note',
        kind: 'pinned-note',
        note: { space: note.space, id: note.id },
      }),
    )
    await openToday()
    const items = await screen.findAllByTestId('today-pinned-note-item')
    await userEvent.click(items[0] as HTMLElement)
    await userEvent.click(items[2] as HTMLElement)
    await waitFor(async () =>
      expect((await notesApi.get(note.space, note.id)).body).toBe(
        '- [x] One\n- [ ] Two\n- [x] Three',
      ),
    )
    expect(screen.queryByText('That didn’t save. Try again.')).toBeNull()
  })

  it('a note that fails to load is not called deleted', async () => {
    const note = await notesApi.create({ body: 'Keep me' })
    server.use(http.get('/api/notes/:space/:id', () => HttpResponse.json({}, { status: 500 })))
    await todayApi.saveLayout(
      layoutWith({
        id: 'pinned-note',
        kind: 'pinned-note',
        note: { space: note.space, id: note.id },
      }),
    )
    await openToday()
    const tile = await screen.findByTestId('today-pinned-note')
    await waitFor(() => expect(tile).toHaveTextContent('didn’t load'))
    expect(screen.queryByTestId('today-pinned-note-another')).toBeNull()
  })

  it('a note in the trash says so and offers another', async () => {
    const note = await notesApi.create({ body: 'Old' })
    await notesApi.trash(note.space, note.id)
    await todayApi.saveLayout(
      layoutWith({
        id: 'pinned-note',
        kind: 'pinned-note',
        note: { space: note.space, id: note.id },
      }),
    )
    await openToday()
    await userEvent.click(await screen.findByTestId('today-pinned-note-another'))
    expect(await screen.findByTestId('today-pinned-note-choose')).toBeInTheDocument()
  })
})

describe('Briefcast (R7)', () => {
  it('says when the first one will be ready', async () => {
    await todayApi.saveLayout(layoutWith({ id: 'briefcast', kind: 'briefcast' }))
    await openToday()
    const tile = await screen.findByTestId('today-briefcast')
    await waitFor(() => expect(tile).toHaveTextContent('ready by'))
  })

  it('shows the latest episode, and loads the audio only on Play', async () => {
    await briefcastApi.refresh()
    await todayApi.saveLayout(layoutWith({ id: 'briefcast', kind: 'briefcast' }))
    await openToday()
    expect(await screen.findByTestId('today-briefcast-episode')).toHaveTextContent('Briefcast for')
    // Nothing downloads until Play is pressed.
    expect(screen.queryByTestId('today-briefcast-audio')).toBeNull()
    await userEvent.click(screen.getByTestId('today-briefcast-play'))
    expect(await screen.findByTestId('today-briefcast-audio')).toBeInTheDocument()
  })
})

describe('A highlight to revisit (R8)', () => {
  it('shows one of the member’s own highlights, with the link it came from', async () => {
    await todayApi.saveLayout(layoutWith({ id: 'highlight', kind: 'highlight' }))
    await openToday()
    const quote = await screen.findByTestId('today-highlight-quote')
    expect(within(quote).getByRole('link').getAttribute('href')).toMatch(/^\/links\//)
  })

  it('the pick is the same all day and spreads across days', () => {
    const items = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id }))
    expect(highlightOfTheDay(items, '2026-12-11')).toEqual(
      highlightOfTheDay([...items].reverse(), '2026-12-11'),
    )
    const days = Array.from({ length: 30 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`)
    expect(new Set(days.map((d) => highlightOfTheDay(items, d)?.id)).size).toBeGreaterThan(2)
    expect(highlightOfTheDay([], '2026-12-11')).toBeNull()
  })
})

describe('Add tile (R9)', () => {
  it('offers every new tile with a line about it', async () => {
    await todayApi.saveLayout(layoutWith())
    await openToday()
    await userEvent.click(screen.getByTestId('today-edit'))
    await userEvent.click(screen.getByTestId('today-add-tile'))
    const menu = screen.getByTestId('today-add-tile-menu')
    for (const kind of ['quick', 'reading', 'briefcast', 'highlight', 'pinned-note'])
      expect(within(menu).getByTestId(`today-add-${kind}`)).toBeInTheDocument()
    expect(within(menu).getByTestId('today-add-quick')).toHaveTextContent('Start a meeting')
  })
})
