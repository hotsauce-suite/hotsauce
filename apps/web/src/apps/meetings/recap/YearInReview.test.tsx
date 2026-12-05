import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import { describe, expect, it } from 'vitest'
import { server } from '../../../test/mockServer'
import { renderApp } from '../../../test/renderApp'

describe('Year in review page', () => {
  it('shows the member’s year as cards, each with Save as image', async () => {
    renderApp('/meetings/recap')
    expect(await screen.findByTestId('recap-cover')).toHaveTextContent(
      'Head of Turning Pilots Into Plans',
    )
    expect(screen.getByTestId('recap-meetings')).toHaveTextContent(/249\s*meetings/)
    const top = screen.getByTestId('recap-top-people')
    expect(within(top).getAllByRole('listitem')[0]).toHaveTextContent('Dana Lee')
    expect(screen.getByTestId('recap-busiest')).toHaveTextContent('October')
    expect(screen.getByTestId('recap-apps')).toHaveTextContent(/48,210\s*words dictated/)
    for (const id of ['recap-cover', 'recap-meetings', 'recap-people', 'recap-quote']) {
      expect(screen.getByTestId(`${id}-save`)).toHaveTextContent('Save as image')
    }
    // The sidebar links here.
    expect(screen.getByRole('link', { name: 'Year in review' })).toHaveAttribute(
      'aria-current',
      'page',
    )
  })

  it('shuffles, hides and shows the quote', async () => {
    const user = userEvent.setup()
    renderApp('/meetings/recap')
    const first = (await screen.findByTestId('recap-quote-text')).textContent
    await user.click(screen.getByTestId('recap-shuffle'))
    await screen.findByText(
      (_, el) => el?.getAttribute('data-testid') === 'recap-quote-text' && el.textContent !== first,
    )
    await user.click(screen.getByTestId('recap-hide'))
    expect(await screen.findByTestId('recap-quote-hidden')).toBeInTheDocument()
    expect(screen.queryByTestId('recap-quote')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Show it/ }))
    expect(await screen.findByTestId('recap-quote')).toBeInTheDocument()
  })

  it('switches to the team’s year and says it reads counts only', async () => {
    const user = userEvent.setup()
    renderApp('/meetings/recap')
    await screen.findByTestId('recap-cover')
    await user.click(screen.getByTestId('recap-tab-team'))
    expect(await screen.findByTestId('recap-team-cover')).toHaveTextContent('Acme’s year')
    expect(screen.getByTestId('recap-headline')).toHaveTextContent('pilots grew up')
    expect(screen.getByTestId('recap-team-outside')).toHaveTextContent('acme.example')
    expect(screen.getByText(/nobody’s notes or transcripts are read/)).toBeInTheDocument()
  })

  it('says so plainly when the year has no meetings, and leaves out the AI parts without AI', async () => {
    server.use(
      http.get('/api/recap', () =>
        HttpResponse.json({
          year: 2026,
          years: [2026],
          meetings: {
            meetings: 0,
            minutes: 0,
            people: 0,
            companies: 0,
            topCompanies: [],
            busiestMonth: null,
            busiestWeekday: null,
            byMonth: Array(12).fill(0),
            topPeople: [],
            longest: null,
            first: null,
          },
          apps: { docs: 0, tasks: 0, clips: 0, words: 0 },
          title: null,
          quote: null,
          quoteHidden: false,
          ai: false,
        }),
      ),
    )
    renderApp('/meetings/recap')
    expect(await screen.findByTestId('recap-empty')).toHaveTextContent('No meetings in 2026 yet')
  })
})
