import { describe, expect, it } from 'vitest'
import { htmlForCopy } from './copyNote'
import { wikiRefOf, wikiToMarkdownLinks } from './wikiMarkdown'

describe('double-bracket links in rendered Markdown', () => {
  it('become links that carry what they point at', () => {
    const md = wikiToMarkdownLinks("See [[docs/a (b)'s|the *plan*]] and [[people/b@x.test|Ben]].")
    const hrefs = [...md.matchAll(/\]\((#wiki=[^)]*)\)/g)].map((m) => wikiRefOf(m[1] ?? ''))
    expect(hrefs).toEqual([
      { target: "docs/a (b)'s", text: 'the *plan*' },
      { target: 'people/b@x.test', text: 'Ben' },
    ])
    expect(md).toContain('[the \\*plan\\*](')
  })

  it('leaves code, ordinary links and everything else alone', () => {
    const md = '`[[a]]` [b](b.md) [[1]](https://x.test)\n\n```\n[[c]]\n```\n'
    expect(wikiToMarkdownLinks(md)).toBe(md)
    expect(wikiRefOf('#heading')).toBeNull()
    expect(wikiRefOf('#wiki=%')).toBeNull()
  })

  it('survive a table, where the bar is escaped', async () => {
    const md = wikiToMarkdownLinks('| a | b |\n| - | - |\n| [[docs/x\\|X]] | y |\n')
    const html = await htmlForCopy(md)
    expect(html).toContain('>X</a>')
    expect(html).toContain('>y</td>')
  })
})
