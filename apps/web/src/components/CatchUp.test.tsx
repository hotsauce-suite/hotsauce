import { cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { SAMPLE_CATCH_UP } from '../mocks/commentHandlers'
import { renderApp } from '../test/renderApp'
import { sinceWhen, whoChanged } from './CatchUp'

// Catch me up in the web app (docs/PLAN-catch-up.md R7 to R9) against the MSW mock, whose sample
// data has Ada last opening the architecture notes four days ago, before Priya added a section.

const NOTES = `/docs/team/${SAMPLE_CATCH_UP}`

describe('Catch me up', () => {
  it('R7: shows who changed the doc since the last visit, the gist and the changes', async () => {
    renderApp(NOTES)
    const strip = await screen.findByTestId('catch-up')
    expect(strip).toHaveTextContent('Changed since your last visit')
    expect(strip).toHaveTextContent('Priya · 1 edit')
    expect(await within(strip).findByTestId('catch-up-gist')).toHaveTextContent('Added “Deploys”')

    await userEvent.click(within(strip).getByTestId('catch-up-see'))
    const dialog = await screen.findByTestId('catch-up-changes')
    await waitFor(() => expect(dialog).toHaveTextContent('One container and one volume.'))
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('catch-up-changes')).toBeNull())

    await userEvent.click(within(strip).getByTestId('catch-up-hide'))
    expect(screen.queryByTestId('catch-up')).toBeNull()
  })

  it('R7: records the visit, so the next open shows nothing new', async () => {
    renderApp(NOTES)
    await screen.findByTestId('catch-up')
    // Give the visit a moment to be recorded.
    await new Promise((r) => setTimeout(r, 50))
    cleanup()
    renderApp(NOTES)
    await screen.findByTestId('comments')
    expect(screen.queryByTestId('catch-up')).toBeNull()
  })

  it('R7: a doc nobody changed since shows no strip', async () => {
    renderApp('/docs/team/docs/plans/q4-plan.md')
    await screen.findByTestId('comments')
    expect(screen.queryByTestId('catch-up')).toBeNull()
  })

  it('R8: a long conversation starts with a summary and marks what is new', async () => {
    renderApp(NOTES)
    const section = await screen.findByTestId('comments')
    const summary = await within(section).findByTestId('comments-summary')
    expect(summary).toHaveTextContent('Summary of 9 comments')
    expect(summary).toHaveTextContent('Sam offered to own backups')
    const divider = await within(section).findByTestId('comments-new')
    expect(divider).toHaveTextContent('New since your last visit')
    // The divider sits just above the first comment written after the visit.
    expect(divider.nextElementSibling).toHaveTextContent('Added the deploy section.')
  })

  it('names people by first name, says which AI tool, and says when', () => {
    expect(
      whoChanged(
        [
          { email: 'priya@example.test', name: 'Priya Natarajan' },
          { email: 'ada@example.test', name: 'Ada Lovelace', via: 'Cursor' },
        ],
        'ada@example.test',
      ),
    ).toBe('Priya, You via Cursor')
    expect(
      whoChanged(
        ['a', 'b', 'c', 'd'].map((n) => ({ email: `${n}@x.test`, name: n.toUpperCase() })),
        undefined,
      ),
    ).toBe('A, B and 2 others')
    const now = Date.UTC(2026, 11, 12, 12)
    expect(sinceWhen(new Date(now - 3 * 3_600_000).toISOString(), now)).toBe('3 h ago')
    expect(sinceWhen(new Date(now - 30 * 3_600_000).toISOString(), now)).toBe('yesterday')
    expect(sinceWhen(new Date(now - 9 * 86_400_000).toISOString(), now)).toMatch(/^on /)
  })
})
