import { describe, expect, it } from 'vitest'
import { area, contents, type GuideFileData, howTo, renderKeys, teamCopy, words } from './index.js'

const KEYS = {
  'global.assistant': { mac: '⌘J', other: 'Ctrl+J' },
  'tasks.quickAdd': { mac: 'Q', other: 'Q' },
}

const FILES: GuideFileData[] = [
  {
    slug: 'meetings',
    title: 'Meetings',
    about: 'Meeting notes.',
    help: 'https://hotsauce.work/help/meetings.html',
    intro: '',
    sections: [
      { heading: 'Find Meetings', body: 'Click Meetings.' },
      { heading: 'Delete a meeting note', body: 'Ask Ask to delete it.' },
    ],
  },
  {
    slug: 'notes',
    title: 'Notes',
    about: 'Sticky notes.',
    intro: '',
    sections: [
      { heading: 'Delete a note', body: 'Open it → **Delete note**.' },
      { heading: 'Restore a deleted note', body: 'Open Trash → Restore.' },
    ],
  },
]

describe('renderKeys', () => {
  it('writes the Mac key, the Windows key, or both', () => {
    const text = 'Press {key:global.assistant}.'
    expect(renderKeys(text, 'mac', KEYS)).toBe('Press ⌘J.')
    expect(renderKeys(text, 'other', KEYS)).toBe('Press Ctrl+J.')
    expect(renderKeys(text, 'both', KEYS)).toBe('Press ⌘J (Ctrl+J on Windows).')
    expect(renderKeys('{key:tasks.quickAdd}', 'both', KEYS)).toBe('Q')
    expect(renderKeys('{key:nope}', 'both', KEYS)).toBe('{key:nope}')
  })
})

describe('howTo', () => {
  it('folds a member’s words onto the guide’s: removing, trash and bin all mean delete', () => {
    expect(words('Deleting deleted deletes')).toEqual(['delet', 'delet', 'delet'])
    expect(howTo('how do I remove a meeting?', {}, FILES)[0]?.heading).toBe('Delete a meeting note')
    expect(howTo('trash a meeting', {}, FILES)[0]?.area).toBe('Meetings')
  })

  it('finds the restore steps for a deleted note', () => {
    const [top] = howTo('where did my deleted note go? can I get it back', {}, FILES)
    expect(top).toMatchObject({ area: 'Notes', heading: 'Restore a deleted note' })
  })

  it('leans to the area the member is in', () => {
    expect(howTo('delete this', { area: 'Notes' }, FILES)[0]?.area).toBe('Notes')
    expect(howTo('delete this', { area: 'Meetings' }, FILES)[0]?.area).toBe('Meetings')
  })

  it('returns nothing rather than a guess', () => {
    expect(howTo('zzz', {}, FILES)).toEqual([])
  })
})

describe('area, contents and the team copy', () => {
  it('reads one area, lists them all, and builds one document', () => {
    expect(area('notes', 'both', FILES)).toMatch(/^## Notes/)
    expect(area('nothing', 'both', FILES)).toBeNull()
    expect(contents(FILES)).toContain('Notes: Delete a note; Restore a deleted note')
    const doc = teamCopy('Acme Suite', FILES)
    expect(doc).toMatch(/^# How to use Acme Suite\n/)
    expect(doc).toContain('- Meetings: Meeting notes.')
    expect(doc).toContain('### Delete a meeting note')
  })

  it('ships a guide for every area, each with sections (the real one)', () => {
    expect(contents()).toContain('Meetings:')
    expect(area('Tasks')).toContain('Delete a task')
    expect(howTo('how do I delete a meeting note')[0]).toMatchObject({
      area: 'Meetings',
      heading: 'Delete a meeting note',
    })
    expect(howTo('move a note to the team')[0]).toMatchObject({
      area: 'Notes',
      heading: 'Move a note to Team',
    })
    expect(howTo('restore a deleted doc')[0]).toMatchObject({
      area: 'Docs',
      heading: 'Restore a deleted doc',
    })
    expect(howTo('new whiteboard')[0]?.area).toBe('Boards')
  })
})
