// When Year in review is offered on Today (docs/PLAN-year-in-review.md R11), and the device's
// "not now" for it. The banner is a convenience: losing the choice only shows it again.

const KEY = 'hotsauce.recap-banner-hidden'

/** The year to offer on `now`'s local day: this year from December 1, last year until January 15. */
export function recapSeasonYear(now: Date): number | null {
  const month = now.getMonth()
  if (month === 11) return now.getFullYear()
  if (month === 0 && now.getDate() <= 15) return now.getFullYear() - 1
  return null
}

export function bannerHidden(year: number): boolean {
  try {
    return localStorage.getItem(KEY) === String(year)
  } catch {
    return false
  }
}

export function hideBanner(year: number): void {
  try {
    localStorage.setItem(KEY, String(year))
  } catch {
    // Private windows: it simply shows again next time.
  }
}

export const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]
export const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
]

/** "1,234". */
export function count(n: number): string {
  return n.toLocaleString('en-US')
}

/** 95 → "1 hour 35 min"; 600 → "10 hours". */
export function hoursLabel(minutes: number): string {
  const h = Math.floor(minutes / 60)
  const m = Math.round(minutes % 60)
  if (h === 0) return `${m} min`
  const hours = `${count(h)} ${h === 1 ? 'hour' : 'hours'}`
  return m === 0 || h >= 10 ? hours : `${hours} ${m} min`
}

/** "recap-2026-people.png". */
export function imageName(year: number, card: string): string {
  return `year-in-review-${year}-${card
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')}.png`
}
