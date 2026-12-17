import { describe, expect, it } from 'vitest'
import { checkProof } from '../lib/proof/proofWasm'
import { extractMarkdownProse } from './markdownProse'

describe('extractMarkdownProse', () => {
  it('skips YAML frontmatter, fenced code blocks (including indented & blockquoted), and horizontal rules while keeping exact UTF-16 offsets', () => {
    const doc = [
      '---',
      'title: Q4 Plannning',
      'tags: [blargle]',
      '---',
      '',
      '# Helo World',
      '',
      '```ts',
      'const documnt = "misspeld"',
      '```',
      '',
      '    ```js',
      '    const indented_typoo = 1',
      '    ```',
      '',
      '---',
      '',
      '- shipp the releas',
      '```inline_code``` followed by documnt.',
      '🔥 This documnt works.',
    ].join('\n')

    const segments = extractMarkdownProse(doc)
    expect(segments.map((s) => s.text)).toEqual([
      'Helo World',
      'shipp the releas',
      '                  followed by documnt.',
      '🔥 This documnt works.',
    ])
    expect(segments[0]?.listItem).toBe(true)
    expect(segments[1]?.listItem).toBe(true)
    expect(segments[3]?.listItem).toBe(false)

    // Verify every unmasked segment offset points directly at the original doc.
    for (const idx of [0, 1, 3]) {
      const seg = segments[idx]
      expect(seg).toBeDefined()
      if (seg) expect(doc.slice(seg.offset, seg.offset + seg.text.length)).toBe(seg.text)
    }
  })

  it('catches typos inside Markdown link labels, HTML tags, and between dollar amounts while skipping URLs, code, wikilinks, and LaTeX math', async () => {
    const line =
      'Use `my_ident` with [[Project_Slug]], [check typoo](https://example.com/foo_bar), <b>documnt</b>, spend $5 on snackz and $10 on $x+y$ plus ![img](a.png).'
    const segments = extractMarkdownProse(line)
    expect(segments).toHaveLength(1)
    expect(segments[0]?.text.length).toBe(line.length)

    const issues = await checkProof({ lang: 'en-US', grammar: true, segments })
    const words = issues.map((i) => i.word)
    expect(words).toContain('typoo')
    expect(words).toContain('documnt')
    expect(words).toContain('snackz')
    expect(words).not.toContain('my_ident')
    expect(words).not.toContain('Project_Slug')
    expect(words).not.toContain('foo_bar')
  })
})
