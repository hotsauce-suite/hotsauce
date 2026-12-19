import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import { expect, it } from 'vitest'
import { loadOffice, writePptx } from '../office/readOffice'
import type { DownloadInputs } from './inputs'
import { buildPptxRequest } from './toPptx'

const inputs: DownloadInputs = {
  brand: {
    orgName: 'Acme',
    primary: '#c63d19',
    displayFont: 'Fraunces',
    uiFont: 'Inter',
    logo: null,
  },
  fonts: { ui: {}, display: {} },
  images: new Map(),
  tasks: new Map(),
}

const build = (md: string) => buildPptxRequest(md, 'Report', inputs, (link) => link)

it('writes nested headings, quoted lists and fenced code in document order', async () => {
  const request = build(
    [
      '# Report',
      '',
      '> ## Result',
      '>',
      '> - Reviewed',
      '',
      '- Procedure',
      '',
      '  ```js',
      '  const answer = 42',
      '  ```',
      '',
      '  > Next step',
    ].join('\n'),
  )
  expect(request.slides).toHaveLength(1)
  const slide = request.slides[0]
  expect(slide?.title).toEqual([{ text: 'Report' }])
  expect(slide?.subtitle).toEqual([])
  expect(slide?.blocks.map((b) => b.type)).toEqual(['quote', 'text', 'code', 'quote'])
  const path = resolve(import.meta.dirname, '../office/office.wasm')
  await loadOffice(readFileSync(path))
  const zip = unzipSync(await writePptx(request))
  const xml = strFromU8(zip['ppt/slides/slide1.xml'] ?? new Uint8Array())
  expect(xml).toMatch(/Result.*Reviewed.*Procedure.*const answer = 42.*Next step/s)
})

it('preserves the step number in the generated continuation slide', async () => {
  const items = Array.from({ length: 12 }, (_, i) => `${i + 1}. Step ${i + 1}`)
  const request = build(['## Procedure', '', ...items].join('\n'))
  expect(request.slides).toHaveLength(2)
  const path = resolve(import.meta.dirname, '../office/office.wasm')
  await loadOffice(readFileSync(path))
  const zip = unzipSync(await writePptx(request))
  const xml = strFromU8(zip['ppt/slides/slide2.xml'] ?? new Uint8Array())
  expect(xml).toMatch(/11\..*Step 11.*12\..*Step 12/s)
  expect(xml).not.toContain('buAutoNum')
})

it('continues long lists and tables with headings intact and speaker notes only once', () => {
  const items = Array.from({ length: 30 }, (_, i) => `Item ${i + 1}`)
  const { slides } = build(
    [
      '## Actions',
      '',
      ...items.map((text) => `- ${text}`),
      '',
      'Notes: One note',
      '',
      '---',
      '',
      '## Details',
      '',
      '| Title | Rank |',
      '| --- | --- |',
      ...items.map((text, i) => `| ${text} | ${i + 1} |`),
    ].join('\n'),
  )
  expect(slides.map((s) => s.title[0]?.text)).toEqual([
    'Actions',
    'Actions',
    'Actions',
    'Details',
    'Details',
    'Details',
  ])
  expect(slides.flatMap((s) => s.notes)).toEqual(['One note'])
  const lists = slides.flatMap((s) => s.blocks).filter((b) => b.type === 'text')
  expect(lists.flatMap((b) => b.paragraphs.map((p) => p.runs[0]?.text))).toEqual(items)
  const tables = slides.flatMap((s) => s.blocks).filter((b) => b.type === 'table')
  expect(tables.every((t) => t.rows[0]?.[0]?.[0]?.text === 'Title' && t.rows.length <= 12)).toBe(
    true,
  )
  expect(tables.flatMap((t) => t.rows.slice(1).map((r) => r[0]?.[0]?.text))).toEqual(items)
})
