import { Link } from 'react-router'
import { Icon } from '../../../components/Icon'
import { useSession } from '../../../state/session'
import { recapSeasonYear, useRecapBannerHidden } from './season'

/** "Your 2026 in review" on Today, December 1 through January 31 (docs/PLAN-year-in-review.md R11). */
export function RecapBanner({ now }: { now: Date }) {
  const session = useSession()
  const year = recapSeasonYear(now)
  const localHidden = useRecapBannerHidden(year)
  const accountHidden =
    year !== null && (session.me?.settings.recapBannerDismissedYears?.includes(year) ?? false)
  // Wait for the account's dismissal state so a dismissed banner never flashes on a new device.
  if (year === null || !session.recapBannerReady || localHidden || accountHidden) return null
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
        aria-label="Dismiss"
        title="Dismiss"
        data-testid="recap-banner-close"
        className="rounded-md p-1 opacity-80 hover:opacity-100"
        onClick={() => session.dismissRecapBanner(year)}
      >
        <Icon name="close" />
      </button>
    </div>
  )
}
