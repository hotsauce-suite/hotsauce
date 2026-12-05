import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'
import { RecapBanner } from './RecapBanner'

describe('RecapBanner', () => {
  afterEach(() => localStorage.clear())

  it('offers last year in early January, and stays closed once closed', async () => {
    const user = userEvent.setup()
    const at = new Date(2027, 0, 3)
    const { unmount } = render(
      <MemoryRouter>
        <RecapBanner now={at} />
      </MemoryRouter>,
    )
    expect(screen.getByTestId('recap-banner-open')).toHaveAttribute(
      'href',
      '/meetings/recap?year=2026',
    )
    await user.click(screen.getByTestId('recap-banner-close'))
    expect(screen.queryByTestId('recap-banner')).not.toBeInTheDocument()
    unmount()
    render(
      <MemoryRouter>
        <RecapBanner now={at} />
      </MemoryRouter>,
    )
    expect(screen.queryByTestId('recap-banner')).not.toBeInTheDocument()
  })

  it('is not shown outside the season', () => {
    render(
      <MemoryRouter>
        <RecapBanner now={new Date(2026, 5, 1)} />
      </MemoryRouter>,
    )
    expect(screen.queryByTestId('recap-banner')).not.toBeInTheDocument()
  })
})
