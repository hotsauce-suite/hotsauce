import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import { describe, expect, it } from 'vitest'
import { server } from '../test/mockServer'
import { renderApp } from '../test/renderApp'

// docs/PLAN-feedback-everyone.md R3, R4.

const item = (over: Record<string, unknown>) => ({
  url: 'https://github.invalid/1',
  kind: 'idea',
  status: 'new',
  createdAt: '2026-12-01T12:00:00Z',
  ...over,
})

function serve(status: { enabled: boolean; boardUrl?: string | null }) {
  server.use(
    http.get('/api/feedback/status', () => HttpResponse.json(status)),
    http.get('/api/feedback/all', () =>
      HttpResponse.json({
        items: [
          item({
            number: 3,
            title: 'Dark mode for Tables',
            from: 'Rajiv',
            mine: false,
            status: 'needs info',
          }),
          item({
            number: 2,
            title: 'Search misses PDFs',
            kind: 'bug',
            from: 'Morgan',
            mine: true,
            status: 'needs info',
            question: 'Which PDF?',
          }),
        ],
      }),
    ),
  )
}

describe('Send feedback lists', () => {
  it("shows everyone's feedback first, with who sent each, and only yours on Yours", async () => {
    const user = userEvent.setup()
    serve({ enabled: true })
    renderApp('/feedback')
    const rows = await screen.findAllByTestId('feedback-item')
    expect(rows).toHaveLength(2)
    expect(within(rows[0] as HTMLElement).getByTestId('feedback-from')).toHaveTextContent('Rajiv')
    expect(within(rows[1] as HTMLElement).getByTestId('feedback-from')).toHaveTextContent('you')
    // Only the sender answers the team's question.
    expect(within(rows[0] as HTMLElement).queryByTestId('feedback-reply')).toBeNull()
    expect(within(rows[0] as HTMLElement).getByTestId('feedback-status')).toHaveTextContent(
      'Waiting on the sender',
    )
    expect(within(rows[1] as HTMLElement).getByTestId('feedback-question')).toHaveTextContent(
      'Which PDF?',
    )
    await user.click(screen.getByTestId('feedback-tab-mine'))
    const mine = screen.getAllByTestId('feedback-item')
    expect(mine).toHaveLength(1)
    expect(mine[0]).toHaveTextContent('Search misses PDFs')
  })

  it('links to the board when the instance names one, opening it in a new window', async () => {
    serve({ enabled: true, boardUrl: 'https://github.com/orgs/example/projects/1' })
    renderApp('/feedback')
    const link = await screen.findByTestId('feedback-board-link')
    expect(link).toHaveAttribute('href', 'https://github.com/orgs/example/projects/1')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveTextContent('Open the feedback board')
  })

  it('shows no board link without an address', async () => {
    serve({ enabled: true, boardUrl: null })
    renderApp('/feedback')
    await screen.findAllByTestId('feedback-item')
    expect(screen.queryByTestId('feedback-board-link')).toBeNull()
  })
})
