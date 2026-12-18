import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { APP_GROUPS, groupEntries, groupOf, matchesQuery } from './groups'
import { allEntries, entryId, type RailEntry } from './pins'
import { APPS } from './registry'

const entries = (): RailEntry[] => [
  ...allEntries(),
  // Chat shows only where the organization added a link; the groups place it anyway.
  {
    kind: 'link',
    link: { id: 'chat', name: 'Acme Chat', label: 'Chat', icon: 'chat', href: 'https://x.test' },
  },
]

describe('the All apps groups (docs/PLAN-app-groups.md)', () => {
  it('R1: puts every app and Chat in exactly one group, in the agreed order', () => {
    expect(APP_GROUPS.map((g) => [g.name, g.ids])).toEqual([
      ['Your day', ['today', 'for-you', 'briefcast']],
      ['Make', ['docs', 'notes', 'tables', 'boards', 'forms']],
      ['Talk and record', ['meetings', 'chat', 'checkins', 'clips', 'dictate']],
      ['Organize', ['tasks', 'people', 'files', 'links', 'sign', 'send']],
    ])
    const listed = APP_GROUPS.flatMap((g) => g.ids)
    expect(new Set(listed).size).toBe(listed.length)
    for (const app of APPS) expect(listed, app.id).toContain(app.id)
    const shown = groupEntries(entries()).flatMap((row) => row.entries.map(entryId))
    expect(shown.sort()).toEqual(entries().map(entryId).sort())
  })

  it('R1: an app missing from every group still shows, at the end of the last one', () => {
    expect(groupOf('something-new').id).toBe('organize')
    const extra: RailEntry = {
      kind: 'link',
      link: { id: 'wiki', name: 'Wiki', label: 'Wiki', icon: 'link', href: 'https://w.test' },
    }
    const rows = groupEntries([...entries(), extra])
    expect(rows.at(-1)?.entries.map(entryId).at(-1)).toBe('wiki')
  })

  it('R2: search keeps names with a word starting with the text, and drops empty groups', () => {
    const byName = (q: string) =>
      groupEntries(entries(), q).map((row) => [row.group.name, row.entries.map(entryId)])
    expect(byName('ta')).toEqual([
      ['Make', ['tables']],
      ['Organize', ['tasks']],
    ])
    expect(byName('YOU')).toEqual([['Your day', ['for-you']]])
    expect(byName('chat')).toEqual([['Talk and record', ['chat']]])
    expect(byName('  ')).toHaveLength(4)
    expect(byName('zzz')).toEqual([])
    // Only word starts count: "ask" is inside Tasks but starts no word.
    expect(matchesQuery(entries().find((e) => entryId(e) === 'tasks') as RailEntry, 'ask')).toBe(
      false,
    )
  })

  it('R5: every group has its own icon colour in the light and both dark looks', () => {
    const css = readFileSync(path.resolve(__dirname, '../styles/tokens.css'), 'utf8')
    for (const group of APP_GROUPS) {
      expect(css.match(new RegExp(`--tone-${group.id}:`, 'g')), group.id).toHaveLength(3)
    }
  })
})
