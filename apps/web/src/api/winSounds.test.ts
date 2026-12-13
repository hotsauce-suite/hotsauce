import { HttpResponse, http } from 'msw'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { winSound } from '../apps/today/NeedsYou'
import { WIN, type WinEvent } from '../lib/winSounds'
import { server } from '../test/mockServer'
import { commentsApi } from './comments'
import type { NeedsYouItem, NeedsYouView } from './needsYou'
import { tasksApi } from './tasks'

const item = (kind: NeedsYouItem['kind']): NeedsYouItem => ({
  key: kind,
  kind,
  title: 't',
  why: 'w',
  url: null,
  at: '2026-12-12T00:00:00Z',
})
const view = (items: NeedsYouItem[]): NeedsYouView => ({
  items,
  count: items.length,
  updates: { docs: [], clips: [], links: [] },
  canMark: true,
})

const wins = { events: [] as WinEvent[] }
const heard = (e: Event) => void wins.events.push((e as CustomEvent<WinEvent>).detail)
afterEach(() => window.removeEventListener(WIN, heard))

beforeEach(() => {
  wins.events = []
  window.addEventListener(WIN, heard)
  server.use(
    http.post('*/api/tasks/:space/:id/complete', () => HttpResponse.json({ id: 't1' })),
    http.post('*/api/comments', () => HttpResponse.json({ id: 'c1' })),
  )
})

describe('which actions sound (PLAN-win-sounds R1-R3)', () => {
  it('R1: finishing a task plays the task sound, once the server agrees', async () => {
    await tasksApi.complete('team', 't1', 'UTC')
    expect(wins.events).toEqual(['task'])
  })

  it('R1: a failed completion plays nothing', async () => {
    server.use(
      http.post('*/api/tasks/:space/:id/complete', () =>
        HttpResponse.json({ error: 'No such task' }, { status: 404 }),
      ),
    )
    await expect(tasksApi.complete('team', 't1', 'UTC')).rejects.toThrow()
    expect(wins.events).toEqual([])
  })

  it('R2: sending a comment plays the comment sound', async () => {
    await commentsApi.add('team', 'docs/a.md', 'hi')
    expect(wins.events).toEqual(['comment'])
  })

  it('R3: clearing the last Needs you item plays the bigger sound; a due task in between sounds like a task', () => {
    winSound(view([]), item('mention'))
    winSound(view([item('sign')]), item('due'))
    winSound(view([item('sign')]), item('mention'))
    winSound(view([]), null)
    expect(wins.events).toEqual(['cleared', 'task', 'cleared'])
  })
})
