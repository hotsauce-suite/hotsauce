import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { fitDictation, insertDictation } from './smartSpacing'

// docs/PLAN-dictate-polish.md, R1 to R6: the same cases as the Mac app's SmartSpacingTests.
const fixture = JSON.parse(
  readFileSync(
    path.join(__dirname, '../../../dictate-mac/Tests/fixtures/smart-spacing.json'),
    'utf8',
  ),
) as {
  keep: string[]
  cases: { name: string; before: string | null; after: string | null; text: string; want: string }[]
}

describe('fitDictation', () => {
  it.each(fixture.cases)('$name', (c) => {
    expect(fitDictation(c.text, c.before, c.after, new Set(fixture.keep))).toBe(c.want)
  })
})

describe('insertDictation', () => {
  it('puts the words at the cursor, fitted, and moves the cursor after them', () => {
    const value = 'We can tomorrow.'
    const at = 'We can '.length
    expect(insertDictation(value, at, at, 'Do it.')).toEqual({
      value: 'We can do it tomorrow.',
      cursor: 'We can do it '.length,
    })
  })

  it('replaces a selection', () => {
    const value = 'Meet on Monday.'
    expect(insertDictation(value, 8, 14, 'Friday.').value).toBe('Meet on Friday.')
  })

  it('adds to the end of what is there', () => {
    expect(insertDictation('Good week', 9, 9, 'Shipped the app.').value).toBe(
      'Good week shipped the app.',
    )
  })
})
