import { cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import { afterEach, describe, expect, it } from 'vitest'
import type { LinkView } from '../../api/links'
import { server } from '../../test/mockServer'
import { renderApp } from '../../test/renderApp'
import { editionSummary, hourLabel } from './EditionView'

// The Daily Edition (docs/PLAN-daily-edition.md R8), on the demo's sample data.

afterEach(cleanup)

const items = () => screen.findAllByTestId('edition-item')

describe('Links → Edition', () => {
  it('R8: is the tab next to Unread and shows the day, the topics and each page’s gist', async () => {
    renderApp('/links?view=edition')
    const tabs = await screen.findAllByRole('tab')
    expect(tabs.map((t) => t.textContent)).toEqual(['Unread', 'Edition', 'Archive', 'Highlights'])
    expect(tabs[1]).toHaveAttribute('aria-selected', 'true')
    expect(await screen.findByTestId('edition-date')).toHaveTextContent(/day, \w+ \d+/)
    const topics = await screen.findAllByTestId('edition-topic')
    expect(topics.map((t) => within(t).getByRole('heading').textContent)).toEqual([
      'Process',
      'Research',
      'Writing',
      'Security',
    ])
    const titles = (await items()).map((i) => within(i).getByTestId('edition-title').textContent)
    expect(titles).toContain('Vendor security questionnaire')
    // Read to the end, or still waiting for its page: not in it.
    expect(titles).not.toContain('Why we write decisions down')
    expect(titles).not.toContain('Five habits that keep a small team’s docs tidy')
    // Only Ada's own saves: Priya's and Sam's team links stay out.
    expect(screen.queryByText('How to run a weekly review that actually sticks')).toBeNull()
    expect(screen.getByTestId('edition-summary')).toHaveTextContent(/pages to read/)
  })

  it('R8 Q3: Archive the rest marks done the unopened pages, with Undo', async () => {
    const user = userEvent.setup()
    renderApp('/links?view=edition')
    const before = await items()
    await user.click(screen.getByTestId('edition-archive-rest'))
    expect(await screen.findByTestId('for-you-toast')).toHaveTextContent(/Archived \d+ pages?/)
    await waitFor(async () => {
      const after = await items()
      expect(after.filter((i) => i.dataset.finished === 'true').length).toBeGreaterThan(0)
    })
    expect(screen.getByTestId('edition-archive-rest')).toBeDisabled()
    await user.click(screen.getByTestId('for-you-undo'))
    await waitFor(async () =>
      expect((await items()).filter((i) => i.dataset.finished === 'true')).toHaveLength(
        before.filter((i) => i.dataset.finished === 'true').length,
      ),
    )
  })

  it('R8: Mark done on one page dims it and offers Undo', async () => {
    const user = userEvent.setup()
    renderApp('/links?view=edition')
    const first = (await items())[0] as HTMLElement
    await user.click(within(first).getByTestId('edition-done'))
    expect(first.dataset.finished).toBe('true')
    expect(await screen.findByTestId('for-you-toast')).toHaveTextContent('Marked done')
  })

  it('R8 Q4: saves the hour and the notification switch', async () => {
    const user = userEvent.setup()
    const saved: unknown[] = []
    server.use(
      http.put('/api/links/edition/settings', async ({ request }) => {
        const body = await request.json()
        saved.push(body)
        return HttpResponse.json({ hour: 6, notify: false })
      }),
    )
    renderApp('/links?view=edition')
    await user.selectOptions(await screen.findByTestId('edition-hour'), '6')
    await user.click(screen.getByTestId('edition-notify'))
    expect(saved).toEqual([{ hour: 6 }, { notify: false }])
    expect(screen.getByTestId('edition-hour')).toHaveValue('6')
    expect(screen.getByTestId('edition-notify')).not.toBeChecked()
  })

  it('R8: an empty edition says so calmly', async () => {
    server.use(
      http.get('/api/links/edition', () =>
        HttpResponse.json({
          date: '2026-12-12',
          label: 'Saturday, December 12',
          generated: '2026-12-12T12:00:00Z',
          topics: [],
          settings: { hour: 7, notify: true },
        }),
      ),
    )
    renderApp('/links?view=edition')
    expect(await screen.findByTestId('edition-empty')).toHaveTextContent('Nothing waiting')
    expect(screen.getByTestId('edition-summary')).toHaveTextContent('Enjoy the quiet')
    expect(screen.queryByTestId('edition-archive-rest')).toBeNull()
  })

  it('Links still opens on Unread', async () => {
    renderApp('/links')
    expect(await screen.findByTestId('links-list')).toBeInTheDocument()
    expect(screen.queryByTestId('links-edition')).toBeNull()
  })
})

describe('edition helpers', () => {
  it('Save a link on the Edition goes to Unread with the paste field ready', async () => {
    renderApp('/links?view=edition')
    await screen.findByTestId('edition-date')
    await userEvent.click(screen.getByTestId('links-save-main'))
    await waitFor(() => expect(screen.getByTestId('links-paste')).toHaveFocus())
    expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('Unread')
  })

  it('searching from the Edition searches the whole list', async () => {
    renderApp('/links?view=edition')
    await screen.findByTestId('edition-date')
    const search =
      within(screen.getByTestId('links-search')).queryByRole('searchbox') ??
      screen.getByRole('searchbox')
    await userEvent.type(search, 'quiet{Enter}')
    await waitFor(() =>
      expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('Unread'),
    )
    expect(screen.queryByTestId('edition-date')).toBeNull()
  })

  it('labels hours', () => {
    expect([0, 7, 12, 23].map(hourLabel)).toEqual(['12 AM', '7 AM', '12 PM', '11 PM'])
  })

  it('sums what’s left to read', () => {
    const l = (words: number, over: Partial<LinkView> = {}) =>
      ({ words, archived: false, reading: null, ...over }) as LinkView
    expect(editionSummary([l(2300), l(2300)])).toBe('2 pages to read · about 20 min')
    expect(editionSummary([l(2300, { archived: true }), l(0)])).toBe('1 page to read')
    expect(editionSummary([l(10, { archived: true })])).toBe('All read. Enjoy the quiet.')
  })
})
