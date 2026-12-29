import type { LinkGraph } from '@hotsauce/format'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { dotSize, type GraphChoices, graphView, groupOf } from './graphView'

const node = (path: string, title: string, kind: string, space = 'team') => ({
  space,
  path,
  title,
  kind,
  links: 0,
})

// plan - launch - ben, plan - diary (personal), and a page on its own.
const GRAPH: LinkGraph = {
  nodes: [
    node('docs/plan.md', 'Q4 plan', 'docs'),
    node('meetings/launch.md', 'Launch call', 'meeting'),
    node('people/ben@acme.test', 'Ben Cogan', 'person', ''),
    node('docs/diary.md', 'Diary', 'docs', 'ada'),
    node('docs/lonely.md', 'Lonely', 'docs'),
  ],
  lines: [
    [0, 1],
    [1, 2],
    [0, 3],
  ],
  more: false,
}

const ALL: GraphChoices = {
  space: '',
  without: new Set(),
  words: '',
  alone: true,
  around: null,
  steps: 1,
}
const titles = (choices: Partial<GraphChoices>) =>
  graphView(GRAPH, { ...ALL, ...choices }).nodes.map((n) => n.title)

describe('graphView', () => {
  it('shows everything, then leaves out pages with no links', () => {
    expect(titles({})).toHaveLength(5)
    expect(titles({ alone: false })).toEqual(['Q4 plan', 'Launch call', 'Ben Cogan', 'Diary'])
  })

  it('narrows to a space, keeping the people its pages link to', () => {
    expect(titles({ space: 'team' })).toEqual(['Q4 plan', 'Launch call', 'Ben Cogan', 'Lonely'])
    expect(titles({ space: 'ada' })).toEqual(['Diary'])
  })

  it('narrows by kind and by words, and keeps the lines between what is left', () => {
    expect(titles({ without: new Set(['meetings', 'people']) })).toEqual([
      'Q4 plan',
      'Diary',
      'Lonely',
    ])
    const view = graphView(GRAPH, { ...ALL, words: 'LA' })
    expect(view.nodes.map((n) => n.title)).toEqual(['Q4 plan', 'Launch call'])
    expect(view.lines).toEqual([[0, 1]])
  })

  it('shows what is within so many links of a page', () => {
    const around = 'ada:docs/diary.md'
    expect(titles({ around })).toEqual(['Q4 plan', 'Diary'])
    expect(titles({ around, steps: 2 })).toEqual(['Q4 plan', 'Launch call', 'Diary'])
    expect(titles({ around, steps: 3 })).toEqual(['Q4 plan', 'Launch call', 'Ben Cogan', 'Diary'])
    // The page itself stays when its kind is left out.
    expect(titles({ around, without: new Set(['docs']) })).toEqual(['Diary'])
    // Nor is anything reached through a kind that is left out.
    expect(titles({ around, steps: 3, without: new Set(['meetings']) })).toEqual([
      'Q4 plan',
      'Diary',
    ])
    expect(titles({ around: 'team:docs/gone.md' })).toEqual([])
  })

  it('never draws a line to a page that is not shown', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('', 'team', 'ada'),
        fc.subarray(['docs', 'meetings', 'people'] as const),
        fc.constantFrom('', 'l', 'plan', 'zzz'),
        fc.boolean(),
        fc.constantFrom(null, 'team:docs/plan.md', 'team:docs/lonely.md'),
        fc.integer({ min: 1, max: 3 }),
        (space, without, words, alone, around, steps) => {
          const view = graphView(GRAPH, {
            space,
            without: new Set(without),
            words,
            alone,
            around,
            steps,
          })
          for (const line of view.lines) {
            for (const end of line) expect(view.nodes[end]).toBeDefined()
          }
          if (!alone && !around) {
            const ends = new Set(view.lines.flat())
            expect(ends.size).toBe(view.nodes.length)
          }
        },
      ),
    )
  })
})

it('groups the kinds, and draws better joined pages bigger', () => {
  expect(groupOf('person')).toBe('people')
  expect(groupOf('table')).toBe('other')
  expect(dotSize(9)).toBeGreaterThan(dotSize(1))
  expect(dotSize(10_000)).toBe(16)
})
