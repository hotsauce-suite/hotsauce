import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  excerptAround,
  keysOf,
  LinkCatalog,
  type LinkItem,
  LinkNames,
  linkKeys,
  nameSpaceInLinks,
  unlinkedMentions,
} from './wikiCatalog.js'
import { extractWikiLinks, wikiLinkFor } from './wikiLinks.js'

const item = (space: string, path: string, title: string, more: Partial<LinkItem> = {}) => ({
  space,
  path,
  title,
  kind: 'docs',
  ...more,
})

const plan = item('team', 'docs/q4-plan.md', 'Q4 plan', { aliases: ['Winter plan'] })
const secret = item('dana', 'docs/raise.md', 'My raise')
const sync1 = item('team', 'meetings/2026-12-01-sync.md', 'Weekly sync', { date: '2026-12-01' })
const sync2 = item('team', 'meetings/2026-12-08-sync.md', 'Weekly sync', { date: '2026-12-08' })
const oneToOne = item('team', 'meetings/2026-12-09-ben.md', 'Ben Cogan', { date: '2026-12-09' })
const ben = item('', 'people/ben@acme.test', 'Ben Cogan', { kind: 'person' })
const amy1 = item('', 'people/amy@a.test', 'Amy Lee', { kind: 'person' })
const amy2 = item('', 'people/amy@b.test', 'Amy Lee', { kind: 'person' })
const clip = item('', 'clips/c1', 'Demo run', { kind: 'clip' })

const catalog = new LinkCatalog({
  spaces: [
    { name: 'team', names: new LinkNames([plan, sync1, sync2, oneToOne]) },
    { name: 'dana', names: new LinkNames([secret]) },
  ],
  closedSpaces: ['rowan'],
  people: new LinkNames([ben, amy1, amy2]),
  clips: new LinkNames([clip]),
})

describe('resolve', () => {
  const found = (target: string, space = 'team', text?: string) => {
    const r = catalog.resolve(target, space, text)
    return r.status === 'found' ? r.item : r.status
  }

  it('finds a name by title, file name, slug or alias, in any case', () => {
    for (const name of ['Q4 plan', 'q4  PLAN', 'q4-plan', 'Q4: plan', 'winter plan']) {
      expect(found(name), name).toBe(plan)
    }
  })

  it('gives a person their name even when a meeting has it too', () => {
    expect(found('ben cogan')).toBe(ben)
    expect(found('ben@acme.test')).toBe(ben)
  })

  it('offers a choice, newest first, when several share a name', () => {
    expect(catalog.resolve('Weekly sync', 'team')).toEqual({
      status: 'many',
      items: [sync2, sync1],
    })
    expect(found('Amy Lee')).toBe('many')
  })

  it('looks in the page’s own space first, then the reader’s others', () => {
    expect(found('My raise', 'team')).toBe(secret)
    expect(found('Demo run')).toBe(clip)
    expect(found('Nothing here')).toBe('none')
  })

  it('opens a path, with or without its space', () => {
    expect(found('docs/q4-plan')).toBe(plan)
    expect(found('/docs/Q4-Plan.md')).toBe(plan)
    expect(found('team/docs/q4-plan', 'dana')).toBe(plan)
    expect(found('people/amy@b.test')).toBe(amy2)
    expect(found('clips/c1')).toBe(clip)
  })

  it('says a closed space is hidden, whatever the path', () => {
    expect(found('rowan/docs/secret')).toBe('hidden')
    expect(found('rowan/docs/q4-plan', 'team', 'Q4 plan')).toBe('hidden')
  })

  it('follows a file that moved, by file name and then by the link’s words', () => {
    expect(found('docs/old-folder/q4-plan')).toBe(plan)
    expect(found('docs/old-name', 'team', 'Q4 plan')).toBe(plan)
    expect(found('docs/old-name', 'team', 'Weekly sync')).toBe('none')
  })
})

describe('a path written by hand', () => {
  const made = new LinkCatalog({
    spaces: [
      {
        name: 'team',
        names: new LinkNames([
          item('team', 'docs/projects/new-thing.md', 'New thing'),
          item('team', 'docs/other/new-thing.md', 'New thing'),
        ]),
      },
    ],
    closedSpaces: [],
    people: new LinkNames([]),
    clips: new LinkNames([]),
  })
  it('opens the doc a click on it made', () => {
    for (const target of [
      'Projects/New thing',
      'docs/Projects/New thing',
      'team/Projects/New thing',
    ]) {
      expect(made.resolve(target, 'team'), target).toMatchObject({
        status: 'found',
        item: { path: 'docs/projects/new-thing.md' },
      })
    }
  })
})

describe('moving to another space', () => {
  it('names the space in links to what stays behind, and only those', () => {
    const names = new LinkNames([secret])
    const text =
      '[[docs/raise|My raise]] [[docs/raise#Terms]] [[My raise]] [[team/docs/q4-plan]] [[docs/gone]] `[[docs/raise]]`'
    const moved = nameSpaceInLinks(text, 'dana', names)
    expect(moved).toBe(
      '[[dana/docs/raise|My raise]] [[dana/docs/raise#Terms]] [[My raise]] [[team/docs/q4-plan]] [[docs/gone]] `[[docs/raise]]`',
    )
    expect(catalog.resolve('dana/docs/raise', 'team')).toMatchObject({ item: secret })
  })
})

describe('suggest', () => {
  it('puts people first, then the best match, then the newest', () => {
    expect(catalog.suggest('ben', 'team').map((s) => s.path)).toEqual([ben.path, oneToOne.path])
    expect(catalog.suggest('sync', 'team').map((s) => s.path)).toEqual([sync2.path, sync1.path])
    expect(catalog.suggest('winter', 'team')[0]).toMatchObject({ alias: 'Winter plan' })
  })

  it('writes a name for a person, unless two share it', () => {
    expect(catalog.targetFor(ben, 'team')).toBe('Ben Cogan')
    expect(catalog.targetFor(amy1, 'team')).toBe('people/amy@a.test')
  })

  it('names the space only when it is another one, or always for the live notepad', () => {
    expect(catalog.targetFor(plan, 'team')).toBe('docs/q4-plan')
    expect(catalog.targetFor(plan, 'dana')).toBe('team/docs/q4-plan')
    expect(catalog.targetFor(plan, null)).toBe('team/docs/q4-plan')
  })

  it('offers targets that open what was picked, from anywhere', () => {
    const name = fc.stringMatching(/^[A-Za-z0-9 #|[\]%^.-]{1,12}$/)
    fc.assert(
      fc.property(fc.uniqueArray(name, { maxLength: 6 }), fc.boolean(), (names, qualify) => {
        const items = names.map((n) => item('team', `docs/${n}.md`, n))
        const own = new LinkNames(items)
        const c = new LinkCatalog({
          spaces: [{ name: 'team', names: own }],
          closedSpaces: [],
          people: new LinkNames([]),
          clips: new LinkNames([]),
        })
        for (const i of items) {
          const [link] = extractWikiLinks(wikiLinkFor(c.targetFor(i, qualify ? null : 'team'), 'x'))
          const r = c.resolve(link?.target ?? '', 'team')
          // Names that differ only by case or outer spaces share a path here.
          expect(r.status).toBe('found')
          if (r.status === 'found') {
            expect(r.item.path.toLowerCase().replace(/\s/g, '')).toBe(
              i.path.toLowerCase().replace(/\s/g, ''),
            )
          }
        }
      }),
    )
  })
})

describe('keys', () => {
  it('finds every way of writing a link to an item', () => {
    const keys = new Set(keysOf(plan))
    for (const [target, text] of [
      ['Q4 plan', null],
      ['q4-plan', null],
      ['Q4: plan', null],
      ['Winter Plan', null],
      ['docs/q4-plan', null],
      ['team/docs/q4-plan', 'x'],
      ['docs/gone', 'Q4 plan'],
      ['team/docs/old/q4-plan', 'the plan'],
    ] as const) {
      const k = linkKeys(target, text)
      const hit = [k.target, k.slug, k.text].some((key) => key !== null && keys.has(key))
      expect(hit, target).toBe(true)
    }
  })
})

describe('mentions', () => {
  it('finds whole words outside links and code', () => {
    const body =
      'Q4 plan is due. See [[Q4 plan]], [Q4 plan](a.md), `Q4 plan`. The q4  plan. Q4 plans.'
    expect(unlinkedMentions(body, ['Q4 plan']).map((m) => m.from)).toEqual([0, body.indexOf('q4')])
    expect(unlinkedMentions('```\nQ4 plan\n```', ['Q4 plan'])).toEqual([])
  })
  it('leaves titles, tags, addresses, emails and file names alone', () => {
    const body = [
      '# Acme notes',
      'Mail ben@acme.com or see acme.com/x, https://acme.com and files/acme-deck.pdf.',
      '<a href="x" title="Acme">x</a>',
      '[ref]: https://x.test "Acme"',
      '---',
      'Ask Acme. Then (Acme), "Acme" and Acme’s own.',
    ].join('\n')
    const at = unlinkedMentions(body, ['Acme']).map((m) => m.from)
    expect(at).toHaveLength(4)
    expect(Math.min(...at)).toBe(body.indexOf('Ask Acme') + 4)
  })
  it('sees links in a body that starts with a rule', () => {
    expect(unlinkedMentions('---\n[[docs/acme|Acme]]\n---\n', ['Acme'])).toEqual([])
  })
  it('stays quick on a long page', () => {
    const body = '`x` Acme [[y]] '.repeat(20_000)
    const start = performance.now()
    expect(unlinkedMentions(body, ['Acme'])).toHaveLength(20_000)
    expect(performance.now() - start).toBeLessThan(2_000)
  })
  it('takes any characters in a name literally, and skips very short ones', () => {
    expect(unlinkedMentions('Cost (v2)? yes', ['Cost (v2)?'])).toHaveLength(1)
    expect(unlinkedMentions('an ox', ['ox'])).toEqual([])
  })
  it('shows the sentence, without marks', () => {
    const body =
      '# Notes\n- [ ] First thing. Ask **[[Ben Cogan]]** about [cost](x.md). Then rest.\n'
    const from = body.indexOf('[[')
    expect(excerptAround(body, from, from + 13)).toEqual({
      before: 'Ask ',
      match: 'Ben Cogan',
      after: ' about cost.',
    })
  })
})
