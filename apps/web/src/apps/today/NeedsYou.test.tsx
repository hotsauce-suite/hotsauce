import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { forYouApi } from '../../api/forYou'
import { needsYouApi } from '../../api/needsYou'
import { renderApp } from '../../test/renderApp'

afterEach(() => vi.restoreAllMocks())

// Needs you at the top of Today (docs/PLAN-needs-you.md R3, R6, R7) against the MSW mock: its
// samples (a document to sign, a check-in, form answers, teammates' updates), the member's due
// tasks and the mentions For you lists.

const rows = () => screen.findAllByTestId('needs-you-item')
const kinds = async () => (await rows()).map((r) => r.getAttribute('data-kind'))

describe('Needs you on Today', () => {
  it('lists what waits on me in order, with a count, above the tiles (R6, R7)', async () => {
    renderApp('/today')
    const section = await screen.findByTestId('needs-you')
    const list = await kinds()
    expect(list[0]).toBe('sign')
    expect(list[1]).toBe('checkin')
    expect(list).toContain('form')
    expect(list.filter((k) => k === 'mention')).toHaveLength(2)
    // Mentions come next to last, then waits ready to nudge (docs/PLAN-waiting.md R4).
    expect(list.slice(-3)).toEqual(['mention', 'mention', 'waiting'])
    expect(within(section).getByTestId('needs-you-count')).toHaveTextContent(String(list.length))
    expect(section).toHaveTextContent('Priya Natarajan asked you to sign')
    // It sits above the tiles.
    const tiles = await screen.findByTestId('today-tiles')
    expect(section.compareDocumentPosition(tiles) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('Done on a mention takes it off For you too, with Undo (R3)', async () => {
    renderApp('/today')
    await screen.findByTestId('needs-you')
    const mention = (await rows()).find((r) => r.getAttribute('data-kind') === 'mention')
    const before = (await rows()).length
    await userEvent.click(within(mention as HTMLElement).getByTestId('needs-you-done'))
    expect(await screen.findByTestId('for-you-toast')).toHaveTextContent('Done:')
    await waitFor(async () => expect(await rows()).toHaveLength(before - 1))
    expect((await forYouApi.list()).items).toHaveLength(1)
    await userEvent.click(screen.getByTestId('for-you-undo'))
    await waitFor(async () => expect(await rows()).toHaveLength(before))
  })

  it('Later hides an item until 9 AM (R3)', async () => {
    renderApp('/today')
    await screen.findByTestId('needs-you')
    const [sign] = await rows()
    const before = (await rows()).length
    await userEvent.click(within(sign as HTMLElement).getByTestId('needs-you-later'))
    await userEvent.click(await screen.findByTestId('needs-you-later-tomorrow'))
    expect(await screen.findByTestId('for-you-toast')).toHaveTextContent('Back tomorrow at 9 AM')
    await waitFor(async () => expect(await rows()).toHaveLength(before - 1))
    expect(await kinds()).not.toContain('sign')
  })

  it('Done on a repeating due task offers no Undo: it moved to its next date (R3)', async () => {
    renderApp('/today')
    await screen.findByTestId('needs-you')
    const plants = (await rows()).find((r) => r.textContent?.includes('Water the office plants'))
    await userEvent.click(within(plants as HTMLElement).getByTestId('needs-you-done'))
    const toast = await screen.findByTestId('for-you-toast')
    expect(toast).toHaveTextContent('It comes back on its next date')
    expect(screen.queryByTestId('for-you-undo')).toBeNull()
  })

  it('a form’s answers open on its answers page (R3)', async () => {
    renderApp('/today')
    await screen.findByTestId('needs-you')
    const form = (await rows()).find((r) => r.getAttribute('data-kind') === 'form')
    expect(within(form as HTMLElement).getByTestId('needs-you-open')).toHaveAttribute(
      'href',
      expect.stringMatching(/^\/forms\/team\/[^/]+\/answers$/),
    )
  })

  it('shows teammates’ updates on one line; a count opens its list; Clear all empties it (R5)', async () => {
    renderApp('/today')
    const line = await screen.findByTestId('needs-you-updates')
    expect(line).toHaveTextContent('2 docs changed')
    expect(line).toHaveTextContent('1 clip shared')
    expect(line).toHaveTextContent('1 link saved')
    await userEvent.click(within(line).getByTestId('needs-you-updates-docs'))
    const list = await screen.findByTestId('needs-you-updates-list')
    expect(list).toHaveTextContent('Pilot plan')
    expect(list).toHaveTextContent('Priya Natarajan')
    await userEvent.click(within(line).getByTestId('needs-you-clear'))
    await waitFor(() => expect(screen.queryByTestId('needs-you-updates')).toBeNull())
  })
})

describe('Who’s waiting on me (docs/PLAN-waiting.md R6, R9)', () => {
  it('a wait with no reply shows Nudge, which takes it off and says so', async () => {
    const nudge = vi.spyOn(needsYouApi, 'nudge')
    renderApp('/today')
    await screen.findByTestId('needs-you')
    const wait = (await rows()).find(
      (r) => r.getAttribute('data-kind') === 'waiting',
    ) as HTMLElement
    expect(wait).toHaveTextContent('Waiting on Sam')
    expect(wait).toHaveTextContent('Waiting')
    // Only a wait has Nudge.
    expect(screen.getAllByTestId('needs-you-nudge')).toHaveLength(1)
    const before = (await rows()).length
    await userEvent.click(within(wait).getByTestId('needs-you-nudge'))
    expect(await screen.findByTestId('for-you-toast')).toHaveTextContent(/^Nudged Sam/)
    expect(nudge).toHaveBeenCalledWith(expect.stringMatching(/^wait:/))
    await waitFor(async () => expect(await rows()).toHaveLength(before - 1))
    expect(await kinds()).not.toContain('waiting')
  })
})
