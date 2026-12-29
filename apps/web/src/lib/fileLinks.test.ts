import { describe, expect, it } from 'vitest'
import { itemKindLabel, itemUrl } from './fileLinks'

describe('where a double-bracket link opens', () => {
  it('opens a person on their People page, though they have no file', () => {
    const ben = { space: '', path: 'people/Ben@acme.test', kind: 'person' } as const
    expect(itemUrl(ben)).toBe('/people/ben%40acme.test')
    expect(itemKindLabel(ben)).toBe('Person')
  })

  it('opens a clip in Clips, and a file in the app that owns it', () => {
    expect(itemUrl({ space: '', path: 'clips/abc', kind: 'clip' })).toBe('/clips/abc')
    expect(itemUrl({ space: 'team', path: 'docs/plan.md', kind: 'doc' })).toMatch(/^\/docs\/team\//)
  })
})
