import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'
import { SessionProvider } from '../../../state/session'
import { RecapBanner } from './RecapBanner'

function renderBanner(now: Date) {
  return render(
    <MemoryRouter>
      <SessionProvider>
        <RecapBanner now={now} />
      </SessionProvider>
    </MemoryRouter>,
  )
}

describe('RecapBanner', () => {
  afterEach(() => localStorage.clear())

  it('offers last year through January 31, and stays dismissed across devices for the account', async () => {
    const user = userEvent.setup()
    const at = new Date(2027, 0, 28)
    const { unmount } = renderBanner(at)
    expect(await screen.findByTestId('recap-banner-open')).toHaveAttribute(
      'href',
      '/meetings/recap?year=2026',
    )
    await user.click(screen.getByTestId('recap-banner-close'))
    expect(screen.queryByTestId('recap-banner')).not.toBeInTheDocument()
    // Ensure the account-level POST finishes before simulating a fresh device.
    await waitFor(() =>
      expect(localStorage.getItem('hotsauce.recap-banner-hidden:user_ada:pending')).toBeNull(),
    )
    unmount()

    // Even on a brand-new device with empty localStorage, the server remembers the dismissal.
    localStorage.clear()
    renderBanner(at)
    // Wait for /api/me to settle and confirm the banner stays absent.
    await waitFor(() =>
      expect(localStorage.getItem('hotsauce.recap-banner-hidden:user_ada')).toBe('[2026]'),
    )
    expect(screen.queryByTestId('recap-banner')).not.toBeInTheDocument()
  })

  it('is not shown outside the season (February 1 onward)', () => {
    renderBanner(new Date(2027, 1, 1))
    expect(screen.queryByTestId('recap-banner')).not.toBeInTheDocument()
  })
})
