import { describe, expect, it } from 'vitest'
import { findHeading, headingTarget, pageHeadings, sectionOf } from './headings.js'

const page = [
  '---',
  'title: Plan',
  '# not: a heading',
  '---',
  '# Q4 **plan**',
  'Intro',
  '## Decisions [with Sam](x.md)',
  'We chose it.',
  '```',
  '# in code',
  '```',
  '### Later',
  'Then',
  '## Risks: `a|b` [[docs/q3|Q3]]',
  'None',
  '# Notes',
  '## Later',
  'More',
  '',
].join('\n')

describe('pageHeadings', () => {
  it('reads every heading outside frontmatter and code, as its words', () => {
    expect(pageHeadings(page).map((h) => [h.level, h.text])).toEqual([
      [1, 'Q4 plan'],
      [2, 'Decisions with Sam'],
      [3, 'Later'],
      [2, 'Risks: a|b Q3'],
      [1, 'Notes'],
      [2, 'Later'],
    ])
  })
})

describe('findHeading', () => {
  const find = (wanted: string) => {
    const found = findHeading(pageHeadings(page), wanted)
    return found && page.slice(found.from, found.next).trim()
  }

  it('finds every heading by what a link to it says', () => {
    for (const h of pageHeadings(page)) {
      expect(findHeading(pageHeadings(page), headingTarget(h.text))?.text).toBe(h.text)
    }
  })

  it('ignores case and spacing, takes the first of two, and follows a path of headings', () => {
    expect(find('  decisions   WITH sam ')).toBe('## Decisions [with Sam](x.md)')
    expect(find('Later')).toBe('### Later')
    expect(find('Notes#Later')).toBe('## Later')
    expect(find('Risks: a b Q3')).toBe('## Risks: `a|b` [[docs/q3|Q3]]')
  })

  it('finds nothing for one that is gone, or under another', () => {
    expect(find('Gone')).toBeNull()
    expect(find('Risks: a b Q3#Later')).toBeNull()
    expect(find('^block')).toBeNull()
  })
})

describe('sectionOf', () => {
  it('ends at the next heading as big, and is the whole page without one', () => {
    expect(sectionOf(page, 'Decisions with Sam')).toMatch(/^## Decisions[\s\S]*Then\n$/)
    expect(sectionOf(page, 'Later')).toBe('### Later\nThen\n')
    expect(sectionOf(page, 'Notes')).toBe('# Notes\n## Later\nMore\n')
    expect(sectionOf(page, null)).toBe(page.slice(page.indexOf('# Q4')))
    expect(sectionOf(page, 'Gone')).toBe(page.slice(page.indexOf('# Q4')))
  })
})
