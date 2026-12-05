import { useState } from 'react'
import { Link } from 'react-router'
import { Icon } from '../../../components/Icon'
import { bannerHidden, hideBanner, recapSeasonYear } from './season'

/** "Your 2026 in review" on Today, December 1 to January 15 (docs/PLAN-year-in-review.md R11). */
export function RecapBanner({ now }: { now: Date }) {
  const year = recapSeasonYear(now)
  const [hidden, setHidden] = useState(() => (year === null ? true : bannerHidden(year)))
  if (year === null || hidden) return null
  return (
    <div
      data-testid="recap-banner"
      className="mb-5 flex items-center gap-3 rounded-2xl bg-ember px-4 py-3 text-paper-raised shadow-sm"
    >
      <Icon name="sparkle" />
      <Link
        to={`/meetings/recap?year=${year}`}
        className="min-w-0 flex-1 font-medium hover:underline"
        data-testid="recap-banner-open"
      >
        Your {year} in review is ready. See your year in meetings, and the team’s.
      </Link>
      <button
        type="button"
        aria-label="Not now"
        data-testid="recap-banner-close"
        className="rounded-md p-1 opacity-80 hover:opacity-100"
        onClick={() => {
          hideBanner(year)
          setHidden(true)
        }}
      >
        <Icon name="close" />
      </button>
    </div>
  )
}
