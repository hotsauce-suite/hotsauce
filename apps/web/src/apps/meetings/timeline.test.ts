import { describe, expect, it } from 'vitest'
import type { MeetingSummary } from '../../api/types'
import {
  anchorScrollTop,
  hasActiveFilters,
  PAST_CHUNK_SIZE,
  pastMeetingsWindow,
  scrollDirectionToAnchor,
} from './timeline'

function meeting(id: number, date: string): MeetingSummary {
  return {
    space: 'ada',
    path: `meetings/2026/12/m-${id}.md`,
    title: `Meeting ${id}`,
    date,
    duration_min: 30,
    attendees: [],
    companies: [],
    template: null,
    hasTranscript: false,
    folder: null,
  }
}

describe('pastMeetingsWindow', () => {
  it('defaults to 20 items per chunk', () => {
    expect(PAST_CHUNK_SIZE).toBe(20)
  })

  it('takes the newest N dated meetings and orders them chronologically (oldest to newest)', () => {
    // Input arrives newest first from /api/meetings; includes an undated note that should be skipped.
    const newestFirst = [
      meeting(4, '2026-12-17T10:00:00Z'),
      meeting(3, '2026-12-16T15:00:00Z'),
      meeting(99, ''),
      meeting(2, '2026-12-16T10:00:00Z'),
      meeting(1, '2026-12-15T09:00:00Z'),
    ]

    const page = pastMeetingsWindow(newestFirst, 2)
    expect(page.items.map((m) => m.title)).toEqual(['Meeting 3', 'Meeting 4'])
    expect(page.remaining).toBe(2)
    expect(page.total).toBe(4)
  })

  it('clamps cleanly when visibleCount exceeds total or list is empty', () => {
    const empty = pastMeetingsWindow([], 20)
    expect(empty).toEqual({ items: [], remaining: 0, total: 0 })

    const two = [meeting(2, '2026-12-17T10:00:00Z'), meeting(1, '2026-12-16T10:00:00Z')]
    const all = pastMeetingsWindow(two, 20)
    expect(all.items.map((m) => m.title)).toEqual(['Meeting 1', 'Meeting 2'])
    expect(all.remaining).toBe(0)
    expect(all.total).toBe(2)
  })
})

describe('hasActiveFilters', () => {
  it('detects whether any filter field is non-empty', () => {
    expect(hasActiveFilters({})).toBe(false)
    expect(hasActiveFilters({ space: '', person: '', company: '', folder: '' })).toBe(false)
    expect(hasActiveFilters({ space: 'ada' })).toBe(true)
    expect(hasActiveFilters({ person: 'dana@acme.com' })).toBe(true)
    expect(hasActiveFilters({ company: 'acme.com' })).toBe(true)
    expect(hasActiveFilters({ folder: 'Acme' })).toBe(true)
  })
})

describe('anchorScrollTop', () => {
  it('aligns the anchor to the top of the scroll container minus padding, clamped at 0', () => {
    // Container top is 120, anchor is at 920 with scrollTop 0 -> 920 - 120 - 16 = 784.
    expect(anchorScrollTop(120, 920, 0)).toBe(784)
    // Already scrolled down to 500, anchor at 400 -> 500 + (400 - 120) - 16 = 764.
    expect(anchorScrollTop(120, 400, 500)).toBe(764)
    // Never negative when anchor is already near top.
    expect(anchorScrollTop(120, 125, 0)).toBe(0)
  })
})

describe('scrollDirectionToAnchor', () => {
  it('returns down when anchor is below the viewport, up when above, and null when visible', () => {
    // Viewport is y = 100..700.
    expect(scrollDirectionToAnchor(100, 700, 720, 1100)).toBe('down')
    expect(scrollDirectionToAnchor(100, 700, -400, 110)).toBe('up')
    // Anchor near the bottom of viewport (short below-anchor content): still visible -> null.
    expect(scrollDirectionToAnchor(100, 700, 520, 680)).toBeNull()
    // Anchor right at the top of viewport: visible -> null.
    expect(scrollDirectionToAnchor(100, 700, 116, 480)).toBeNull()
  })
})
