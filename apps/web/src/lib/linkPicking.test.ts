import { describe, expect, it } from 'vitest'
import { matchingHeadings, pickHeading, pickItem, typedLink } from './linkPicking'

const PLAN = { target: 'docs/q4-plan', title: 'Q4 plan' }

/** The text with the cursor at `^`, and back. */
const at = (marked: string) => ({ line: marked.replace('^', ''), caret: marked.indexOf('^') })
const apply = (line: string, c: { from: number; to: number; insert: string }) =>
  `${line.slice(0, c.from)}${c.insert}^${line.slice(c.to)}`

describe('typedLink', () => {
  it.each([
    ['See [[q4^ later', { from: 4, at: 6, query: 'q4', headingOf: null }],
    ['[[^]]', { from: 0, at: 2, query: '', headingOf: null }],
    ['[[Q4 plan#dec^', { from: 0, at: 10, query: 'dec', headingOf: 'Q4 plan' }],
    ['[[#dec^', { from: 0, at: 3, query: 'dec', headingOf: '' }],
    ['[[a]] and [[b^', { from: 10, at: 12, query: 'b', headingOf: null }],
  ])('reads %s', (marked, expected) => {
    const { line, caret } = at(marked)
    expect(typedLink(line, caret)).toEqual(expected)
  })

  it.each(['no link^', '[one^', '[[done]]^', '[[docs/q4|the^', '[[Q4#Goals|the^'])(
    'offers nothing in %s',
    (marked) => {
      const { line, caret } = at(marked)
      expect(typedLink(line, caret)).toBeNull()
    },
  )
})

describe('picking', () => {
  it.each([
    ['See [[q4^', 'See [[docs/q4-plan|Q4 plan]]^'],
    ['[[Q4^ plan]] x', '[[docs/q4-plan|Q4 plan]]^ x'],
    ['[[docs/old^|the plan]]', '[[docs/q4-plan|the plan]]^'],
    ['[[Q4^#Goals]]', '[[docs/q4-plan#Goals|Q4 plan]]^'],
    ['[[Q4^ and [[Ben]]', '[[docs/q4-plan|Q4 plan]]^ and [[Ben]]'],
    ['| [[q^', '| [[docs/q4-plan\\|Q4 plan]]^'],
  ])('an item in %s', (before, after) => {
    const { line, caret } = at(before)
    const typed = typedLink(line, caret)
    if (!typed) throw new Error('no link there')
    expect(apply(line, pickItem(line, typed, caret, PLAN))).toBe(after)
  })

  it.each([
    ['[[Q4 plan#de^', '[[Q4 plan#Decisions made]]^'],
    ['[[Q4 plan#de^cid]] x', '[[Q4 plan#Decisions made]]^ x'],
    ['[[docs/q4#^|the plan]]', '[[docs/q4#Decisions made|the plan]]^'],
  ])('a heading in %s', (before, after) => {
    const { line, caret } = at(before)
    const typed = typedLink(line, caret)
    if (!typed) throw new Error('no link there')
    expect(apply(line, pickHeading(line, typed, caret, 'Decisions [made]'))).toBe(after)
  })
})

it('finds headings by any of their words, in page order', () => {
  const headings = ['Goals', 'Decisions made', 'Goals we made'].map((text) => ({ text }))
  expect(matchingHeadings(headings, 'made g').map((h) => h.text)).toEqual(['Goals we made'])
  expect(matchingHeadings(headings, '')).toHaveLength(3)
})
