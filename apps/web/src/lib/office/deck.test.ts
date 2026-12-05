import { splitSlides } from '@hotsauce/format'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { type Deck, deckToMarkdown, escapeInline, inline, type Run } from './deck'

const run = (text: string, extra: Partial<Run> = {}): Run => ({ text, ...extra })
const link = (i: number) => `img-${i}.png`

const deck: Deck = {
  hidden: 0,
  unreadable: 0,
  media: [{ name: 'a.png', type: 'image/png', data: 'iVBORw0KGgo=' }],
  slides: [
    {
      title: [run('Launch plan')],
      blocks: [
        { type: 'text', paragraphs: [{ level: 0, list: 'none', runs: [run('Q1 review')] }] },
      ],
      notes: [{ level: 0, list: 'none', runs: [run('Welcome everyone.')] }],
    },
    {
      title: [run('Goals')],
      blocks: [
        {
          type: 'text',
          paragraphs: [
            { level: 0, list: 'bullet', runs: [run('Ship the beta')] },
            { level: 1, list: 'bullet', runs: [run('Ten partners')] },
            { level: 0, list: 'bullet', runs: [run('Bold', { bold: true }), run(' and plain')] },
          ],
        },
        { type: 'image', media: 0, alt: 'Red square' },
        {
          type: 'table',
          rows: [
            [
              [{ level: 0, list: 'none', runs: [run('Quarter')] }],
              [{ level: 0, list: 'none', runs: [run('Users')] }],
            ],
            [
              [{ level: 0, list: 'none', runs: [run('Q1')] }],
              [{ level: 0, list: 'none', runs: [run('1|2')] }],
            ],
          ],
        },
      ],
      notes: [],
    },
    {
      title: [],
      blocks: [
        {
          type: 'chart',
          title: 'Signups',
          categories: ['Jan', 'Feb'],
          series: [{ name: 'Web', values: [10, 25.5] }],
        },
      ],
      notes: [{ level: 0, list: 'none', runs: [run('Last one.')] }],
    },
  ],
}

describe('a deck as a slides doc', () => {
  const markdown = deckToMarkdown(deck, 'launch', link)

  it('puts the first title as the doc title and the others as slide headings', () => {
    expect(markdown.startsWith('# Launch plan\n\nQ1 review\n')).toBe(true)
    expect(markdown).toContain('\n---\n\n## Goals\n')
  })

  it('keeps bullets, levels, formatting, pictures and tables', () => {
    expect(markdown).toContain('- Ship the beta\n  - Ten partners\n- **Bold** and plain')
    expect(markdown).toContain('![Red square](img-0.png)')
    expect(markdown).toContain('| Quarter | Users |\n| --- | --- |\n| Q1 | 1\\|2 |')
  })

  it('turns a chart into a table of its numbers', () => {
    expect(markdown).toContain(
      '**Signups**\n\n|  | Web |\n| --- | --- |\n| Jan | 10 |\n| Feb | 25.5 |',
    )
  })

  it('splits into the same slides, with the notes kept for the presenter', () => {
    const slides = splitSlides(markdown)
    expect(slides).toHaveLength(3)
    expect(slides[0]?.notes).toBe('Welcome everyone.')
    expect(slides[0]?.body).not.toContain('Welcome')
    expect(slides[2]?.notes).toBe('Last one.')
  })

  it('names a deck with no title slide after its file', () => {
    const untitled = { ...deck, slides: [{ title: [], blocks: [], notes: [] }] }
    expect(deckToMarkdown(untitled, 'Board deck', link)).toBe('# Board deck\n')
    expect(deckToMarkdown({ ...deck, slides: [] }, 'Empty', link)).toBe('# Empty\n')
  })
})

describe('lists', () => {
  const para = (level: number, list: 'bullet' | 'number' | 'none', text: string) => ({
    level,
    list,
    runs: [run(text)],
  })
  const md = (paragraphs: ReturnType<typeof para>[]) =>
    deckToMarkdown(
      {
        hidden: 0,
        unreadable: 0,
        media: [],
        slides: [{ title: [], blocks: [{ type: 'text', paragraphs }], notes: [] }],
      },
      'd',
      link,
    )

  it('never starts deep enough to become a code block', () => {
    expect(md([para(3, 'bullet', 'deep'), para(5, 'bullet', 'deeper')])).toBe(
      '# d\n\n- deep\n  - deeper\n',
    )
  })

  it('nests under a numbered item by the width of its marker', () => {
    expect(md([para(0, 'number', 'one'), para(1, 'bullet', 'sub')])).toBe(
      '# d\n\n1. one\n   - sub\n',
    )
  })
})

describe('slide text Markdown would misread', () => {
  const slide = (title: string, runs: Run[]) =>
    deckToMarkdown(
      {
        hidden: 0,
        unreadable: 0,
        media: [],
        slides: [
          { title: [run('x')], blocks: [], notes: [] },
          {
            title: [run(title)],
            blocks: [{ type: 'table', rows: [[[{ level: 0, list: 'none', runs }]]] }],
            notes: [],
          },
        ],
      },
      'd',
      link,
    )

  it('keeps a title’s closing #, a | in a link and an entity as text', () => {
    const out = slide('Learn C #', [run('see', { link: 'https://a.test/b|c' }), run(' &copy;')])
    expect(out).toContain('## Learn C \\#')
    expect(out).toContain('[see](https://a.test/b%7Cc) \\&copy;')
  })
})

describe('inline text', () => {
  it('keeps spaces outside emphasis and merges runs of one style', () => {
    expect(inline([run('a '), run('b ', { bold: true }), run('c', { bold: true })])).toBe(
      'a **b c**',
    )
  })

  it('makes links, and wraps link targets Markdown would break on', () => {
    expect(inline([run('plan', { link: 'https://x.test/a' })])).toBe('[plan](https://x.test/a)')
    expect(inline([run('doc', { link: 'https://x.test/a b(1)' })])).toBe(
      '[doc](<https://x.test/a b(1)>)',
    )
  })

  it('escapes Markdown characters', () => {
    expect(escapeInline('*a* _b_ [c] <d> `e`')).toBe('\\*a\\* \\_b\\_ \\[c\\] \\<d\\> \\`e\\`')
  })
})

// Whatever text a slide holds, the doc splits back into exactly the slides it came from, and no
// slide text turns into notes or a new slide.
describe('any text', () => {
  const text = fc.stringMatching(/^[a-zA-Z0-9 \-#*_>`:|.\n]{0,30}$/)
  const para = fc.record({
    level: fc.integer({ min: 0, max: 3 }),
    list: fc.constantFrom('bullet' as const, 'number' as const, 'none' as const),
    runs: fc.array(fc.record({ text, bold: fc.boolean(), italic: fc.boolean() }), { maxLength: 3 }),
  })
  const slide = fc.record({
    title: fc.array(fc.record({ text: fc.stringMatching(/^[a-zA-Z][a-zA-Z ]{0,9}$/) }), {
      minLength: 1,
      maxLength: 1,
    }),
    blocks: fc.array(
      fc.record({
        type: fc.constant('text' as const),
        paragraphs: fc.array(para, { maxLength: 4 }),
      }),
      {
        maxLength: 2,
      },
    ),
    notes: fc.array(para, { maxLength: 0 }),
  })

  it('splits back into the same number of slides, with no notes', () => {
    fc.assert(
      fc.property(fc.array(slide, { minLength: 1, maxLength: 5 }), (slides) => {
        const extra = (t: string) => [
          { type: 'image' as const, media: 0, alt: t },
          { type: 'chart' as const, title: t, categories: [t], series: [{ name: t, values: [1] }] },
        ]
        const withMore = slides.map((sl, i) => ({
          ...sl,
          blocks: [...sl.blocks, ...extra(`${i}\n---\nNotes: x`)],
        }))
        const md = deckToMarkdown(
          { slides: withMore, media: [], hidden: 0, unreadable: 0 },
          'deck',
          link,
        )
        const split = splitSlides(md)
        expect(split).toHaveLength(slides.length)
        for (const s of split) expect(s.notes).toBe('')
      }),
    )
  })
})
