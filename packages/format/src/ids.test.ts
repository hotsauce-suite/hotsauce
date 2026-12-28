import { describe, expect, it } from 'vitest'
import { idTime, isId, newId } from './ids.js'

describe('newId', () => {
  it('makes uppercase ULIDs', () => {
    const id = newId()
    expect(id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/)
    expect(isId(id)).toBe(true)
  })

  it('makes unique ids that sort by creation time', async () => {
    const first = newId()
    await new Promise((resolve) => setTimeout(resolve, 2))
    const second = newId()
    expect(second > first).toBe(true)
    expect(new Set(Array.from({ length: 1000 }, newId)).size).toBe(1000)
  })
})

describe('isId', () => {
  it('accepts a ULID', () => {
    expect(isId('01JA2Z8Q4M7V3K9R5T1XWYB6CD')).toBe(true)
  })

  it('rejects the wrong length, lowercase, and letters outside Crockford base32', () => {
    expect(isId('')).toBe(false)
    expect(isId('01JA2Z8Q4M7V3K9R5T1XWYB6C')).toBe(false)
    expect(isId('01JA2Z8Q4M7V3K9R5T1XWYB6CDE')).toBe(false)
    expect(isId('01ja2z8q4m7v3k9r5t1xwyb6cd')).toBe(false)
    expect(isId('01JA2Z8Q4M7V3K9R5T1XWYB6CI')).toBe(false)
    expect(isId('01JA2Z8Q4M7V3K9R5T1XWYB6CU')).toBe(false)
  })

  it('rejects a timestamp beyond the 48-bit range', () => {
    expect(isId('81JA2Z8Q4M7V3K9R5T1XWYB6CD')).toBe(false)
  })
})

describe('idTime', () => {
  it('reads the time a ULID was made', () => {
    const before = Date.now()
    const id = newId()
    const t = idTime(id)
    expect(t).not.toBeNull()
    expect(t as number).toBeGreaterThanOrEqual(before)
    expect(t as number).toBeLessThanOrEqual(Date.now())
    expect(idTime('01JA2Z8Q4M7V3K9R5T1XWYB6CD')).toBe(Date.parse('2024-10-13T12:57:17.204Z'))
  })

  it('is null for anything that isn’t an id', () => {
    expect(idTime('')).toBeNull()
    expect(idTime('01ja2z8q4m7v3k9r5t1xwyb6cd')).toBeNull()
    expect(idTime('../01JA2Z8Q4M7V3K9R5T1XWYB6CD')).toBeNull()
  })
})
