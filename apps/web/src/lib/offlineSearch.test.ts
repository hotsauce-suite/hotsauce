import { describe, expect, it } from 'vitest'
import type { CopyRecord } from './deviceCopy'
import { searchKept } from './offlineSearch'

const rec = (address: string, body: unknown): CopyRecord => ({
  key: `u ${address}`,
  owner: 'u',
  address,
  body,
  savedAt: 1,
  usedAt: 1,
  bytes: 1,
})

const kept = [
  rec('/api/spaces/team/file?path=docs%2Froadmap.md', {
    content: '# Roadmap\n\nShip the offline copy before the board meeting.',
    blobOid: 'a',
    headOid: 'b',
  }),
  rec('/api/tasks?mine=true&status=open', {
    tasks: [{ space: 'ada', path: 'tasks/t-1.md', title: 'Book the board venue' }],
  }),
  rec('/api/notes?view=board', {
    notes: [{ space: 'ada', path: 'notes/n-1.md', title: '', text: 'Gate codes for the venue' }],
  }),
  rec('/api/links/team/l-1', {
    space: 'team',
    path: 'links/l-1.md',
    title: 'Offline-first apps',
    url: 'https://example.test/offline',
  }),
]

describe('searching what’s on this device (B9)', () => {
  it('finds docs, tasks, notes and links with every word', () => {
    const titles = (q: string) => searchKept(kept, q, []).map((h) => h.path)
    expect(titles('board')).toEqual(['tasks/t-1.md', 'docs/roadmap.md'])
    expect(titles('venue')).toEqual(expect.arrayContaining(['tasks/t-1.md', 'notes/n-1.md']))
    expect(titles('offline')).toEqual(expect.arrayContaining(['links/l-1.md', 'docs/roadmap.md']))
    expect(titles('board venue')).toEqual(['tasks/t-1.md'])
    expect(titles('nowhere')).toEqual([])
  })

  it('marks the words in the snippet and uses the doc’s heading as its title', () => {
    const [hit] = searchKept(kept, 'meeting', [])
    expect(hit?.title).toBe('Roadmap')
    expect(hit?.snippet).toContain('\u0002meeting\u0003')
  })

  it('looks only in the spaces asked for', () => {
    expect(searchKept(kept, 'venue', ['team'])).toEqual([])
    expect(searchKept(kept, 'venue', ['ada'])).toHaveLength(2)
  })
})
