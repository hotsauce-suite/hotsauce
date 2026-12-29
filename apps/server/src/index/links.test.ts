import { describe, expect, it } from 'vitest'
import { Index } from './index.js'

const file = (path: string, content: string) => ({ path, content, blobOid: `${path}:${content}` })

function fresh(): Index {
  const index = new Index(':memory:')
  index.upsertSpace({ name: 'team', kind: 'team', ownerEmail: null, cloneUrl: '' })
  return index
}

const found = (index: Index, key: string) =>
  index.linksTo([key], ['team'], 50).map((l) => [l.path, l.target, l.body.slice(l.from, l.to)])

const FILES = [
  file('docs/a.md', '---\nid: x\n---\n\nSee [[docs/Plan|the plan]] and [[Q4 Plan]].\n'),
  file('docs/b.md', '# B\n\n[plan](plan.md) `[[docs/plan]]`\n'),
  file('docs/plan.md', '# Plan\n'),
]

describe('links in the index', () => {
  it('finds links by path, name or file name, with their place in the body', () => {
    const index = fresh()
    index.reindexSpace('team', FILES)
    expect(found(index, 'docs/plan').sort()).toEqual([
      ['docs/a.md', 'docs/Plan', '[[docs/Plan|the plan]]'],
      ['docs/b.md', 'docs/plan.md', '[plan](plan.md)'],
    ])
    expect(found(index, 'q4 plan')).toEqual([['docs/a.md', 'Q4 Plan', '[[Q4 Plan]]']])
    expect(found(index, 'q4-plan')).toEqual([['docs/a.md', 'Q4 Plan', '[[Q4 Plan]]']])
    expect(index.linksTo(['docs/plan'], ['alice'], 50)).toEqual([])
    index.close()
  })

  it('follows a page as it changes and goes', () => {
    const index = fresh()
    index.reindexSpace('team', FILES)
    index.upsertFiles('team', [file('docs/a.md', 'Now [[Other]].\n')])
    expect(found(index, 'q4 plan')).toEqual([])
    expect(found(index, 'other')).toHaveLength(1)
    index.removeFiles('team', ['docs/a.md'])
    expect(found(index, 'other')).toEqual([])
    index.close()
  })

  it('gives the same answers however it was built', () => {
    const [once, stepwise] = [fresh(), fresh()]
    once.reindexSpace('team', FILES)
    for (const f of [...FILES].reverse()) stepwise.upsertFiles('team', [f])
    stepwise.upsertFiles('team', FILES)
    for (const key of ['docs/plan', 'q4 plan']) {
      expect(found(stepwise, key).sort()).toEqual(found(once, key).sort())
    }
    once.close()
    stepwise.close()
  })
})
