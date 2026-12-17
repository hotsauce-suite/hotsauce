import type { MeetingFilters, MeetingSummary } from '../../api/types'

/** How many saved meetings load above Today initially, and per "Load older meetings" click. */
export const PAST_CHUNK_SIZE = 20

/**
 * Slices the newest `visibleCount` dated meetings (input arrives newest-first from `/api/meetings`)
 * and returns them in chronological order (oldest first, most recent right above Today).
 */
export function pastMeetingsWindow(
  meetings: readonly MeetingSummary[],
  visibleCount: number,
): { items: MeetingSummary[]; remaining: number; total: number } {
  const dated = meetings.filter((m) => m.date)
  const count = Math.max(0, visibleCount)
  const items = dated.slice(0, count).reverse()
  return {
    items,
    remaining: Math.max(0, dated.length - items.length),
    total: dated.length,
  }
}

/** Whether any Meetings filter dropdown is active. */
export function hasActiveFilters(filters: MeetingFilters): boolean {
  return Boolean(filters.space || filters.person || filters.company || filters.folder)
}

/** Target `scrollTop` that places the Today anchor cleanly near the top of the scroll container. */
export function anchorScrollTop(
  containerTop: number,
  anchorTop: number,
  currentScrollTop: number,
  padPx = 16,
): number {
  return Math.max(0, currentScrollTop + (anchorTop - containerTop) - padPx)
}

/**
 * Direction to jump back to Today, or null when the anchor is already visible in the viewport.
 * Using viewport bounds avoids showing a redundant "Today" button when below-anchor content is short.
 */
export function scrollDirectionToAnchor(
  containerTop: number,
  containerBottom: number,
  anchorTop: number,
  anchorBottom: number,
  marginPx = 40,
): 'down' | 'up' | null {
  if (anchorTop > containerBottom - marginPx) return 'down'
  if (anchorBottom < containerTop + marginPx) return 'up'
  return null
}
