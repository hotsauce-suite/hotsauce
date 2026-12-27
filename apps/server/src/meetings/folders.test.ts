import { describe, expect, it } from 'vitest'
import { HotsauceError } from '../errors.js'
import { readDismissed } from './folders.js'

describe('reading ✕ folder suggestions', () => {
  it('treats a missing file as none, and a failed read as a space to leave alone', async () => {
    const git = {
      readFile: async (space: string) => {
        if (space === 'team')
          return { content: 'dismissed:\n  - meeting: meetings/a.md\n    folder: Sales\n' }
        if (space === 'alice') throw new HotsauceError('not_found', 'no file')
        throw new Error('disk hiccup')
      },
    }
    const out = await readDismissed(git as never, ['team', 'alice', 'bob'])
    expect(out.keys.size).toBe(1)
    expect([...out.unreadable]).toEqual(['bob'])
  })
})
