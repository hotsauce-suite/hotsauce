import { cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { renderApp } from '../../test/renderApp'
import { buttonLabel } from './useTidy'

// Tidy suggestions (docs/PLAN-tidy.md R7), on the demo's sample data: Ada saved five pages over
// two months ago and never opened them.

afterEach(cleanup)

const unreadTitles = async () =>
  (await screen.findAllByTestId('link-row')).map((r) => r.textContent ?? '')

describe('Tidy', () => {
  it('R7: Links shows the quiet line; Review lists everything ticked; one button archives', async () => {
    const user = userEvent.setup()
    renderApp('/links')
    const line = await screen.findByTestId('tidy-line')
    expect(line).toHaveTextContent('5 pages unread for 2 months')
    await user.click(within(line).getByTestId('tidy-review'))
    const dialog = await screen.findByTestId('tidy-dialog')
    const boxes = within(dialog).getAllByTestId('tidy-item')
    expect(boxes).toHaveLength(5)
    expect(boxes.every((b) => (b as HTMLInputElement).checked)).toBe(true)
    // Untick one to keep it.
    await user.click(boxes[0] as HTMLElement)
    const confirm = within(dialog).getByTestId('tidy-confirm')
    expect(confirm).toHaveTextContent('Archive 4 pages')
    await user.click(confirm)
    expect(await screen.findByTestId('for-you-toast')).toHaveTextContent('4 pages archived')
    await waitFor(async () =>
      expect((await unreadTitles()).some((t) => t.includes('Why short memos win'))).toBe(false),
    )
    // The line goes: one left is under the five it takes.
    await waitFor(() => expect(screen.queryByTestId('tidy-line')).toBeNull())

    // Undo brings them back.
    await user.click(screen.getByTestId('for-you-undo'))
    await waitFor(async () =>
      expect((await unreadTitles()).some((t) => t.includes('Why short memos win'))).toBe(true),
    )
  })

  it('R7: Not now hides the line', async () => {
    const user = userEvent.setup()
    renderApp('/links')
    await user.click(await screen.findByTestId('tidy-not-now'))
    expect(screen.queryByTestId('tidy-line')).toBeNull()
  })

  it('R7: the ⋯ menu opens Tidy up and Recently tidied, which brings a batch back', async () => {
    const user = userEvent.setup()
    renderApp('/links')
    await screen.findByTestId('tidy-line')
    await user.click(screen.getByTestId('page-more'))
    await user.click(await screen.findByTestId('tidy-open'))
    const dialog = await screen.findByTestId('tidy-dialog')
    await user.click(within(dialog).getByTestId('tidy-confirm'))
    await screen.findByTestId('for-you-toast')

    await user.click(screen.getByTestId('page-more'))
    await user.click(await screen.findByTestId('tidy-recent'))
    const recent = await screen.findByTestId('tidy-recent-dialog')
    expect(recent).toHaveTextContent('5 pages archived')
    await user.click(within(recent).getByTestId('tidy-bring-back'))
    expect(await within(recent).findByText('Brought back')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('tidy-line')).toBeInTheDocument())
  })

  it('R7: Tasks and Files offer Tidy up in ⋯, with a plain empty state', async () => {
    const user = userEvent.setup()
    renderApp('/files')
    await user.click(await screen.findByTestId('page-more'))
    await user.click(await screen.findByTestId('tidy-open'))
    expect(await screen.findByTestId('tidy-empty')).toHaveTextContent(/Extra copies/)
    cleanup()
    renderApp('/tasks')
    await user.click(await screen.findByTestId('page-more'))
    await user.click(await screen.findByTestId('tidy-open'))
    expect(await screen.findByTestId('tidy-dialog')).toBeInTheDocument()
  })

  it('names the button for what it does', () => {
    expect(buttonLabel('links', 1)).toBe('Archive 1 page')
    expect(buttonLabel('tasks', 6)).toBe('Move 6 tasks to Trash')
    expect(buttonLabel('files', 2)).toBe('Move 2 copies to Trash')
  })
})
