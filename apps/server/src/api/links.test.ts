import { describe, expect, it } from 'vitest'
import { linkCandidatePattern, rewriteLinksToMoved } from './links.js'

const FROM = 'docs/b.md'
const TO = 'docs/archive/b.md'

describe('rewriteLinksToMoved', () => {
  it('rewrites inline links to the moved file, keeping fragments and queries', () => {
    const md = 'See [b](b.md), [part](b.md#plan) and [q](./b.md?x=1).\n'
    expect(rewriteLinksToMoved(md, 'docs/a.md', FROM, TO)).toBe(
      'See [b](archive/b.md), [part](archive/b.md#plan) and [q](archive/b.md?x=1).\n',
    )
  })

  it('works from another folder, and for images and angle-bracket hrefs with titles', () => {
    const md = '[b](../docs/b.md)\n\n![pic](<../docs/b.md> "Title")\n'
    expect(rewriteLinksToMoved(md, 'notes/n.md', FROM, TO)).toBe(
      '[b](../docs/archive/b.md)\n\n![pic](<../docs/archive/b.md> "Title")\n',
    )
  })

  it('rewrites a shared reference definition once', () => {
    const md = 'One [b][ref], two [ref], three [ref][].\n\n[ref]: b.md "The B doc"\n'
    expect(rewriteLinksToMoved(md, 'docs/a.md', FROM, TO)).toBe(
      'One [b][ref], two [ref], three [ref][].\n\n[ref]: archive/b.md "The B doc"\n',
    )
  })

  it('follows a moved folder to files under it', () => {
    const md = '[x](sub/x.md) [deep](sub/deeper/y.md) [other](subway.md)\n'
    expect(rewriteLinksToMoved(md, 'docs/a.md', 'docs/sub', 'archive/sub')).toBe(
      '[x](../archive/sub/x.md) [deep](../archive/sub/deeper/y.md) [other](subway.md)\n',
    )
  })

  it('leaves everything else byte-for-byte: other links, code, external and absolute hrefs', () => {
    const md = [
      '---',
      'id: 01JA2Z8Q4M7V3K9R5T1XWYB6CD',
      '---',
      '[c](c.md) `[b](b.md)` <https://x.test/b.md> [abs](/docs/b.md)',
      '',
      '```',
      '[b](b.md)',
      '```',
      '',
    ].join('\n')
    expect(rewriteLinksToMoved(md, 'docs/a.md', FROM, TO)).toBe(md)
  })

  it('percent-encodes where the new path needs it', () => {
    expect(rewriteLinksToMoved('[b](b.md)\n', 'docs/a.md', FROM, 'docs/Old notes/b.md')).toBe(
      '[b](Old%20notes/b.md)\n',
    )
  })
})

describe('rewriteLinksToMoved: double brackets', () => {
  const move = (md: string, from = FROM, to = TO) =>
    rewriteLinksToMoved(md, 'docs/a.md', from, to, 'team')

  it('points path links at the new place, keeping their words, headings and space', () => {
    expect(move('[[docs/b|B]] [[Docs/B.md#Plan]] [[team/docs/b]] ![[docs/b]] | [b](b.md)\n')).toBe(
      '[[docs/archive/b|B]] [[docs/archive/b#Plan]] [[team/docs/archive/b]] ![[docs/archive/b]] | [b](archive/b.md)\n',
    )
  })

  it('leaves names, other paths, other spaces and code alone', () => {
    const md = '[[b]] [[docs/b/c]] [[docs/bb]] [[alice/docs/b]] `[[docs/b]]`\n'
    expect(move(md)).toBe(md)
  })

  it('follows a folder, but not a doc of the same name', () => {
    expect(move('[[docs/sub/X y|x]] [[docs/sub]]\n', 'docs/sub', 'docs/old #1')).toBe(
      '[[docs/old %231/X y|x]] [[docs/sub]]\n',
    )
  })
})

describe('linkCandidatePattern', () => {
  it('searches for the longest letter-and-digit run of the moved name, or any percent-escape', () => {
    expect(linkCandidatePattern('docs/alpha.md')).toBe(
      'alpha|\\[\\[[^]]*([Aa][Ll][Pp][Hh][Aa]|[^ -~])|%[0-9A-Fa-f]{2}',
    )
    expect(linkCandidatePattern('docs/café.md')).toBe(
      'caf|\\[\\[[^]]*([Cc][Aa][Ff]|[^ -~])|%[0-9A-Fa-f]{2}',
    )
    expect(linkCandidatePattern('docs/2026-q4 plan')).toBe(
      '2026|\\[\\[[^]]*(2026|[^ -~])|%[0-9A-Fa-f]{2}',
    )
    expect(linkCandidatePattern('meetings')).toBe(
      'meetings|\\[\\[[^]]*([Mm][Ee][Ee][Tt][Ii][Nn][Gg][Ss]|[^ -~])|%[0-9A-Fa-f]{2}',
    )
  })

  it('finds a double-bracket name written with accents', () => {
    const pattern = new RegExp(linkCandidatePattern('docs/resume-plan.md') ?? '')
    expect(pattern.test('See [[Résumé plan]].')).toBe(true)
    expect(pattern.test('See [[Other plan]].')).toBe(false)
  })

  it('gives up on a name with no run of 3, so every file is read', () => {
    expect(linkCandidatePattern('docs/ab.md')).toBeNull()
    expect(linkCandidatePattern('docs/日本.md')).toBeNull()
  })
})
