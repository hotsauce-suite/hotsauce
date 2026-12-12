import { describe, expect, it } from 'vitest'
import { readablePath, writablePath } from './save.js'

describe('writablePath & readablePath', () => {
  it('refuses raw writes to Sign envelopes, saved signatures, and saved links', () => {
    for (const p of [
      'sign/01JFAKE0000000000000000000.md',
      'sign',
      '.hearth/sign/saved.json',
      '.hearth/sign',
      'links/01JFAKE0000000000000000000.md',
      'links',
    ]) {
      expect(() => writablePath(p), p).toThrow()
    }
  })

  it('refuses raw reads of saved signatures while allowing regular docs', () => {
    expect(() => readablePath('.hearth/sign/saved.json')).toThrow()
    expect(() => readablePath('.hearth/sign/anything')).toThrow()
    expect(readablePath('docs/plan.md')).toBe('docs/plan.md')
  })
})
