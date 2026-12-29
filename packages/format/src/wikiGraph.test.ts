import { describe, expect, it } from 'vitest'
import { LinkCatalog, type LinkItem, LinkNames } from './wikiCatalog.js'
import { type GraphLink, linkGraph } from './wikiGraph.js'

const item = (path: string, title: string, kind = 'docs', space = 'team', date = ''): LinkItem => ({
  space,
  path,
  title,
  kind,
  date,
})
const wiki = (path: string, target: string, space = 'team'): GraphLink => ({
  space,
  path,
  relative: false,
  target,
  label: null,
})

const catalog = new LinkCatalog({
  spaces: [
    {
      name: 'team',
      names: new LinkNames([
        item('docs/a.md', 'A'),
        item('docs/b.md', 'B', 'docs', 'team', '2026-02-01'),
        item('docs/c.md', 'C', 'docs', 'team', '2026-01-01'),
        item('tasks/t.md', 'Call', 'task'),
        item('files/f.md', 'Deck', 'file'),
      ]),
    },
  ],
  closedSpaces: ['bob'],
  people: new LinkNames([
    { space: '', path: 'people/ben@acme.test', title: 'Ben Cogan', kind: 'person' },
    { space: '', path: 'people/ann@acme.test', title: 'Ann', kind: 'person' },
  ]),
  clips: new LinkNames([]),
})

const drawn = (links: GraphLink[], max?: number) => {
  const graph = linkGraph(catalog, links, max)
  const name = (i: number) => graph.nodes[i]?.title ?? '?'
  return {
    names: graph.nodes.map((n) => n.title),
    lines: graph.lines.map(([a, b]) => [name(a), name(b)].sort().join('-')).sort(),
    more: graph.more,
  }
}

describe('linkGraph', () => {
  it('joins two pages once, however often and whichever way they link', () => {
    const { lines } = drawn([
      wiki('docs/a.md', 'B'),
      wiki('docs/a.md', 'docs/b'),
      wiki('docs/b.md', 'A'),
      { space: 'team', path: 'docs/a.md', relative: true, target: 'docs/c.md', label: 'c' },
    ])
    expect(lines).toEqual(['A-B', 'A-C'])
  })

  it('leaves out what is not there, not theirs, or the page itself', () => {
    const { lines } = drawn([
      wiki('docs/a.md', 'Nothing'),
      wiki('docs/a.md', 'bob/docs/raise'),
      wiki('docs/a.md', 'A'),
      wiki('docs/x.md', 'A', 'bob'),
    ])
    expect(lines).toEqual([])
  })

  it('shows people, tasks and files only when something links them', () => {
    expect(drawn([]).names).toEqual(['B', 'C', 'A'])
    const { names, lines } = drawn([wiki('tasks/t.md', 'Ben Cogan'), wiki('docs/a.md', 'Deck')])
    expect(names).toEqual(expect.arrayContaining(['Ben Cogan', 'Call', 'Deck']))
    expect(names).not.toContain('Ann')
    expect(lines).toEqual(['A-Deck', 'Ben Cogan-Call'])
  })

  it('counts a person’s own page as the person', () => {
    expect(drawn([wiki('people/ben@acme.test.md', 'A')]).lines).toEqual(['A-Ben Cogan'])
  })

  it('keeps the best joined, then the newest, and says some are missing', () => {
    const links = [wiki('docs/a.md', 'C')]
    expect(drawn(links, 2)).toMatchObject({ names: ['C', 'A'], lines: ['A-C'], more: true })
    expect(drawn(links, 3).more).toBe(false)
  })
})
