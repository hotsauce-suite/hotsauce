import { describe, expect, it } from 'vitest'
import {
  alike,
  checkFolderName,
  dismissKey,
  filedPath,
  folderOf,
  type SuggestNote,
  suggestFolders,
} from './meetingFolders.js'

// docs/PLAN-meeting-folders.md R6: where a meeting is filed, and the "Add to" rule.

const ME = 'me@example.test'
let n = 0
const note = (o: Partial<SuggestNote> & { path: string }): SuggestNote => ({
  space: 'team',
  key: `id-${++n}`,
  attendees: [],
  companies: [],
  series: null,
  ...o,
})

describe('folderOf and filedPath', () => {
  it('reads the folder above the year directories, and none for unfiled notes', () => {
    expect(folderOf('meetings/2026/12/a.md')).toBeNull()
    expect(folderOf('meetings/Acme/2026/12/a.md')).toBe('Acme')
    expect(folderOf('meetings/Acme/a.md')).toBe('Acme')
    expect(folderOf('meetings/a.md')).toBeNull()
    expect(folderOf('docs/Acme/a.md')).toBeNull()
  })

  it('files keeping YYYY/MM, moves between folders and back out', () => {
    expect(filedPath('meetings/2026/12/a.md', 'Acme')).toBe('meetings/Acme/2026/12/a.md')
    expect(filedPath('meetings/Acme/2026/12/a.md', 'Beta')).toBe('meetings/Beta/2026/12/a.md')
    expect(filedPath('meetings/Acme/2026/12/a.md', null)).toBe('meetings/2026/12/a.md')
    expect(filedPath('meetings/2026/12/a.md', null)).toBe('meetings/2026/12/a.md')
    expect(filedPath('docs/a.md', 'Acme')).toBeNull()
  })

  it('accepts plain names and refuses years, slashes, dots and empty ones', () => {
    expect(checkFolderName('  Acme   Corp ')).toEqual({ name: 'Acme Corp' })
    expect(checkFolderName('Hiring (2027)')).toEqual({ name: 'Hiring (2027)' })
    for (const bad of [
      '',
      '   ',
      '2026',
      'a/b',
      '.hidden',
      '..',
      'x'.repeat(61),
      'a\\b',
      'Meetings',
    ]) {
      expect(checkFolderName(bad), bad).toHaveProperty('problem')
    }
  })
})

describe('alike', () => {
  it('a shared gmail.com or outlook.com guest says nothing about the company', () => {
    expect(
      alike(
        note({ path: 'a', companies: ['gmail.com'] }),
        note({ path: 'b', companies: ['Gmail.com'] }),
        ME,
      ),
    ).toBe(false)
  })

  it('same series, a shared company, or at least half the people', () => {
    const a = note({ path: 'meetings/2026/12/a.md', series: 's1' })
    expect(alike(a, note({ path: 'x', series: 's1' }), ME)).toBe(true)
    expect(
      alike(
        note({ path: 'a', companies: ['Acme.com'] }),
        note({ path: 'b', companies: ['acme.com'] }),
        ME,
      ),
    ).toBe(true)
    const dana = 'Dana <dana@acme.com>'
    expect(
      alike(note({ path: 'a', attendees: [dana] }), note({ path: 'b', attendees: [dana, ME] }), ME),
    ).toBe(true)
    // One of three people isn't enough.
    expect(
      alike(
        note({ path: 'a', attendees: [dana] }),
        note({ path: 'b', attendees: [dana, 'x@y.z', 'q@y.z'] }),
        ME,
      ),
    ).toBe(false)
    // The member reading is never what two meetings share.
    expect(
      alike(note({ path: 'a', attendees: [ME] }), note({ path: 'b', attendees: [ME] }), ME),
    ).toBe(false)
  })
})

describe('suggestFolders', () => {
  const dana = 'dana@acme.com'
  const filedAcme = (i: number) =>
    note({ path: `meetings/Acme/2026/11/a${i}.md`, attendees: [dana, ME] })

  it('suggests the folder two alike meetings went to', () => {
    const open = note({ path: 'meetings/2026/12/new.md', attendees: [dana, ME] })
    expect(suggestFolders([filedAcme(1), filedAcme(2), open], ME, new Set())).toEqual([
      { space: 'team', path: 'meetings/2026/12/new.md', folder: 'Acme' },
    ])
  })

  it('needs two matches, no tie, the same space, and skips a dismissed one', () => {
    const open = note({ path: 'meetings/2026/12/new.md', attendees: [dana] })
    expect(suggestFolders([filedAcme(1), open], ME, new Set())).toEqual([])
    const tie = [
      filedAcme(1),
      filedAcme(2),
      note({ path: 'meetings/Beta/2026/11/b1.md', attendees: [dana] }),
      note({ path: 'meetings/Beta/2026/11/b2.md', attendees: [dana] }),
    ]
    expect(suggestFolders([...tie, open], ME, new Set())).toEqual([])
    const elsewhere = { ...open, space: 'u-me' }
    expect(suggestFolders([filedAcme(1), filedAcme(2), elsewhere], ME, new Set())).toEqual([])
    expect(
      suggestFolders(
        [filedAcme(1), filedAcme(2), open],
        ME,
        new Set([dismissKey('team', open.key, 'Acme')]),
      ),
    ).toEqual([])
  })

  it('never suggests for a filed meeting, nor from unrelated ones', () => {
    const other = note({ path: 'meetings/2026/12/x.md', attendees: ['zed@else.org'] })
    expect(
      suggestFolders([filedAcme(1), filedAcme(2), filedAcme(3), other], ME, new Set()),
    ).toEqual([])
  })
})
