import { describe, expect, it } from 'vitest'
import {
  type EditionCandidate,
  editionLine,
  groupByTag,
  MAX_EDITION_LINKS,
  MAX_EDITION_TOPICS,
  OTHER_TOPIC,
  parseEditionFile,
  parseTopicAnswer,
  pickEditionLinks,
  serializeEditionFile,
} from './edition.js'

const ME = 'me@example.test'
const link = (n: number, over: Partial<EditionCandidate> = {}): EditionCandidate => ({
  space: n % 2 ? 'team' : 'personal-me',
  id: `L${String(n).padStart(4, '0')}`,
  savedBy: ME,
  saved: new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString(),
  archived: false,
  status: 'ready',
  furthest: null,
  tags: [],
  ...over,
})

/** A small seeded random source, so the property checks are repeatable. */
function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

describe('R1 the edition file', () => {
  it('reads anything it doesn’t understand as defaults', () => {
    for (const input of ['', 'nope', '[]', '{"schema":2}', '{"schema":1,"settings":5}', null]) {
      const file = parseEditionFile(input)
      expect(file.settings).toEqual({ hour: 7, notify: true })
      expect(file.edition).toBeNull()
    }
  })

  it('clamps the hour and keeps a switched-off notification', () => {
    expect(parseEditionFile({ schema: 1, settings: { hour: 30, notify: false } }).settings).toEqual(
      { hour: 7, notify: false },
    )
    expect(parseEditionFile({ schema: 1, settings: { hour: 0 } }).settings.hour).toBe(0)
    expect(parseEditionFile({ schema: 1, settings: { hour: 6.5 } }).settings.hour).toBe(7)
  })

  it('round-trips and drops broken items and empty topics', () => {
    const text = JSON.stringify({
      schema: 1,
      settings: { hour: 6, notify: true },
      edition: {
        date: '2026-12-12',
        generated: '2026-12-12T12:00:00Z',
        topics: [
          { name: 'AI', items: [{ space: 'team', id: 'A' }, { space: '', id: 'B' }, 'x'] },
          { name: 'Empty', items: [] },
          { name: 3, items: [{ space: 'team', id: 'C' }] },
        ],
      },
    })
    const file = parseEditionFile(text)
    expect(file.edition?.topics).toEqual([{ name: 'AI', items: [{ space: 'team', id: 'A' }] }])
    expect(parseEditionFile(serializeEditionFile(file))).toEqual(file)
    expect(serializeEditionFile(file)).toBe(serializeEditionFile(parseEditionFile(text)))
    expect(serializeEditionFile(file).endsWith('}\n')).toBe(true)
  })

  it('shows each topic and each page once in a hand-edited file', () => {
    const file = parseEditionFile({
      schema: 1,
      edition: {
        date: '2026-12-12',
        generated: '2026-12-12T12:00:00Z',
        topics: [
          {
            name: 'AI',
            items: [
              { space: 'team', id: 'A' },
              { space: 'team', id: 'A' },
            ],
          },
          { name: 'ai', items: [{ space: 'team', id: 'B' }] },
          { name: 'Bio', items: [{ space: 'team', id: 'B' }] },
        ],
      },
    })
    expect(file.edition?.topics).toEqual([
      {
        name: 'AI',
        items: [
          { space: 'team', id: 'A' },
          { space: 'team', id: 'B' },
        ],
      },
    ])
  })
})

describe('R2 picking', () => {
  it('keeps only the member’s own unread, unfinished, ready saves, newest first', () => {
    const links = [
      link(1),
      link(2, { savedBy: 'other@example.test' }),
      link(3, { archived: true }),
      link(4, { status: 'waiting' }),
      link(5, { furthest: 95 }),
      link(6, { furthest: 40 }),
      link(7, { savedBy: 'ME@Example.test' }),
    ]
    expect(pickEditionLinks(links, ME).map((l) => l.id)).toEqual(['L0007', 'L0006', 'L0001'])
  })

  it('holds for random lists (property)', () => {
    const random = rng(42)
    for (let run = 0; run < 300; run++) {
      const links = Array.from({ length: Math.floor(random() * 30) }, (_, i) =>
        link(i, {
          savedBy: random() < 0.7 ? ME : 'x@example.test',
          archived: random() < 0.2,
          status: random() < 0.8 ? 'ready' : 'failed',
          furthest: random() < 0.5 ? null : Math.floor(random() * 101),
          saved: new Date(Date.UTC(2026, 10, 1 + Math.floor(random() * 30))).toISOString(),
        }),
      )
      const picked = pickEditionLinks(links, ME)
      expect(picked.length).toBeLessThanOrEqual(MAX_EDITION_LINKS)
      for (const l of picked) {
        expect(l.savedBy).toBe(ME)
        expect(l.archived).toBe(false)
        expect(l.status).toBe('ready')
        expect(l.furthest ?? 0).toBeLessThan(95)
      }
      for (let i = 1; i < picked.length; i++) {
        expect(
          (picked[i - 1] as EditionCandidate).saved >= (picked[i] as EditionCandidate).saved,
        ).toBe(true)
      }
      const eligible = links.filter(
        (l) => l.savedBy === ME && !l.archived && l.status === 'ready' && (l.furthest ?? 0) < 95,
      )
      expect(picked.length).toBe(Math.min(eligible.length, MAX_EDITION_LINKS))
    }
  })
})

describe('R3 grouping', () => {
  it('groups by first tag, untagged last', () => {
    const topics = groupByTag([
      link(1, { tags: ['ai', 'policy'] }),
      link(2),
      link(3, { tags: ['biosecurity'] }),
      link(4, { tags: ['AI'] }),
    ])
    expect(topics.map((t) => [t.name, t.items.map((i) => i.id)])).toEqual([
      ['AI', ['L0001', 'L0004']],
      ['Biosecurity', ['L0003']],
      [OTHER_TOPIC, ['L0002']],
    ])
  })

  it('puts untagged pages into a tag already named More to read', () => {
    const topics = groupByTag([link(1, { tags: ['more to read'] }), link(2)])
    expect(topics).toEqual([
      {
        name: OTHER_TOPIC,
        items: [
          { space: 'team', id: 'L0001' },
          { space: 'personal-me', id: 'L0002' },
        ],
      },
    ])
  })

  it('never makes more than four topics and places every page once (property)', () => {
    const random = rng(7)
    const tags = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
    for (let run = 0; run < 300; run++) {
      const links = Array.from({ length: 1 + Math.floor(random() * 12) }, (_, i) =>
        link(i, {
          tags: random() < 0.2 ? [] : [tags[Math.floor(random() * tags.length)] as string],
        }),
      )
      const topics = groupByTag(links)
      expect(topics.length).toBeLessThanOrEqual(MAX_EDITION_TOPICS)
      const placed = topics.flatMap((t) => t.items.map((i) => i.id)).sort()
      expect(placed).toEqual(links.map((l) => l.id).sort())
    }
  })

  it('reads the AI’s answer, placing missed pages under More to read', () => {
    const links = [link(1), link(2), link(3), link(4)]
    const topics = parseTopicAnswer(
      'Here: {"topics":[{"name":"biosecurity","items":[0,2,2,9]},{"name":"Biosecurity","items":[1]}]}',
      links,
    )
    expect(topics).toEqual([
      {
        name: 'Biosecurity',
        items: [links[0], links[2], links[1]].map((l) => ({ space: l?.space, id: l?.id })),
      },
      { name: OTHER_TOPIC, items: [{ space: links[3]?.space, id: links[3]?.id }] },
    ])
    expect(parseTopicAnswer('no json', links)).toBeNull()
    expect(parseTopicAnswer('{"topics":[{"name":"x","items":[99]}]}', links)).toBeNull()
  })

  it('places every page exactly once in at most four topics for any answer (property)', () => {
    const random = rng(99)
    for (let run = 0; run < 300; run++) {
      const links = Array.from({ length: 1 + Math.floor(random() * 12) }, (_, i) => link(i))
      const answer = {
        topics: Array.from({ length: Math.floor(random() * 7) }, (_, t) => ({
          name: random() < 0.1 ? '' : `Topic ${t % 3}`,
          items: Array.from(
            { length: Math.floor(random() * 6) },
            () => Math.floor(random() * 16) - 2,
          ),
        })),
      }
      const topics = parseTopicAnswer(JSON.stringify(answer), links)
      if (topics === null) continue
      expect(topics.length).toBeLessThanOrEqual(MAX_EDITION_TOPICS)
      const placed = topics.flatMap((t) => t.items.map((i) => i.id)).sort()
      expect(placed).toEqual(links.map((l) => l.id).sort())
      for (const t of topics) expect(t.name.length).toBeLessThanOrEqual(40)
    }
  })

  it('says it in one line', () => {
    const t = (name: string, n: number) => ({
      name,
      items: Array.from({ length: n }, (_, i) => ({ space: 's', id: String(i) })),
    })
    expect(editionLine([t('AI', 1)])).toBe('1 page: AI')
    expect(editionLine([t('AI', 2), t('Bio', 1)])).toBe('3 pages: AI and Bio')
    expect(editionLine([t('AI', 2), t('Bio', 1), t('More to read', 3)])).toBe(
      '6 pages: AI, Bio and one more',
    )
  })
})
