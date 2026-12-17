import { describe, expect, it } from 'vitest'
import { type FlowDoc, flowDocToMarkdown } from './flowDoc'

describe('flowDocToMarkdown', () => {
  it('escapes pipes once in table cells (plain text and inline code) without double-escaping', () => {
    const doc: FlowDoc = {
      title: 'Specs',
      blocks: [
        {
          type: 'table',
          rows: [
            [[{ text: 'Header | A' }], [{ text: 'Code' }]],
            [[{ text: 'a | b' }], [{ text: 'x | y', code: true }]],
          ],
        },
      ],
      media: [],
    }
    const md = flowDocToMarkdown(doc, 'fallback', (i) => `../assets/img-${i}.png`)
    expect(md).toContain('| Header \\| A | Code |')
    expect(md).toContain('| a \\| b | `x \\| y` |')
    expect(md).not.toContain('\\\\|')
  })

  it('handles nested lists, line-start escaping in bullets, quotes, and indented backticks in code', () => {
    const doc: FlowDoc = {
      title: '',
      blocks: [
        {
          type: 'code',
          text: '# not a doc heading\n  ```\ninside code\n  ```',
        },
        {
          type: 'para',
          level: 0,
          list: 'bullet',
          runs: [{ text: '# literal hash in bullet' }],
        },
        {
          type: 'para',
          level: 1,
          list: 'number',
          runs: [{ text: '- nested numbered item' }],
        },
        {
          type: 'quote',
          runs: [{ text: 'Line one\nLine two' }],
        },
        {
          type: 'image',
          media: 0,
          alt: 'Chart [Q1]',
        },
      ],
      media: [],
    }
    const md = flowDocToMarkdown(doc, 'My *Doc*', (i) => `../assets/pic-${i}.png`)
    // Code block had `# not a doc heading`, so fallback title must still be added as H1 and escaped.
    expect(md.startsWith('# My \\*Doc\\*\n\n````\n# not a doc heading')).toBe(true)
    expect(md).toContain('- \\# literal hash in bullet')
    expect(md).toContain('  1. \\- nested numbered item')
    expect(md).toContain('> Line one\n> Line two')
    expect(md).toContain('![Chart \\[Q1\\]](../assets/pic-0.png)')
  })

  it('escapes the fallback title when the document body is empty', () => {
    const doc: FlowDoc = { title: '', blocks: [], media: [] }
    expect(flowDocToMarkdown(doc, 'A *B* [C]', () => '')).toBe('# A \\*B\\* \\[C\\]\n')
  })
})
