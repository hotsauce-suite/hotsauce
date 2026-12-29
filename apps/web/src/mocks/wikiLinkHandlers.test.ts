import { describe, expect, it } from 'vitest'
import { api } from '../api/client'
import { mentionsApi } from '../api/mentions'
import { tasksApi } from '../api/tasks'

// The demo answers double-bracket links from its own files (docs/PLAN-double-bracket-links.md R13).

const PLAN = { space: 'team', path: 'docs/plans/q4-plan.md' }

describe('mock double-bracket links', () => {
  it('offers people, docs and meetings, and says what a link opens', async () => {
    const offered = await mentionsApi.suggest('', 'team')
    expect(offered.length).toBeGreaterThan(0)
    const [plan] = await mentionsApi.suggest('q4 plan', 'team')
    expect(plan).toMatchObject({ ...PLAN, target: 'docs/plans/q4-plan' })
    const kinds = new Set<string>()
    for (const q of ['a', 'e', 'o']) {
      for (const item of await mentionsApi.suggest(q, 'team')) kinds.add(item.kind)
    }
    expect([...kinds]).toEqual(expect.arrayContaining(['person', 'docs']))

    const answers = await mentionsApi.resolve('team', [
      { target: 'docs/plans/q4-plan', text: 'the plan' },
      { target: 'q4 PLAN' },
      { target: 'Nothing called this' },
    ])
    expect(answers).toMatchObject([
      { status: 'found', item: PLAN },
      { status: 'found', item: PLAN },
      { status: 'none' },
    ])
  })

  it('lists what links to a doc, and links a name where it is only written', async () => {
    const path = 'docs/mentions-demo.md'
    await api.putFile('team', { path, content: '# Notes\n\nBring the Q4 plan along.\n' })
    const before = await mentionsApi.list(PLAN.space, PLAN.path)
    const page = before.unlinked.find((p) => p.path === path)
    const mention = page?.mentions[0]
    if (!mention) throw new Error('no mention')
    expect(mention).toMatchObject({ before: 'Bring the ', match: 'Q4 plan', after: ' along.' })
    await mentionsApi.link({
      item: PLAN,
      page: { space: 'team', path },
      at: mention.at,
      words: mention.match,
    })
    expect((await api.readFile('team', path)).content).toContain(
      'Bring the [[docs/plans/q4-plan|Q4 plan]] along.',
    )
    const after = await mentionsApi.list(PLAN.space, PLAN.path)
    expect(after.linked.map((p) => p.path)).toContain(path)
    expect(after.unlinked.map((p) => p.path)).not.toContain(path)
  })

  it('says what a link opens, and counts a link in a task’s title', async () => {
    const page = await mentionsApi.page('team', { target: 'Q4 plan' })
    expect(page?.item).toMatchObject(PLAN)
    const [heading = ''] = page?.headings ?? []
    expect(heading).not.toBe('')
    const at = await mentionsApi.page('team', { target: 'Q4 plan', heading })
    expect(at?.excerpt).toMatch(new RegExp(`^#+ ${heading}`))
    expect(await mentionsApi.page('team', { target: 'Nothing called this' })).toBeNull()

    const task = await tasksApi.create({
      title: 'Send the [[Q4 plan]] to Ben',
      space: 'team',
      tz: 'UTC',
    })
    const { linked } = await mentionsApi.list(PLAN.space, PLAN.path)
    expect(linked.find((p) => p.path === task.path)).toMatchObject({
      title: 'Send the Q4 plan to Ben',
      mentions: [{ at: -1, words: '', match: 'Send the Q4 plan to Ben' }],
    })
  })
})
