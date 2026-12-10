import { screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { renderApp } from '../test/renderApp'
import { listRowPad } from './ListCard'

// docs/PLAN-settings-padding.md R7: every app's list of rows sits in the one shared card, and
// each row is padded so its text never touches the card's edge.

const pad = listRowPad.split(' ')

/** The rows on screen that are outside a card, or inside one without the row padding. */
function bad(listTestId: string): string[] {
  const list = screen.getByTestId(listTestId)
  if (!list.hasAttribute('data-list-card')) return [`${listTestId} is not in a list card`]
  return [...list.children]
    .filter((li) => {
      const boxes = [li, ...li.querySelectorAll<HTMLElement>('*')].slice(0, 3)
      return !boxes.some((b) => pad.every((c) => b.classList.contains(c)))
    })
    .map((li) => li.getAttribute('data-testid') ?? li.outerHTML.slice(0, 120))
}

const LISTS: { path: string; list: string }[] = [
  { path: '/links', list: 'links-list' },
  { path: '/files', list: 'files-list' },
  { path: '/checkins', list: 'checkins-list' },
  { path: '/people', list: 'people-list' },
]

/** Lists whose rows keep their own, tighter height but the same distance from the card's sides. */
const SIDE_ONLY: { path: string; list: string }[] = [{ path: '/tasks', list: 'task-list' }]

describe('Lists: every app’s rows sit in the shared padded card (R7)', () => {
  for (const l of LISTS) {
    it(l.path, { timeout: 15_000 }, async () => {
      renderApp(l.path)
      const list = await screen.findByTestId(l.list, {}, { timeout: 5000 })
      await waitFor(() => expect(list.children.length).toBeGreaterThan(0))
      expect(bad(l.list)).toEqual([])
    })
  }

  for (const l of SIDE_ONLY) {
    it(l.path, { timeout: 15_000 }, async () => {
      renderApp(l.path)
      const list = await screen.findByTestId(l.list, {}, { timeout: 5000 })
      await waitFor(() => expect(list.children.length).toBeGreaterThan(0))
      expect(list.hasAttribute('data-list-card')).toBe(true)
      for (const row of list.children) expect(row.classList.contains('px-4')).toBe(true)
    })
  }
})
