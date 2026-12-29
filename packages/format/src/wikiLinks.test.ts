import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  extractWikiLinks,
  plainWikiLinks,
  rewriteWikiLinks,
  wikiLinkFor,
  wikiLinkText,
} from './wikiLinks.js'

const found = (md: string) =>
  extractWikiLinks(md).map((l) => ({
    source: md.slice(l.from, l.to),
    target: l.target,
    heading: l.heading,
    text: l.text,
  }))

describe('extractWikiLinks', () => {
  it('reads the target, heading and text, and where they are', () => {
    const md = 'With [[Ben Cogan]], see [[docs/q4-plan#Costs|the Q4 plan]].'
    expect(found(md)).toEqual([
      { source: '[[Ben Cogan]]', target: 'Ben Cogan', heading: null, text: null },
      {
        source: '[[docs/q4-plan#Costs|the Q4 plan]]',
        target: 'docs/q4-plan',
        heading: 'Costs',
        text: 'the Q4 plan',
      },
    ])
    for (const l of extractWikiLinks(md)) {
      expect(md.slice(l.targetFrom, l.targetTo)).toBe(l.target)
      if (l.text) expect(md.slice(l.textFrom).startsWith(l.text)).toBe(true)
    }
  })

  it('reads an escaped bar in a table, an embed, and a heading on the same page', () => {
    expect(found('| [[docs/a\\|A]] | b |')[0]).toMatchObject({ target: 'docs/a', text: 'A' })
    expect(extractWikiLinks('![[docs/a]]')[0]).toMatchObject({ embed: true, from: 0, to: 11 })
    expect(found('[[#Costs]]')[0]).toMatchObject({ target: '', heading: 'Costs' })
  })

  it('leaves frontmatter, code, escapes, empty brackets and ordinary links alone', () => {
    for (const md of [
      '---\ntitle: "[[a]]"\n---\ntext',
      '```\n[[a]]\n```',
      'use `[[a]]` here',
      '\\[[a]]',
      '- [[ ]] todo',
      '[[1]](https://example.com)',
      '[[a\nb]]',
    ]) {
      expect(found(md), md).toEqual([])
    }
  })

  it('stays fast on a line full of open brackets', () => {
    const start = performance.now()
    extractWikiLinks('[['.repeat(50_000))
    expect(performance.now() - start).toBeLessThan(1000)
  })
})

describe('writing links', () => {
  it('leaves the text out when it says the same as the target', () => {
    expect(wikiLinkFor('Ben Cogan', 'Ben Cogan')).toBe('[[Ben Cogan]]')
    expect(wikiLinkFor('docs/a', 'A [draft] | v2')).toBe('[[docs/a|A draft v2]]')
    expect(wikiLinkFor('docs/a', 'A', true)).toBe('[[docs/a\\|A]]')
  })

  it('reads back whatever it writes', () => {
    fc.assert(
      fc.property(fc.string(), (title) => {
        const [link] = extractWikiLinks(`x ${wikiLinkFor('docs/a', title)} y`)
        expect(link?.target).toBe('docs/a')
      }),
    )
  })
})

describe('plainWikiLinks', () => {
  it('puts the words where the links were', () => {
    expect(plainWikiLinks('Ask [[Ben Cogan]] about [[docs/a|the plan]] and [[Notes#Risks]].')).toBe(
      'Ask Ben Cogan about the plan and Notes > Risks.',
    )
    expect(plainWikiLinks('`[[a]]`')).toBe('`[[a]]`')
    // Where a file is kept isn't for a shared page.
    expect(plainWikiLinks('[[ben/docs/secret-deal]]')).toBe('secret-deal')
  })
  it('reaches links between two rules at the start of a body', () => {
    const body = '---\nSee [[ben/docs/secret-deal|Deal]].\n---\n'
    expect(plainWikiLinks(body)).toBe('---\nSee Deal.\n---\n')
  })
  it('shows an encoded path as people read it', () => {
    expect(wikiLinkText({ target: 'docs/a%23b', heading: null, text: null })).toBe('docs/a#b')
  })
})

describe('rewriteWikiLinks', () => {
  it('changes only the target, and keeps the words of a link that had none', () => {
    const md = 'a [[docs/old|Old]] b [[Old]] c [[other]] d'
    const out = rewriteWikiLinks(md, (l) =>
      l.target === 'docs/old'
        ? { target: 'docs/new' }
        : l.target === 'Old'
          ? { target: 'docs/new', text: 'Old' }
          : null,
    )
    expect(out).toBe('a [[docs/new|Old]] b [[docs/new|Old]] c [[other]] d')
  })
  it('escapes the bar it adds in a table, and keeps the heading', () => {
    expect(rewriteWikiLinks('| [[Old#H]] |', () => ({ target: 'docs/new', text: 'Old' }))).toBe(
      '| [[docs/new#H\\|Old]] |',
    )
  })
})
